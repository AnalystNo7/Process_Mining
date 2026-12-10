import json
from dataclasses import replace

import pandas as pd
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.db.models.datasets import VirtualDataset
from app.db.repositories.event_log import PostgresEventLogRepository
from app.domain.mining.filters import apply_filter, parse_filters
from app.domain.mining.role_mapping import apply_role_mapping
from app.domain.types import EventFilter


def filter_from_query(filters_json: str | None) -> EventFilter | None:
    """Разбирает query-параметр filters (JSON) в EventFilter."""
    if not filters_json:
        return None
    return parse_filters(json.loads(filters_json))


async def load_vd_dataframe(
    db: AsyncSession,
    virtual: VirtualDataset,
    event_filter: EventFilter | None = None,
) -> pd.DataFrame:
    """Загружает событийный лог виртуального датасета, применяет маппинг
    ролей из его immutable-снимка и (опционально) фильтр."""
    repo = PostgresEventLogRepository(db)
    sql_filter = None
    remaining = None
    if event_filter is not None:
        sql_filter = EventFilter(
            case_start_range=event_filter.case_start_range,
            date_range=event_filter.date_range,
            departments=event_filter.departments,
            resources=event_filter.resources,
            activities=event_filter.activities,
            case_ids=event_filter.case_ids,
        )
        remaining = replace(
            event_filter, case_start_range=None, date_range=None, departments=None,
            resources=None, activities=None, case_ids=None,
        )
    df = await repo.load_to_dataframe(virtual.physical_dataset_id, sql_filter)
    mapping = virtual.role_mapping_snapshot.get("mapping", {})

    def prepare() -> pd.DataFrame:
        mapped = apply_role_mapping(df, mapping)
        return mapped if remaining is None else apply_filter(mapped, remaining)

    return await run_in_threadpool(prepare)


def activity_column(activity_level: str) -> str:
    """Имя колонки операции по уровню детализации (raw — сырое, role — с ролями)."""
    return "activity_with_role" if activity_level == "role" else "activity"


def resolve_activity_level(virtual: VirtualDataset, requested: str | None) -> str:
    """Эффективный режим операций: явный query-параметр (raw|role) перекрывает;
    иначе — глобальный режим датасета из config.activity_level (дефолт raw)."""
    if requested in ("raw", "role"):
        return requested
    level = (virtual.config or {}).get("activity_level", "raw")
    return "role" if level == "role" else "raw"
