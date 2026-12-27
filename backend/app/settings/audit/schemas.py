"""审计查询响应模型。"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict


class AuditLogOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: int
    action: str
    entity_type: str
    entity_id: str
    installment_display_period: int | None = None
    actor: str
    actor_display_name: str | None = None
    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None
    reason: str | None = None
    request_id: str | None = None
    occurred_at: datetime | None = None


class AuditLogListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[AuditLogOut]
    total: int


class AuditActionListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[str]


class AuditEntityTypeListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[str]


class AuditEntityIdListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[str]


class AuditActorOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str
    display_name: str


class AuditActorListOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[AuditActorOut]


class AuditEntityStatOut(BaseModel):
    """单个 entity_type 的聚合结果。

    `AuditLogListOut.total` 是筛选后的总数；此模型提供多个对象类型各自的累计数。
    """

    model_config = ConfigDict(extra="forbid")

    entity_type: str
    count: int
    last_at: datetime | None = None
    last_actor: str | None = None


class AuditEntityStatsOut(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[AuditEntityStatOut]


__all__ = [
    "AuditActorListOut",
    "AuditActorOut",
    "AuditActionListOut",
    "AuditEntityStatOut",
    "AuditEntityIdListOut",
    "AuditEntityStatsOut",
    "AuditEntityTypeListOut",
    "AuditLogListOut",
    "AuditLogOut",
]
