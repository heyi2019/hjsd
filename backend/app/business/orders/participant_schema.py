from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_serializer, model_validator

from app.core.schemas import DatabaseId


class CustomerRoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    customer_id: int = Field(gt=0)
    role: str = Field(min_length=1, max_length=64)


class CounterpartyRoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    counterparty_id: int = Field(gt=0)
    role: str = Field(min_length=1, max_length=64)


class ContactSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    contact_name: str | None = None
    phone: str | None = None
    wechat: str | None = None
    qq: str | None = None


class ParticipantResolution(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["USE", "UPDATE", "NEW"]
    record_id: DatabaseId | None = None
    expected_contacts: ContactSnapshot | None = None

    @model_validator(mode="after")
    def validate_choice(self):
        if (self.action == "NEW") != (self.record_id is None):
            raise ValueError("使用或更新档案时必须指定档案，另建时不能指定档案")
        if (self.action == "UPDATE") != (self.expected_contacts is not None):
            raise ValueError("更新档案时必须提交已核对的联系方式")
        return self


class ParticipantDraft(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    resolution: ParticipantResolution | None = None

    @model_serializer(mode="wrap")
    def serialize_draft(self, handler):
        data = handler(self)
        # 未作选择的售出请求保持原序列化内容，升级前的幂等键仍可回放。
        if self.resolution is None:
            data.pop("resolution", None)
        return data


class CustomerDraftInput(ParticipantDraft):
    """建单时内联输入的客户；后端在同一事务内复用或建档。"""

    display_name: str = Field(min_length=1, max_length=128)
    role: str = Field(min_length=1, max_length=64)
    contact_name: str | None = Field(default=None, max_length=64)
    phone: str | None = Field(default=None, max_length=64)
    wechat: str | None = Field(default=None, max_length=128)
    qq: str | None = Field(default=None, max_length=64)
    source: str | None = Field(default=None, max_length=64)
    source_other: str | None = Field(default=None, max_length=128)
    note: str | None = None
    extra_values: dict[str, Any] | None = None


class CounterpartyIdentityInput(ParticipantDraft):
    display_name: str = Field(min_length=1, max_length=128)
    type: str = Field(min_length=1, max_length=64)


class CounterpartyDraftInput(CounterpartyIdentityInput):
    """建单时内联输入的供货方；后端在同一事务内复用或建档。"""

    role: str = Field(min_length=1, max_length=64)
    contact_name: str | None = Field(default=None, max_length=64)
    phone: str | None = Field(default=None, max_length=64)
    wechat: str | None = Field(default=None, max_length=128)
    qq: str | None = Field(default=None, max_length=64)
    note: str | None = None
    source: str | None = Field(default=None, max_length=64)
    extra_values: dict[str, Any] | None = None
