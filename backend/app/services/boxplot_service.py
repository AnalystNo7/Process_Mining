"""Статистика боксплота и страницы видимых выбросов."""

from collections import OrderedDict
from collections.abc import Iterator
from dataclasses import asdict, dataclass
from heapq import merge
from itertools import islice
from time import monotonic
from typing import Any

import numpy as np
import pandas as pd
from numpy.typing import NDArray
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.db.models.datasets import PhysicalDataset, VirtualDataset
from app.domain.mining.duration import boxplot_statistics, operation_duration_groups
from app.domain.types import EventFilter
from app.services import analytics_service

_PAGE_SIZE = 1000
_LIST_PAGE_SIZE = 100
_CACHE_ENTRIES = 4
_CACHE_SECONDS = 120
_MAX_BYTES_PER_ENTRY = 16 * 1024 * 1024


@dataclass(frozen=True)
class _Series:
    stats: dict[str, Any]
    values: NDArray[np.float64]
    lower: int
    upper: int

    @property
    def name(self) -> str:
        return str(self.stats["name"])


@dataclass(frozen=True)
class Boxplot:
    series: list[_Series]
    typical_end: float
    full_end: float

    def summary(self) -> dict[str, Any]:
        return {
            "traces": [s.stats for s in self.series],
            "typical_end": self.typical_end,
            "full_end": self.full_end,
            "outside_count": sum(
                len(s.values) - int(s.values.searchsorted(self.typical_end, "right"))
                for s in self.series
            ),
        }

    def points(self, low: float, high: float, page: int) -> dict[str, Any]:
        offset = (page - 1) * _PAGE_SIZE
        available = _PAGE_SIZE
        total = 0
        points = []
        for s in self.series:
            left = int(s.values.searchsorted(low, "left"))
            right = int(s.values.searchsorted(high, "right"))
            before = s.values[left : min(right, s.lower)]
            after = s.values[max(left, s.upper) : right]
            visible = []
            for segment in (before, after):
                size = len(segment)
                total += size
                if offset < size and available:
                    picked = segment[offset : offset + available]
                    visible.extend(picked.tolist())
                    available -= len(picked)
                offset = max(0, offset - size)
            points.append({"name": s.name, "values": visible, "after": len(s.values) - right})
        return {"series": points, "total": total, "page": page, "page_size": _PAGE_SIZE}

    def outside(self, page: int) -> dict[str, Any]:
        offset = (page - 1) * _LIST_PAGE_SIZE
        samples = [
            s.values[s.values.searchsorted(self.typical_end, "right") :][::-1] for s in self.series
        ]
        total = sum(map(len, samples))
        ranked = merge(
            *(_longest(values, s.name) for values, s in zip(samples, self.series, strict=True))
        )
        items = (
            [
                {"name": name, "value": -value}
                for value, name in islice(ranked, offset, min(total, offset + _LIST_PAGE_SIZE))
            ]
            if offset < total
            else []
        )
        return {
            "items": items,
            "total": total,
            "page": page,
            "page_size": _LIST_PAGE_SIZE,
        }


def _longest(values: NDArray[np.float64], name: str) -> Iterator[tuple[float, str]]:
    return ((-float(value), name) for value in values)


def build_boxplot(df: pd.DataFrame, column: str, limit: int, sort_by: str) -> Boxplot:
    series = []
    full_end = 1.0
    upper_whisker = 0.0
    for name, values in operation_duration_groups(df, column, limit, sort_by):
        ordered = np.sort(values)
        stats = boxplot_statistics(name, ordered)
        fence = 1.5 * (stats["q3"] - stats["q1"])
        lower = int(ordered.searchsorted(stats["q1"] - fence, "left"))
        upper = int(ordered.searchsorted(stats["q3"] + fence, "right"))
        last_inlier = float(ordered[upper - 1])
        stats["lowerfence"] = min(stats["q1"], float(ordered[lower]))
        stats["upperfence"] = max(stats["q3"], last_inlier)
        upper_whisker = max(upper_whisker, last_inlier)
        full_end = max(full_end, stats["max"])
        series.append(_Series(stats, ordered, lower, upper))
    return Boxplot(series, min(full_end, max(1.0, upper_whisker * 1.05)), full_end)


_cache: OrderedDict[tuple[Any, ...], tuple[float, Boxplot]] = OrderedDict()


async def load_boxplot(
    db: AsyncSession,
    virtual: VirtualDataset,
    event_filter: EventFilter | None,
    config: dict[str, Any],
) -> Boxplot:
    level = analytics_service.resolve_activity_level(virtual, None)
    limit = int(config.get("limit", 15))
    sort_by = config.get("sort_by", "frequency")
    if sort_by not in ("frequency", "duration"):
        sort_by = "frequency"
    physical = await db.get(PhysicalDataset, virtual.physical_dataset_id)
    mapping = virtual.role_mapping_snapshot.get("mapping", {}) if level == "role" else {}
    key = (
        virtual.id,
        virtual.physical_dataset_id,
        physical.uploaded_at if physical else None,
        physical.total_events if physical else None,
        level,
        limit,
        sort_by,
        repr(sorted(mapping.items())),
        repr(asdict(event_filter)) if event_filter else None,
    )
    cached = _cache.get(key)
    if cached and cached[0] > monotonic():
        _cache.move_to_end(key)
        return cached[1]

    df = await analytics_service.load_vd_dataframe(db, virtual, event_filter)
    result = await run_in_threadpool(
        build_boxplot,
        df,
        analytics_service.activity_column(level),
        limit,
        sort_by,
    )
    if (
        physical
        and physical.status == "ready"
        and (sum(s.values.nbytes for s in result.series) <= _MAX_BYTES_PER_ENTRY)
    ):
        _cache[key] = (monotonic() + _CACHE_SECONDS, result)
        _cache.move_to_end(key)
        while len(_cache) > _CACHE_ENTRIES:
            _cache.popitem(last=False)
    return result
