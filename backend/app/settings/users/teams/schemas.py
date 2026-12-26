from datetime import date
from typing import Literal

from app.core.write_revision import write_revision
from pydantic import ConfigDict, Field, field_validator

from app.settings.auth.team_grants import MODULE_CODES

from app.core.schemas import RequestModel


class TeamProfile(RequestModel):
    enabled_modules: list[str] | None = None

    @field_validator("enabled_modules")
    @classmethod
    def validate_modules(cls, keys: list[str] | None) -> list[str] | None:
        if keys is None:
            return None
        if set(keys) - MODULE_CODES.keys():
            raise ValueError("团队功能不存在")
        return sorted(set(keys))

    team_type: Literal["SELF", "DEMO", "TRIAL", "PAID"] = "SELF"
    contact_name: str | None = Field(default=None, max_length=64)
    contact_phone: str | None = Field(default=None, max_length=32, pattern=r"^[0-9+() -]+$")
    member_limit: int | None = Field(default=None, ge=1, le=1000000, strict=True)
    expires_on: date | None = None


class TeamCreate(TeamProfile):
    name: str = Field(min_length=1, max_length=128)
    description: str | None = None


class TeamUpdate(TeamProfile):
    expected_revision: str | None = None
    name: str | None = None
    description: str | None = None
    is_active: bool | None = None


class TeamOut(TeamProfile):
    member_count: int = 0

    revision: str = ""

    def profile_revision(self) -> str:
        return write_revision(self.id, self.code, self.name, self.description, self.is_active,
                              self.team_type, self.contact_name, self.contact_phone, self.member_limit, self.expires_on,
                              self.enabled_modules)

    model_config = ConfigDict(extra="forbid")

    id: int
    code: str
    name: str
    description: str | None = None
    is_active: bool
