from pydantic import BaseModel, ConfigDict, Field

from app.core.schemas import DatabaseId, RequestModel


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


class TeamHandover(RequestModel):
    # 旧库未启用工作室时订单没有 team_id，仍需显式确认。
    team_id: int | None = Field(gt=0, strict=True)
    # 锁定订单后统一拒绝缺失、失效的版本，并返回新的分组供重新确认。
    expected_revision: str | None = None
    handover_user_id: DatabaseId | None = None
    handover_note: str | None = None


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
    handover_user_id: DatabaseId | None = None
    handover_note: str | None = None
    handovers: list[TeamHandover] | None = None


class UserAccessPreviewOut(BaseModel):
    team_id: int | None
    same_team: bool
    revision: str
    role_permissions: list[str]
    permissions: list[str]
