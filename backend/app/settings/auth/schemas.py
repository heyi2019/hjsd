from pydantic import BaseModel, ConfigDict, Field

from app.core.schemas import RequestModel
from app.settings.users.schemas import OkOut, PublicUserOut


class LoginRequest(RequestModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class PasswordChange(RequestModel):
    old_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class UsernameChange(RequestModel):
    username: str = Field(min_length=2, max_length=64)
    current_password: str = Field(min_length=1, max_length=128)


class LoginOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    access_token: str
    token_type: str
    user: PublicUserOut


class PasswordChangeOut(OkOut):
    access_token: str


