"""Варианты процесса и анализ путей (см. 02_DOMAIN_LOGIC.md)."""

import hashlib
import json
from collections.abc import Sequence
from typing import Any

import numpy as np
import pandas as pd

from app.domain.mining.duration import compute_case_duration


def compute_path_hash(activities: Sequence[str]) -> str:
    """Стабильный 16-символьный (hex) идентификатор пути из последовательности
    активностей. Используется в `case_paths.path_hash` и в ответах API
    `/top-paths`, `/process-map` — пользователь может скопировать его в UI и
    однозначно ссылаться на конкретный вариант (T46).

    Параметры:
        activities: упорядоченный список названий операций варианта.
    Возвращает:
        Первые 16 hex-символов sha1 от JSON-представления списка (ensure_ascii=False).
        Регистр и пробелы операций сохраняются (имена операций — часть ключа).
    """
    serialized = json.dumps(list(activities), ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha1(serialized.encode("utf-8")).hexdigest()[:16]


def get_case_traces(df: pd.DataFrame, activity_col: str = "activity") -> pd.Series:
    """Для каждого кейса — кортеж операций в хронологическом порядке.
    Возвращает Series: index=case_id, value=tuple[str, ...]."""
    ordered = df[["case_id", "timestamp_start", "timestamp_end", activity_col]].dropna(
        subset=["case_id"],
    ).sort_values(["case_id", "timestamp_start", "timestamp_end"])
    if ordered.empty:
        return pd.Series(dtype=object, index=pd.Index([], name="case_id"), name=activity_col)
    cases = ordered["case_id"].to_numpy()
    operations = ordered[activity_col].to_numpy()
    starts = np.r_[0, np.flatnonzero(cases[1:] != cases[:-1]) + 1]
    ends = np.r_[starts[1:], len(cases)]
    return pd.Series(
        [tuple(operations[start:end]) for start, end in zip(starts, ends, strict=True)],
        index=pd.Index(cases[starts], name="case_id"), name=activity_col, dtype=object,
    )


def get_top_n_variants(
    df: pd.DataFrame, n: int = 5, activity_col: str = "activity"
) -> pd.DataFrame:
    """Топ-N уникальных трасс: trace | path_hash | n_cases | avg_duration_seconds |
    example_case_ids | case_ids. Сортировка по n_cases убыв."""
    return _rank_variants(df, get_case_traces(df, activity_col), n)


def _rank_variants(df: pd.DataFrame, traces: pd.Series, n: int) -> pd.DataFrame:
    columns = [
        "trace",
        "path_hash",
        "n_cases",
        "avg_duration_seconds",
        "example_case_ids",
        "case_ids",
    ]
    if traces.empty:
        return pd.DataFrame(columns=columns)

    case_dur = compute_case_duration(df).set_index("case_id")
    variants: list[dict[str, Any]] = []
    for trace, case_ids in traces.groupby(traces).groups.items():
        cases_list = [str(c) for c in case_ids]
        avg_dur = case_dur.loc[list(case_ids), "duration_seconds"].mean()
        variants.append(
            {
                "trace": trace,
                "path_hash": compute_path_hash(trace),
                "n_cases": len(cases_list),
                "avg_duration_seconds": float(avg_dur),
                "example_case_ids": cases_list[:5],
                "case_ids": cases_list,
            }
        )
    variants_df = pd.DataFrame(variants).sort_values("n_cases", ascending=False)
    return variants_df.head(n).reset_index(drop=True)


def get_variants_coverage(
    df: pd.DataFrame, n: int = 5, activity_col: str = "activity"
) -> dict[str, Any]:
    """Сколько кейсов покрывают топ-N путей."""
    return summarize_variants(df, n, activity_col)[1]


def summarize_variants(
    df: pd.DataFrame, n: int, activity_col: str = "activity",
) -> tuple[pd.DataFrame, dict[str, Any]]:
    traces = get_case_traces(df, activity_col)
    total_cases = int(len(traces))
    total_variants = int(traces.nunique())
    top_n = _rank_variants(df, traces, n)
    covered = int(top_n["n_cases"].sum()) if len(top_n) else 0
    return top_n, {
        "total_cases": total_cases,
        "total_variants": total_variants,
        "top_n": n,
        "covered_cases": covered,
        "coverage_pct": round(covered / total_cases * 100, 2) if total_cases else 0.0,
    }


def compute_variability_pct(df: pd.DataFrame, activity_col: str = "activity") -> float:
    """Вариативность путей = уникальные трассы / число кейсов * 100.
    Чем ниже, тем стандартизованнее процесс."""
    traces = get_case_traces(df, activity_col)
    if len(traces) == 0:
        return 0.0
    return round(float(traces.nunique()) / len(traces) * 100, 2)


def compute_mean_occurrence_pct(df: pd.DataFrame, activity_col: str = "activity") -> float:
    """Средний процент кейсов, в которых встречается операция."""
    total_cases = df["case_id"].nunique()
    if total_cases == 0:
        return 0.0
    op_freq = df.groupby(activity_col)["case_id"].nunique() / total_cases * 100
    return round(float(op_freq.mean()), 2) if len(op_freq) > 0 else 0.0
