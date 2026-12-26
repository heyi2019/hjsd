from datetime import date
from pydantic import ConfigDict, Field, computed_field

from app.core.schemas import RequestModel


class LeadFollowupInput(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    note: str = Field(min_length=1, max_length=2000, pattern=r"^[^\x00]+$")
    next_followup_date: date | None = None
    expected_revision: str


    @computed_field
    @property
    def changes_date(self) -> bool:
        return "next_followup_date" in self.model_fields_set


class LeadScheduleInput(RequestModel):
    next_followup_date: date
    expected_revision: str
