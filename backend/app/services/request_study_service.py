"""Сводка исследования и постраничный просмотр задач за выбранный период."""

from datetime import date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd
from sqlalchemy import Boolean, ColumnElement, Float, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.db.models.datasets import VirtualDataset
from app.db.models.event_log import EventLog
from app.db.repositories.event_log import PostgresEventLogRepository
from app.domain.mining.workday import WorkdayCalculator
from app.schemas.request_study import StudyFilters, StudySummaryQuery, StudyTasksQuery
from app.services.duration_breakdown_service import duration_event

_SECONDS = cast(EventLog.attributes["seconds"].astext, Float)
_LATE = cast(EventLog.attributes["late"].astext, Boolean)
_COLUMNS = ["request", "process", "department", "employee", "day", "seconds", "late"]


async def _period(
    db: AsyncSession,
    dataset_id: int,
    zone: ZoneInfo,
    filters: StudyFilters,
) -> tuple[date, date] | None:
    if filters.period == "all":
        return None
    if filters.period == "custom" and filters.date_from and filters.date_to:
        return filters.date_from, filters.date_to
    latest = await PostgresEventLogRepository(db).latest_event_start(dataset_id)
    if latest is None:
        return None
    last = latest.astimezone(zone).date()
    return last - timedelta(days=6), last


def _bounds(period: tuple[date, date] | None, zone: ZoneInfo) -> list[ColumnElement[bool]]:
    if period is None:
        return []
    first, last = period
    return [
        EventLog.timestamp_start >= datetime.combine(first, time.min, zone),
        EventLog.timestamp_start < datetime.combine(last + timedelta(days=1), time.min, zone),
    ]


def _base_conditions(
    dataset_id: int,
    period: tuple[date, date] | None,
    zone: ZoneInfo,
    filters: StudyFilters,
) -> list[ColumnElement[bool]]:
    conditions = [EventLog.physical_dataset_id == dataset_id, *_bounds(period, zone)]
    if filters.process is not None:
        conditions.append(EventLog.activity == filters.process)
    return conditions


def _records(df: pd.DataFrame) -> list[dict[str, Any]]:
    return df.astype(object).where(df.notna(), None).to_dict(orient="records")  # type: ignore[no-any-return]


def _group_stats(rows: pd.DataFrame, keys: list[str]) -> pd.DataFrame:
    groups = rows.groupby(keys, sort=False, dropna=False)
    stats = groups.agg(
        count=("seconds", "size"),
        mean=("seconds", "mean"),
        late=("late", "sum"),
        outside=("outside", "sum"),
    )
    stats["median"] = groups["seconds"].quantile(0.5)
    stats["p90"] = groups["seconds"].quantile(0.9)
    stats["sla"] = 100 * (stats["count"] - stats["late"]) / stats["count"]
    return stats.reset_index()


def _breakdown(
    rows: pd.DataFrame,
    column: str,
    names: list[str | None],
) -> list[dict[str, Any]]:
    groups = rows.groupby(rows[column].fillna(""), sort=False)["seconds"].agg(["size", "mean"])
    counts = groups["size"].to_dict()
    means = groups["mean"].to_dict()
    return [
        {
            "name": name or None,
            "count": int(counts.get(name or "", 0)),
            "seconds": means.get(name or ""),
        }
        for name in dict.fromkeys(name or None for name in names)
    ]


def _summary(
    records: list[Any],
    values: dict[str, list[str | None]],
    population: dict[str, int],
    filters: StudySummaryQuery,
    period: tuple[date, date] | None,
) -> dict[str, Any]:
    base = pd.DataFrame(records, columns=_COLUMNS).astype({"seconds": "float64", "late": bool})
    base["outside"] = base["seconds"].eq(0)
    scoped = base if filters.department is None else base[base["department"].eq(filters.department)]
    rows = scoped if filters.employee is None else scoped[scoped["employee"].eq(filters.employee)]
    count = len(rows)
    late = int(rows["late"].sum())
    secs = rows["seconds"]
    stats = {
        "count": count,
        "requests": int(rows["request"].nunique()),
        "mean": float(secs.mean()) if count else None,
        "median": float(secs.quantile(0.5)) if count else None,
        "p90": float(secs.quantile(0.9)) if count else None,
        "late": late,
        "outside": int(rows["outside"].sum()),
        "sla": 100 * (count - late) / count if count else None,
    }

    combined = filters.weighted and filters.process is None
    reference = base.groupby("process", sort=False)["seconds"].mean()
    if combined:
        comparison = _group_stats(rows, ["department"])
        weights = pd.Series(population, dtype="float64")
        mean_by_process = rows.groupby(["department", "process"], sort=False)["seconds"].mean()
        if len(weights) and not comparison.empty:
            means = mean_by_process.unstack().reindex(columns=weights.index)
            comparison["adjusted"] = comparison["department"].map(
                means.mul(weights).sum(axis=1, min_count=len(weights)) / weights.sum(),
            )
            comparison["reference"] = (
                reference.reindex(weights.index).mul(weights).sum(min_count=len(weights))
                / weights.sum()
            )
        else:
            comparison["adjusted"] = None
            comparison["reference"] = None
        comparison["kind"] = "Все виды"
    else:
        comparison = _group_stats(rows, ["department", "process"]).rename(
            columns={"process": "kind"},
        )
        comparison["reference"] = comparison["kind"].map(reference)
        comparison["adjusted"] = comparison["mean"]
    comparison["delta"] = comparison["adjusted"] - comparison["reference"]

    staff_rows = rows
    if filters.cell_from and filters.cell_to:
        staff_rows = rows[
            rows["day"].between(filters.cell_from.isoformat(), filters.cell_to.isoformat())
        ]
    staff = _group_stats(staff_rows, ["department", "employee"])
    by_day = rows
    if filters.weekly and count:
        days = pd.to_datetime(rows["day"])
        week_starts = days - pd.to_timedelta(days.dt.day_of_week, unit="D")
        by_day = rows.assign(day=week_starts.dt.strftime("%Y-%m-%d"))
    heatmap = by_day.groupby(["department", "day"], sort=False).agg(
        count=("seconds", "size"),
        mean=("seconds", "mean"),
        late=("late", "sum"),
    )

    return {
        "period": [d.isoformat() for d in period] if period else None,
        "stats": stats,
        "comparison": _records(comparison),
        "staff": _records(staff),
        "heatmap": _records(heatmap.reset_index()),
        "durations": {
            "department": _breakdown(rows, "department", values["department"]),
            "employee": _breakdown(rows, "employee", values["resource"]),
        },
        "options": {
            "processes": sorted(a for a in values["activity"] if a is not None),
            "departments": sorted(base["department"].dropna().unique()),
            "employees": sorted(scoped["employee"].dropna().unique()),
        },
    }


async def compute_summary(
    db: AsyncSession,
    virtual: VirtualDataset,
    filters: StudySummaryQuery,
) -> dict[str, Any]:
    dataset_id = virtual.physical_dataset_id
    zone = ZoneInfo(virtual.config["timezone"])
    period = await _period(db, dataset_id, zone, filters)
    stmt = select(
        EventLog.case_id,
        EventLog.activity,
        EventLog.department,
        EventLog.resource,
        EventLog.attributes["day"].astext,
        _SECONDS,
        _LATE,
    ).where(*_base_conditions(dataset_id, period, zone, filters))
    records = list((await db.execute(stmt)).all())
    values = await PostgresEventLogRepository(db).filter_values(dataset_id)
    population = {}
    if filters.weighted and filters.process is None:
        stmt_pop = (
            select(EventLog.activity, func.count())
            .where(EventLog.physical_dataset_id == dataset_id)
            .group_by(EventLog.activity)
        )
        population = {activity: count for activity, count in (await db.execute(stmt_pop)).all()}
    return await run_in_threadpool(_summary, records, values, population, filters, period)


async def list_tasks(
    db: AsyncSession,
    virtual: VirtualDataset,
    filters: StudyTasksQuery,
) -> dict[str, Any]:
    dataset_id = virtual.physical_dataset_id
    zone = ZoneInfo(virtual.config["timezone"])
    period = await _period(db, dataset_id, zone, filters)
    conditions = _base_conditions(dataset_id, period, zone, filters)
    if filters.department is not None:
        conditions.append(EventLog.department == filters.department)
    if filters.employee is not None:
        conditions.append(EventLog.resource == filters.employee)
    if filters.cell_from and filters.cell_to:
        conditions.extend(_bounds((filters.cell_from, filters.cell_to), zone))
    if filters.group_by:
        group = EventLog.department if filters.group_by == "department" else EventLog.resource
        conditions.append(
            group == filters.group_name
            if filters.group_name is not None
            else or_(group.is_(None), group == ""),
        )
    total = await db.scalar(select(func.count()).select_from(EventLog).where(*conditions))
    order = _SECONDS.asc() if filters.order == "asc" else _SECONDS.desc()
    stmt = (
        select(EventLog)
        .where(*conditions)
        .order_by(order, EventLog.id)
        .offset((filters.page - 1) * filters.page_size)
        .limit(filters.page_size)
    )
    events = (await db.scalars(stmt)).all()
    calendar = WorkdayCalculator(timezone=zone)
    return {
        "items": [
            duration_event(event, event.activity, calendar, is_request=True) for event in events
        ],
        "total": total,
        "page": filters.page,
        "page_size": filters.page_size,
    }
