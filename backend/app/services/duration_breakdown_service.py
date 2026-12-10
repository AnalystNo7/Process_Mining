"""Данные для сравнения средней длительности и просмотра отдельных событий."""

from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.db.models.datasets import VirtualDataset
from app.db.repositories.event_log import PostgresEventLogRepository
from app.domain.mining.workday import WorkdayCalculator
from app.domain.types import EventFilter
from app.services import analytics_service


def duration_event(
    row: Any,
    activity: str,
    calendar: WorkdayCalculator,
    is_request: bool,
) -> dict[str, Any]:
    start, end = row.timestamp_start, row.timestamp_end
    return {
        "case_id": row.case_id,
        "task_id": row.attributes.get("task_id") if is_request else None,
        "activity": activity,
        "department": row.department,
        "employee": row.resource,
        "started_at": start.astimezone(calendar.tz).isoformat(),
        "finished_at": end.astimezone(calendar.tz).isoformat(),
        "calendar_seconds": max(0, (end - start).total_seconds()),
        "working_seconds": (
            row.attributes["seconds"] if is_request else calendar.working_seconds(start, end)
        ),
    }


def _names(names: list[str | None]) -> list[str | None]:
    values = sorted({name for name in names if name})
    return [*values, None] if None in names or "" in names else [*values]


async def compute_duration_breakdown(
    db: AsyncSession,
    virtual: VirtualDataset,
    config: dict[str, Any],
    event_filter: EventFilter | None,
) -> dict[str, Any]:
    events = await analytics_service.load_vd_dataframe(db, virtual, event_filter)
    names = await PostgresEventLogRepository(db).filter_values(virtual.physical_dataset_id)
    is_request = virtual.config.get("study") == "requests"
    timezone = virtual.config["timezone"] if is_request else "Europe/Moscow"
    calendar = WorkdayCalculator(timezone=ZoneInfo(timezone))
    column = "activity" if is_request else analytics_service.activity_column(config["activity_level"])
    def serialize() -> list[dict[str, Any]]:
        return [
            duration_event(row, getattr(row, column), calendar, is_request)
            for row in events.itertuples(index=False)
        ]

    return {
        "is_request": is_request,
        "departments": _names(names["department"]),
        "employees": _names(names["resource"]),
        "events": await run_in_threadpool(serialize),
    }
