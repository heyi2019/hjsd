from app.core.write_revision import write_revision
from pydantic import computed_field, BaseModel, ConfigDict, Field

from app.core.schemas import RequestModel


class EmployeeOption(BaseModel):
    id: int
    username: str
    display_name: str
    employee_code: str | None
    is_active: bool


class PasswordResetRequest(RequestModel):
    model_config = ConfigDict(extra="forbid")

    password: str = Field(min_length=8, max_length=128)


class UserCreate(RequestModel):
    username: str = Field(min_length=2, max_length=64)
    display_name: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=8, max_length=128)
    role: str = "VIEWER"
    owner_scope: str = "SELF"
    pool_ids: list[int] = Field(default_factory=list)
    team_ids: list[int] = Field(default_factory=list)
    phone: str | None = None
    note: str | None = None


class UserUpdate(RequestModel):
    expected_revision: str | None = None
    display_name: str | None = None
    role: str | None = None
    owner_scope: str | None = None
    pool_ids: list[int] | None = None
    team_ids: list[int] | None = None
    phone: str | None = None
    note: str | None = None
    is_active: bool | None = None
    handover_user_id: int | None = None
    handover_note: str | None = None


class TeamCreate(RequestModel):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = None


class TeamUpdate(RequestModel):
    expected_revision: str | None = None
    name: str | None = None
    description: str | None = None
    is_active: bool | None = None


class TeamOut(BaseModel):
    @computed_field
    @property
    def revision(self) -> str:
        return write_revision(self.id, self.code, self.name, self.description, self.is_active)

    model_config = ConfigDict(extra="forbid")

    id: int
    code: str
    name: str
    description: str | None = None
    is_active: bool
