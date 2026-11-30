from pathlib import Path

import pandas as pd
import pytest

from app.domain.mining.request_study import FIELDS, load_tasks


def test_task_import_timezone_calendar_and_deduplication(tmp_path: Path) -> None:
    mapping = {key: key for key in FIELDS} | {"timezone": "Europe/Samara"}
    task = {
        "case_id": "r",
        "task_id": "t",
        "resource": "u",
        "department": "d",
        "activity": "a",
        "process_status": "Выполнен",
        "timestamp_start": "2026-10-02 17:55",
        "timestamp_end": "2026-10-05 09:05",
        "deadline": "2026-10-05 09:05",
    }
    path = tmp_path / "tasks.xlsx"
    pd.DataFrame([task, task, task | {"process_status": "Отказ"}]).to_excel(path, index=False)
    frame, refused = load_tasks(path, mapping, 0, 0)
    assert len(frame) == refused == 1
    row = frame.iloc[0]
    assert row.timestamp_start.hour == 13
    assert row.attributes["seconds"] == 600
    assert row.attributes["late"] is False
    pd.DataFrame([task, task | {"department": "other"}]).to_excel(path, index=False)
    with pytest.raises(ValueError, match="Номер задачи"):
        load_tasks(path, mapping, 0, 0)
