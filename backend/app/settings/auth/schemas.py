from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.core.schemas import RequestModel


class LoginRequest(RequestModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class PasswordChange(RequestModel):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class UsernameChange(RequestModel):
    username: str = Field(min_length=2, max_length=64)
    current_password: str = Field(min_length=1, max_length=128)


class PublicUserOut(BaseModel):
    revision: str | None = None
    model_config = ConfigDict(extra="forbid")

    id: int
    username: str
    employee_code: str | None = None
    display_name: str = ""
    role: str
    role_name: str | None = None
    permissions: list[str] | None = None
    owner_scope: str = "SELF"
    phone: str | None = None
    pool_ids: list[int] = Field(default_factory=list)
    team_ids: list[int] = Field(default_factory=list)
    is_active: bool = True
    can_reset_password: bool | None = None
    can_change_status: bool | None = None
    must_change_password: bool = False
    hired_on: str | None = None
    deactivated_on: str | None = None
    handover_user_id: int | None = None
    handover_note: str | None = None
    created_at: str | None = None


class TeamChoice(BaseModel):
    id: int
    name: str


class SessionUserOut(PublicUserOut):
    team_choices: list[TeamChoice]


class OkOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ok: bool


class LoginOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_token: str
    token_type: str
    user: SessionUserOut


class PasswordChangeOut(OkOut):
    access_token: str


ReleasePlatform = Literal["pc", "h5"]


class ReleaseAcknowledgement(RequestModel):
    version: str = Field(pattern=r"^\d+\.\d+\.\d+$", max_length=32)
    platform: ReleasePlatform


class ReleaseStatus(BaseModel):
    acknowledged: bool
