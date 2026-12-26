"""作图模型、设备及调用核对的请求与响应。"""
from typing import Literal

from pydantic import BaseModel, Field, SecretStr

from app.core.schemas import RequestModel


class ModelSelection(RequestModel):
    revision: str
    acquisition: str
    artwork: str
    description: str
    finder: str = ""


class ProviderOut(BaseModel):
    reference: str | None = None
    id: int
    mode: Literal["LOCAL", "CLOUD"]
    endpoint: str
    model: str
    image_model: str
    device_id: int | None
    has_api_key: bool
    enabled: bool = True


class ConfigurationOut(BaseModel):
    revision: int
    mode: Literal["LOCAL", "CLOUD"]
    providers: dict[str, str]
    models: list[ProviderOut]
    default_id: int | None
    deepseek_model: str | None
    LOCAL: ProviderOut | None
    CLOUD: ProviderOut | None


class Configuration(RequestModel):
    mode: Literal["LOCAL", "CLOUD"]
    expected_revision: int
    edit_id: int | None = None
    activate: bool = True
    endpoint: str
    model: str = Field(min_length=1, max_length=120, pattern=r"^[a-zA-Z0-9._:/-]+$")
    image_model: str = Field(default="", max_length=120, pattern=r"^[a-zA-Z0-9._:/-]*$")
    api_key: SecretStr | None = None
    device_id: int | None = None


class DeviceIn(RequestModel):
    name: str = Field(min_length=1, max_length=64)


class ModelStatus(RequestModel):
    enabled: bool


class Reconcile(RequestModel):
    expected_revision: int
    reason: str = Field(min_length=2, max_length=300)
