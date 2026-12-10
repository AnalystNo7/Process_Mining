from datetime import date
from typing import Literal, Self

from pydantic import BaseModel, Field, model_validator


class StudyFilters(BaseModel):
    period: Literal["latest_week", "custom", "all"] = "latest_week"
    date_from: date | None = None
    date_to: date | None = None
    process: str | None = None
    department: str | None = None
    employee: str | None = None
    cell_from: date | None = None
    cell_to: date | None = None

    @model_validator(mode="after")
    def validate_dates(self) -> Self:
        if self.period == "custom" and (
            not self.date_from or not self.date_to or self.date_from > self.date_to
        ):
            raise ValueError("Укажите корректные даты начала и окончания периода")
        if (self.cell_from is None) != (self.cell_to is None) or (
            self.cell_from and self.cell_to and self.cell_from > self.cell_to
        ):
            raise ValueError("Укажите корректные даты выбранной ячейки")
        return self


class StudySummaryQuery(StudyFilters):
    weekly: bool = False
    weighted: bool = False


class StudyTasksQuery(StudyFilters):
    group_by: Literal["department", "employee"] | None = None
    group_name: str | None = None
    order: Literal["asc", "desc"] = "desc"
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=50, ge=1, le=100)
