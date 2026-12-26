from pydantic import BaseModel, Field, computed_field

from app.core.schemas import RequestModel
from app.core.write_revision import write_revision


class RoleInput(RequestModel):
    expected_revision: str | None = None
    name: str = Field(min_length=1, max_length=128)
    permissions: list[str] = Field(default_factory=list)


class RoleOut(BaseModel):
    @computed_field
    @property
    def revision(self) -> str:
        return write_revision(self.code, self.name, sorted(self.permissions), self.is_active)

    code: str
    name: str
    permissions: list[str]
    system: bool
    is_active: bool = True
    user_count: int = 0


class RoleStatus(RequestModel):
    expected_revision: str | None = None
    is_active: bool
