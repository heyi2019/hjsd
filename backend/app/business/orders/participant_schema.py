from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class CustomerRoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    customer_id: int = Field(gt=0)
    role: str = Field(min_length=1, max_length=64)


class CounterpartyRoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    counterparty_id: int = Field(gt=0)
    role: str = Field(min_length=1, max_length=64)


class CustomerDraftInput(BaseModel):
    """建单时内联输入的客户；后端在同一事务内复用或建档。"""

    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    display_name: str = Field(min_length=1, max_length=128)
    role: str = Field(min_length=1, max_length=64)
    contact_name: str | None = Field(default=None, max_length=64)
    phone: str | None = Field(default=None, max_length=64)
    wechat: str | None = Field(default=None, max_length=128)
    qq: str | None = Field(default=None, max_length=64)
    source: str | None = Field(default=None, max_length=128)
    note: str | None = None


class CounterpartyDraftInput(BaseModel):
    """建单时内联输入的供货方；后端在同一事务内复用或建档。"""

    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    display_name: str = Field(min_length=1, max_length=128)
    type: str = Field(min_length=1, max_length=32)
    role: str = Field(min_length=1, max_length=64)
    contact_name: str | None = Field(default=None, max_length=64)
    phone: str | None = Field(default=None, max_length=64)
    wechat: str | None = Field(default=None, max_length=128)
    qq: str | None = Field(default=None, max_length=64)
    note: str | None = None
