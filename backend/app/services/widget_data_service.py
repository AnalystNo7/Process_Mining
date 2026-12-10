"""Расчёт данных для отрисовки виджетов дашборда (см. 04_UI.md, T26-T29)."""

from dataclasses import dataclass
from functools import cached_property
from typing import Any

import pandas as pd
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.core.exceptions import BusinessRuleError, EntityNotFoundError
from app.db.models.dashboards import Dashboard, DashboardWidget
from app.db.models.datasets import VirtualDataset
from app.domain.mining.duration import (
    compute_case_duration_cdf,
    compute_duration_bottleneck_heatmap,
    compute_operation_durations_boxplot,
    compute_sojourn_vs_own,
)
from app.domain.mining.dynamics import (
    compute_case_flow,
    compute_events_per_case_histogram,
    compute_monthly_dynamics,
    compute_operations_dynamics,
)
from app.domain.mining.filters import parse_filters
from app.domain.mining.graph import build_dfg, filter_dfg, limit_dfg
from app.domain.mining.resources import compute_resource_workload
from app.domain.mining.rework import (
    compute_global_rework_pct,
    compute_operation_summary_short,
    compute_rework_per_operation,
)
from app.domain.mining.sla import aggregate_sla_compliance, evaluate_sla
from app.domain.mining.variants import summarize_variants
from app.domain.mining.workday import WorkdayCalculator
from app.domain.types import EventFilter
from app.services import analytics_service, boxplot_service, dashboard_service
from app.services.duration_breakdown_service import compute_duration_breakdown
from app.tasks.compute_stats import build_stats


def format_duration_seconds(seconds: float) -> str:
    """Адаптивно: до 2 старших единиц, с секундами для коротких значений.
    Примеры: «12с», «45м 12с», «3ч 25м», «2д 3ч»."""
    s = round(seconds)
    if s < 60:
        return f"{s}с"
    if s < 3600:
        minutes, sec = divmod(s, 60)
        return f"{minutes}м {sec}с" if sec else f"{minutes}м"
    if s < 86400:
        hours, rem = divmod(s, 3600)
        minutes = rem // 60
        return f"{hours}ч {minutes}м" if minutes else f"{hours}ч"
    days, rem = divmod(s, 86400)
    hours = rem // 3600
    return f"{days}д {hours}ч" if hours else f"{days}д"


def _pick_duration_unit(max_seconds: float) -> tuple[str, float]:
    """Единица для оси длительности по масштабу серии: (подпись, делитель)."""
    if max_seconds < 90:
        return "секунды", 1.0
    if max_seconds < 90 * 60:
        return "минуты", 60.0
    if max_seconds < 48 * 3600:
        return "часы", 3600.0
    return "дни", 86400.0


def format_value(value: Any, fmt: str) -> str:
    if value is None:
        return "—"
    if fmt == "number":
        return f"{int(value):,}".replace(",", " ")
    if fmt == "percent":
        return f"{float(value):.2f}%".replace(".", ",")
    if fmt == "duration":
        return format_duration_seconds(float(value))
    if fmt == "date":
        return str(value)[:10]
    return str(value)


_GRANULARITY_WIDGETS = {
    "monthly_dynamics",
    "operations_dynamics",
    "case_flow_cumulative",
}


@dataclass
class _Selection:
    virtual: VirtualDataset
    event_filter: EventFilter | None
    frame: pd.DataFrame | None

    @property
    def events(self) -> pd.DataFrame:
        assert self.frame is not None
        return self.frame

    @cached_property
    def stats(self) -> dict[str, Any]:
        level = analytics_service.resolve_activity_level(self.virtual, None)
        return build_stats(self.events, analytics_service.activity_column(level))


def _saved_kpis(virtual: VirtualDataset, event_filter: EventFilter | None) -> dict[str, Any]:
    if event_filter is None and analytics_service.resolve_activity_level(virtual, None) == "raw":
        return virtual.cached_stats or {}
    return {}


def _widget_filter(widget: DashboardWidget, global_filters: dict[str, Any]) -> EventFilter | None:
    event_filter = parse_filters(global_filters if widget.use_global_filters else widget.local_filters)
    return None if event_filter == EventFilter() else event_filter


def _month_column(df: pd.DataFrame) -> pd.Series:
    return (
        df["timestamp_start"]
        .dt.tz_convert("Europe/Moscow")
        .dt.tz_localize(None)
        .dt.to_period("M")
        .astype(str)
    )


def _kpi_card(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    metric = config.get("metric", "total_cases")
    fmt = config.get("format", "number")
    saved = _saved_kpis(selection.virtual, selection.event_filter)
    value = saved[metric] if metric in saved else selection.stats.get(metric)
    return {"value": value, "formatted": format_value(value, fmt), "delta": None}


def _monthly_dynamics(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    granularity = str(config.get("granularity", "M"))
    result = compute_monthly_dynamics(
        df, activity_filter=config.get("activity_filter"), granularity=granularity,
    )
    secs = result["avg_sojourn_seconds"]
    valid = secs.dropna()
    _, divisor = _pick_duration_unit(float(valid.max()) if len(valid) else 0.0)

    line_data: list[dict[str, Any]] = []
    line_text: list[str] = []
    for _, row in result.iterrows():
        sec = row["avg_sojourn_seconds"]
        if pd.isna(sec):
            line_data.append({"x": str(row["month"]), "y": None})
            line_text.append("—")
        else:
            line_data.append(
                {"x": str(row["month"]), "y": round(float(sec) / divisor, 2)}
            )
            line_text.append(format_duration_seconds(float(sec)))

    return {
        "data": [
            {"x": str(row["month"]), "y": int(row["n_events"])}
            for _, row in result.iterrows()
        ],
        "line_data": line_data,
        "line_text": line_text,
        "x_label": {"D": "День", "W": "Неделя", "M": "Месяц", "Q": "Квартал",
                    "Y": "Год"}.get(granularity, "Период"),
        "y_label": "Количество операций",
    }


_BAR_SOURCES = {
    "top_departments": "department",
    "top_resources": "resource",
    "top_activities": "activity",
}


def _bar_or_line_chart(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    source = config.get("data_source", "monthly_dynamics")
    limit = int(config.get("limit", 20))

    if source == "monthly_dynamics":
        result = compute_monthly_dynamics(df)
        return {
            "data": [
                {"x": str(row["month"]), "y": int(row["n_events"])}
                for _, row in result.iterrows()
            ],
            "x_label": "Месяц",
            "y_label": "Количество операций",
        }

    column = _BAR_SOURCES.get(source)
    if column is None or column not in df.columns:
        raise BusinessRuleError(f"Неизвестный источник данных: {source}")
    counts = (
        df.dropna(subset=[column])
        .groupby(column)
        .size()
        .sort_values(ascending=False)
        .head(limit)
    )
    return {
        "data": [{"x": str(key), "y": int(val)} for key, val in counts.items()],
        "x_label": column,
        "y_label": "Количество операций",
    }


def _heatmap(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    y_axis = config.get("y_axis", "department")
    if len(df) == 0 or y_axis not in df.columns:
        return {"cells": [], "x_label": "Месяц", "y_label": y_axis}
    work = df.dropna(subset=[y_axis]).copy()
    work["month"] = _month_column(work)
    grouped = work.groupby([y_axis, "month"]).size()
    return {
        "cells": [
            {"x": str(month), "y": str(key), "value": int(count)}
            for (key, month), count in grouped.items()
        ],
        "x_label": "Месяц",
        "y_label": y_axis,
    }


def _rework_table(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    limit = int(config.get("limit", 25))
    rework_df = compute_rework_per_operation(df, column)
    return {
        "rows": [
            {
                "activity": str(row["activity"]),
                "total": int(row["total"]),
                "repeats": int(row["repeats"]),
                "rework_pct": float(row["rework_pct"]),
            }
            for _, row in rework_df.head(limit).iterrows()
        ],
        "global_rework_pct": compute_global_rework_pct(df, column),
    }


def _resource_analysis_table(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    limit = int(config.get("limit", 30))
    workload = compute_resource_workload(df)
    return {
        "rows": [
            {
                "resource": str(row["resource"]),
                "n_cases": int(row["n_cases"]),
                "n_events": int(row["n_events"]),
                "avg_own_duration_seconds": float(row["avg_own_duration_seconds"]),
                "n_unique_activities": int(row["n_unique_activities"]),
            }
            for _, row in workload.head(limit).iterrows()
        ]
    }


def _dfg_to_cytoscape(
    df: pd.DataFrame, column: str, min_edge_pct: float, max_nodes: int
) -> dict[str, Any]:
    # T43.1: применяем limit_dfg, чтобы Cytoscape dagre-layout (O(n²)) не
    # зависал на датасетах с 50+ операциями. Дефолты задаются в _process_graph.
    graph = limit_dfg(filter_dfg(build_dfg(df, column), min_edge_pct), max_nodes)
    return {
        "nodes": [
            {
                "data": {
                    "id": node.activity,
                    "label": node.activity,
                    "count": node.count,
                    "avg_duration_sec": node.avg_own_duration_seconds,
                }
            }
            for node in graph.nodes
        ],
        "edges": [
            {
                "data": {
                    "id": f"{edge.from_activity}->{edge.to_activity}",
                    "source": edge.from_activity,
                    "target": edge.to_activity,
                    "count": edge.count,
                    "avg_duration_sec": edge.avg_duration_seconds,
                }
            }
            for edge in graph.edges
        ],
        "start_activities": graph.start_activities,
        "end_activities": graph.end_activities,
    }


def _process_graph(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    # Safe defaults для дашборд-виджета (T43.1): без limit_dfg dagre-layout
    # Cytoscape висит на сотнях узлов. 5% порог и 60 узлов — те же значения,
    # что использует /analytics/process-map endpoint.
    return _dfg_to_cytoscape(
        df,
        column,
        float(config.get("min_edge_frequency_pct", 5.0)),
        int(config.get("max_nodes", 60)),
    )


def _top_paths_graph(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    n_paths = int(config.get("n_paths", 5))
    variants_df, coverage = summarize_variants(df, n_paths, column)
    return {
        "variants": [
            {
                "trace": list(row["trace"]),
                "n_cases": int(row["n_cases"]),
                "avg_duration_seconds": float(row["avg_duration_seconds"]),
            }
            for _, row in variants_df.iterrows()
        ],
        "coverage": coverage,
    }


def _operations_dynamics(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    result = compute_operations_dynamics(df, granularity=str(config.get("granularity", "M")))
    return {
        "bars": [
            {"x": str(row["bucket"]), "y": int(row["n_events"])}
            for _, row in result.iterrows()
        ],
        "line": [
            {"x": str(row["bucket"]), "y": float(row["events_per_case"])}
            for _, row in result.iterrows()
        ],
        "bar_label": "Кол-во операций",
        "line_label": "Кол-во операций на экземпляр",
        "granularity": str(config.get("granularity", "M")),
    }


def _events_per_case_histogram(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    hist = compute_events_per_case_histogram(df)
    return {
        "data": [
            {"x": int(row["events_in_case"]), "y": int(row["n_cases"])}
            for _, row in hist.iterrows()
        ],
        "x_label": "Кол-во операций в экземпляре",
        "y_label": "Кол-во экземпляров",
    }


def _case_flow_cumulative(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    flow = compute_case_flow(df, granularity=str(config.get("granularity", "M")))
    return {
        "inflow": [
            {"x": str(row["bucket"]), "y": int(row["cum_started"])}
            for _, row in flow.iterrows()
        ],
        "outflow": [
            {"x": str(row["bucket"]), "y": int(row["cum_ended"])}
            for _, row in flow.iterrows()
        ],
        "inflow_label": "Входящий поток",
        "outflow_label": "Исходящий поток",
        "granularity": str(config.get("granularity", "M")),
    }


def _operations_summary_short(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    summary = compute_operation_summary_short(df, column)
    limit = int(config.get("limit", 50))
    return {
        "rows": [
            {
                "activity": str(row["activity"]),
                "pct_cases": float(row["pct_cases"]),
                "avg_own_duration_seconds": float(row["avg_own_duration_seconds"]),
                "rework_pct": float(row["rework_pct"]),
            }
            for _, row in summary.head(limit).iterrows()
        ]
    }


def _operation_durations_boxplot(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    sort_by = config.get("sort_by", "frequency")
    if sort_by not in ("frequency", "duration"):
        sort_by = "frequency"
    return compute_operation_durations_boxplot(
        df, column, int(config.get("limit", 15)), sort_by
    )


def _case_duration_cdf(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    sla_hours = config.get("sla_target_hours", 24)
    sla_seconds = float(sla_hours) * 3600 if sla_hours else None
    return compute_case_duration_cdf(df, sla_seconds)


def _duration_bottleneck_heatmap(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    dimension = config.get("dimension", "department")
    if dimension not in ("department", "resource"):
        dimension = "department"
    sort_by = config.get("sort_by", "duration")
    if sort_by not in ("duration", "frequency"):
        sort_by = "duration"
    stat = config.get("stat", "median")
    if stat not in ("median", "mean"):
        stat = "median"
    return compute_duration_bottleneck_heatmap(
        df, column, dimension, int(config.get("limit", 10)), sort_by, stat,
        int(config.get("col_limit", 10)),
    )


def _sojourn_vs_own(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    column = analytics_service.activity_column(config.get("activity_level", "raw"))
    sort_by = config.get("sort_by", "frequency")
    if sort_by not in ("frequency", "duration"):
        sort_by = "frequency"
    return compute_sojourn_vs_own(
        df, column, int(config.get("limit", 15)), sort_by
    )


def _sla_compliance_table(
    selection: _Selection, config: dict[str, Any],
) -> dict[str, Any]:
    df = selection.events
    evaluated = evaluate_sla(df, selection.virtual.sla_rules_snapshot, WorkdayCalculator())
    result = aggregate_sla_compliance(evaluated)
    rows = result["rows"]
    if config.get("show_only_operations_with_rules"):
        rows = [row for row in rows if row["events_with_sla"] > 0]
    return {"rows": rows, "overall_compliance_pct": result["overall_compliance_pct"]}


_HANDLERS = {
    "kpi_card": _kpi_card,
    "monthly_dynamics": _monthly_dynamics,
    "operations_dynamics": _operations_dynamics,
    "events_per_case_histogram": _events_per_case_histogram,
    "case_flow_cumulative": _case_flow_cumulative,
    "operations_summary_short": _operations_summary_short,
    "bar_chart": _bar_or_line_chart,
    "line_chart": _bar_or_line_chart,
    "heatmap": _heatmap,
    "rework_table": _rework_table,
    "resource_analysis_table": _resource_analysis_table,
    "process_graph": _process_graph,
    "top_paths_graph": _top_paths_graph,
    "sla_compliance_table": _sla_compliance_table,
    "operation_durations_boxplot": _operation_durations_boxplot,
    "case_duration_cdf": _case_duration_cdf,
    "duration_bottleneck_heatmap": _duration_bottleneck_heatmap,
    "sojourn_vs_own": _sojourn_vs_own,
}


_OVERVIEW_WIDGET_TYPES = frozenset({
    "kpi_card",
    "monthly_dynamics",
    "events_per_case_histogram",
    "case_flow_cumulative",
    "rework_table",
    "top_paths_graph",
})


def _widget_config(
    widget: DashboardWidget, virtual: VirtualDataset, filters: dict[str, Any],
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    config = dict(widget.config or {})
    if widget.widget_type in _GRANULARITY_WIDGETS and "granularity" not in config:
        granularity = str(filters.get("granularity", "M")).upper()
        config["granularity"] = granularity if granularity in {"D", "W", "M", "Q", "Y"} else "M"
    config["activity_level"] = analytics_service.resolve_activity_level(virtual, None)
    if overrides:
        config.update({k: v for k, v in overrides.items() if v is not None})
    return config


async def _load_selection(
    db: AsyncSession, virtual: VirtualDataset, event_filter: EventFilter | None,
    widgets: list[DashboardWidget],
) -> _Selection:
    saved = _saved_kpis(virtual, event_filter)
    all_cached = all(
        widget.widget_type == "kpi_card" and widget.config.get("metric", "total_cases") in saved
        for widget in widgets
    )
    frame = None if all_cached else await analytics_service.load_vd_dataframe(
        db, virtual, event_filter,
    )
    return _Selection(virtual, event_filter, frame)


async def compute_overview_data(
    db: AsyncSession, dashboard: Dashboard, widgets: list[DashboardWidget],
) -> dict[int, dict[str, Any]]:
    virtual = await db.get(VirtualDataset, dashboard.virtual_dataset_id)
    if virtual is None:
        raise EntityNotFoundError("Виртуальный датасет не найден")
    filters = await dashboard_service.effective_dashboard_filters(db, dashboard, use_period=True)
    groups: list[tuple[EventFilter | None, list[DashboardWidget]]] = []
    for widget in widgets:
        if widget.tab != "overview" or widget.widget_type not in _OVERVIEW_WIDGET_TYPES:
            continue
        event_filter = _widget_filter(widget, filters)
        for existing, members in groups:
            if existing == event_filter:
                members.append(widget)
                break
        else:
            groups.append((event_filter, [widget]))

    def compute_group(
        selection: _Selection, members: list[DashboardWidget],
    ) -> dict[int, dict[str, Any]]:
        return {
            widget.id: _HANDLERS[widget.widget_type](
                selection, _widget_config(widget, virtual, filters),
            )
            for widget in members
        }

    result: dict[int, dict[str, Any]] = {}
    for event_filter, members in groups:
        selection = await _load_selection(db, virtual, event_filter, members)
        result.update(await run_in_threadpool(compute_group, selection, members))
    return result


async def _widget_context(
    db: AsyncSession,
    widget: DashboardWidget,
    overrides: dict[str, Any] | None,
    use_dashboard_period: bool,
) -> tuple[VirtualDataset, EventFilter | None, dict[str, Any]]:
    dashboard = await db.get(Dashboard, widget.dashboard_id)
    if dashboard is None:
        raise EntityNotFoundError("Дашборд виджета не найден")
    virtual = await db.get(VirtualDataset, dashboard.virtual_dataset_id)
    if virtual is None:
        raise EntityNotFoundError("Виртуальный датасет не найден")
    filters = await dashboard_service.effective_dashboard_filters(
        db, dashboard, use_period=use_dashboard_period and widget.use_global_filters,
    )
    event_filter = _widget_filter(widget, filters)
    config = _widget_config(widget, virtual, filters, overrides)
    return virtual, event_filter, config


async def compute_widget_data(
    db: AsyncSession,
    widget: DashboardWidget,
    overrides: dict[str, Any] | None = None,
    *,
    use_dashboard_period: bool = False,
    boxplot_summary: bool = False,
) -> dict[str, Any]:
    """Рассчитывает одну карточку с временными переопределениями её настроек."""
    virtual, event_filter, config = await _widget_context(db, widget, overrides, use_dashboard_period)
    if boxplot_summary and widget.widget_type == "operation_durations_boxplot":
        boxplot = await boxplot_service.load_boxplot(db, virtual, event_filter, config)
        return boxplot.summary()
    if widget.widget_type == "duration_breakdown" or (
        widget.widget_type == "duration_bottleneck_heatmap" and config.get("duration_breakdown")
    ):
        return await compute_duration_breakdown(db, virtual, config, event_filter)

    handler = _HANDLERS.get(widget.widget_type)
    if handler is None:
        raise BusinessRuleError(
            f"Виджет типа {widget.widget_type!r} пока не поддерживается"
        )
    selection = await _load_selection(db, virtual, event_filter, [widget])
    return await run_in_threadpool(handler, selection, config)


async def compute_boxplot_points(
    db: AsyncSession, widget: DashboardWidget, overrides: dict[str, Any], *,
    use_dashboard_period: bool, low: float, high: float, page: int, outside: bool,
) -> dict[str, Any]:
    if widget.widget_type != "operation_durations_boxplot":
        raise BusinessRuleError("Карточка не содержит ящик с усами")
    virtual, event_filter, config = await _widget_context(db, widget, overrides, use_dashboard_period)
    boxplot = await boxplot_service.load_boxplot(db, virtual, event_filter, config)
    if outside:
        return await run_in_threadpool(boxplot.outside, page)
    return boxplot.points(low, high, page)
