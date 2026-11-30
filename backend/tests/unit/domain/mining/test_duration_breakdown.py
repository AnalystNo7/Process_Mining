from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from app.domain.mining.workday import WorkdayCalculator
from app.services.duration_breakdown_service import duration_event


def test_duration_breakdown_uses_operation_dates_and_request_working_time() -> None:
    zone = ZoneInfo("Europe/Samara")
    row = SimpleNamespace(
        case_id="case-1",
        department="Подразделение",
        resource="Сотрудник",
        timestamp_start=datetime(2026, 10, 2, 17, 55, tzinfo=zone),
        timestamp_end=datetime(2026, 10, 5, 9, 5, tzinfo=zone),
        attributes={"task_id": "task-1", "seconds": 540},
    )
    calendar = WorkdayCalculator(timezone=zone)
    operation = duration_event(row, "Согласование", calendar, is_request=False)
    assert operation["calendar_seconds"] == 227400
    assert operation["working_seconds"] == 600
    assert operation["case_id"] == "case-1"
    assert operation["task_id"] is None

    task = duration_event(row, "Смена собственника", calendar, is_request=True)
    assert task["task_id"] == "task-1"
    assert task["working_seconds"] == 540
    assert task["started_at"] == "2026-10-02T17:55:00+04:00"
