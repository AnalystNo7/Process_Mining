"""Импорт завершённых задач из реестра обращений."""

from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd

from app.domain.mining.loading import parse_excel_datetime
from app.domain.mining.workday import WorkdayCalculator

FIELDS = (
    "case_id",
    "activity",
    "timestamp_start",
    "timestamp_end",
    "resource",
    "department",
    "task_id",
    "deadline",
    "process_status",
)


def load_tasks(
    path: Path, mapping: dict[str, Any], header: int, sheet: str | int
) -> tuple[pd.DataFrame, int]:
    zone = ZoneInfo(mapping["timezone"])
    raw = pd.read_excel(path, header=header, sheet_name=sheet, dtype=object)
    sources = [mapping.get(key) for key in FIELDS]
    if len(set(sources)) != len(FIELDS) or any(col not in raw for col in sources):
        raise ValueError("Укажите отдельную колонку для каждого поля исследования")
    df = raw[sources].copy()
    df.columns = list(FIELDS)
    refused = df["process_status"].astype(str).str.strip().str.casefold().eq("отказ")
    df = df.loc[~refused].copy()
    for col in FIELDS:
        if df[col].isna().any() or df[col].astype(str).str.strip().eq("").any():
            raise ValueError(f"Пустое значение в колонке «{mapping[col]}»")
    for col in ("timestamp_start", "timestamp_end", "deadline"):
        series = df[col].infer_objects()
        dates = parse_excel_datetime(series)
        if dates.dt.tz is None:
            dates = dates.dt.tz_localize(zone)
        df[col] = dates.dt.tz_convert("UTC")
    for col in ("case_id", "activity", "resource", "department", "task_id"):
        df[col] = df[col].astype(str).str.strip()
    df = df.drop_duplicates()
    if df["task_id"].duplicated().any():
        raise ValueError("Номер задачи повторяется со значениями, которые различаются")
    calendar = WorkdayCalculator(timezone=zone)
    df["attributes"] = [
        {
            "task_id": r.task_id,
            "deadline": r.deadline.isoformat(),
            "day": r.timestamp_start.tz_convert(zone).date().isoformat(),
            "seconds": calendar.working_seconds(r.timestamp_start, r.timestamp_end),
            "late": r.timestamp_end > r.deadline,
        }
        for r in df.itertuples()
    ]
    return df, int(refused.sum())
