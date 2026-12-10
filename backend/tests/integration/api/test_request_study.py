from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.db.models.datasets import PhysicalDataset
from app.db.models.event_log import EventLog

_ZONE = ZoneInfo("Europe/Samara")


@pytest.fixture
async def study_url(client, analyst_user, db_session) -> str:
    headers = analyst_user.headers
    project = await client.post("/api/v1/projects", headers=headers, json={"name": "P"})
    pid = project.json()["id"]
    physical = PhysicalDataset(
        project_id=pid,
        name="Tasks",
        file_name="tasks.xlsx",
        file_size_bytes=1,
        file_hash="hash",
        storage_path="",
        column_mapping={
            "study": "requests",
            "timezone": str(_ZONE),
        },
        total_events=4,
        total_cases=3,
        unique_activities=2,
        health_status="good",
        health_report={},
        uploaded_by=analyst_user.id,
        status="ready",
    )
    db_session.add(physical)
    await db_session.flush()

    def task(number, day, process, department, seconds, request, late=False):
        # 19:59 UTC — последние минуты календарного дня в Самаре.
        start = datetime(2026, 10, day, 19, 59, tzinfo=UTC)
        return EventLog(
            physical_dataset_id=physical.id,
            case_id=request,
            activity=process,
            timestamp_start=start,
            timestamp_end=start + timedelta(seconds=seconds + 60),
            department=department,
            resource=f"E-{department}",
            attributes={
                "day": start.astimezone(_ZONE).date().isoformat(),
                "seconds": seconds,
                "task_id": number,
                "late": late,
            },
        )

    db_session.add_all(
        [
            task("old", 24, "A", "D1", 90, "old-request"),
            task("zero", 25, "A", "D1", 0, "R1"),
            task("short", 31, "A", "D2", 60, "R1"),
            task("long", 31, "B", "D2", 300, "R2", late=True),
        ]
    )
    await db_session.commit()
    virtual = await client.post(
        f"/api/v1/projects/{pid}/virtual-datasets",
        headers=headers,
        json={"name": "VD", "physical_dataset_id": physical.id},
    )
    return f"/api/v1/projects/{pid}/virtual-datasets/{virtual.json()['id']}/analytics/request-study"


async def test_request_study_matches_full_period_metrics_and_population(
    client,
    analyst_user,
    study_url,
) -> None:
    resp = await client.get(study_url, headers=analyst_user.headers, params={"weighted": True})
    assert resp.status_code == 200
    summary = resp.json()
    assert summary["period"] == ["2026-10-25", "2026-10-31"]
    assert summary["stats"] == pytest.approx(
        {
            "count": 3,
            "requests": 2,
            "mean": 120,
            "median": 60,
            "p90": 252,
            "late": 1,
            "outside": 1,
            "sla": 200 / 3,
        }
    )
    comparison = {row["department"]: row for row in summary["comparison"]}
    assert comparison["D2"]["adjusted"] == 120
    assert comparison["D2"]["reference"] == 97.5
    assert comparison["D1"]["adjusted"] is None
    assert "task_id" not in resp.text

    response = await client.get(
        study_url,
        headers=analyst_user.headers,
        params={
            "period": "all",
            "weekly": True,
            "cell_from": "2026-10-26",
            "cell_to": "2026-11-01",
        },
    )
    all_time = response.json()
    assert response.status_code == 200
    assert all_time["stats"]["count"] == 4
    assert all_time["stats"]["requests"] == 3
    assert sum(row["count"] for row in all_time["heatmap"] if row["day"] == "2026-10-26") == 2
    assert [(r["employee"], r["count"]) for r in all_time["staff"]] == [("E-D2", 2)]


async def test_request_tasks_page_and_empty_summary(client, analyst_user, study_url) -> None:
    params = {"group_by": "department", "group_name": "D2", "page_size": 1}
    pages = [
        await client.get(
            f"{study_url}/tasks", headers=analyst_user.headers, params={**params, "page": page}
        )
        for page in (1, 2, 3)
    ]
    assert [res.status_code for res in pages] == [200, 200, 200]
    assert [res.json()["total"] for res in pages] == [2, 2, 2]
    first = pages[0].json()["items"][0]
    assert first["task_id"] == "long"
    assert first["case_id"] == "R2"
    assert first["working_seconds"] == 300
    assert first["calendar_seconds"] == 360
    assert pages[1].json()["items"][0]["task_id"] == "short"
    assert pages[2].json()["items"] == []
    empty = await client.get(
        study_url,
        headers=analyst_user.headers,
        params={
            "period": "custom",
            "date_from": "2026-09-01",
            "date_to": "2026-09-30",
            "weighted": True,
        },
    )
    assert empty.status_code == 200
    assert empty.json()["stats"]["count"] == 0
    assert empty.json()["stats"]["median"] is None
