from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class OrderAccountSnapshot(BaseModel):
    """订单中的产品快照：游戏账号是单一交易实体，游戏类型是产品类型。"""

    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    game_account: str | None = Field(default=None, max_length=128)
    game_type: str | None = Field(default=None, max_length=64)
    game_password: Annotated[str, StringConstraints(strip_whitespace=False, max_length=256)] | None = None
    camp_account: str | None = Field(default=None, max_length=128)
    channel_region: str | None = Field(default=None, max_length=128)
    bound_phone: str | None = Field(default=None, max_length=64)
    bound_phone_owner: str | None = Field(default=None, max_length=128)
    has_secondary: bool | None = None
    secondary_images: list[str] | None = Field(default=None, max_length=3)
    wallet_realname: str | None = Field(default=None, max_length=16)
    wallet_realname_images: list[str] | None = Field(default=None, max_length=3)
    account_description: str | None = Field(default=None, max_length=2000)
    purchase_price: str | None = Field(default=None, max_length=32, description="账号号价（全款基础价格）")
    note: str | None = None
    # 账号／产品板块的自定义字段，随建单内联写入库存账号扩展资料。
    extra_values: dict[str, object] | None = None


class ImportedOrderAccountSnapshot(OrderAccountSnapshot):
    """历史导入允许账号缺失，其他已提供的资料仍须通过相同校验。"""

    game_account: str | None = Field(default=None, min_length=1, max_length=128)
