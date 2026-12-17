"""附件关联对象解析及访问控制。"""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import (
    PERM_DEPOSIT_POST, PERM_FINANCE_ORDER_EVENT_POST, PERM_FINANCE_READ,
    PERM_ORDER_CREATE, PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE, PERM_REPORT_READ,
    PERM_ORDER_TYPE_MANAGE, PERM_TRANSFER_POST, CurrentUser,
)
from app.domain.foundation import GameCatalogEntry
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.scope import owner_scope_filter
from app.shared.games.game_knowledge import CATALOG_IMAGE

ENTITY_TYPES = frozenset({"order", "order_event", "cashflow", "installment", CATALOG_IMAGE})


@dataclass(frozen=True)
class AttachmentTarget:
    entity_type: str
    entity_id: str
    order: Order | None = None
    pool_id: int | None = None


def validate_entity_type(entity_type: str) -> str:
    value = entity_type.strip().lower()
    if value not in ENTITY_TYPES:
        raise Validation(
            "附件关联对象类型无效",
            details={"field": "entity_type", "value": entity_type, "allowed": sorted(ENTITY_TYPES)},
        )
    return value


def load_target(session: Session, entity_type: str, entity_id: str) -> AttachmentTarget:
    entity_type = validate_entity_type(entity_type)
    identifier = entity_id.strip()
    if not identifier:
        raise Validation("附件关联对象编号不能为空", details={"field": "entity_id"})

    if entity_type == CATALOG_IMAGE:
        if (not identifier.isascii() or not identifier.isdecimal() or len(identifier) > 10
                or not 0 < int(identifier) <= 2147483647):
            raise Validation("游戏资料编号无效")
        entry = session.get(GameCatalogEntry, int(identifier))
        if entry is None:
            raise NotFound("参考图关联的游戏资料不存在")
        return AttachmentTarget(entity_type, str(entry.id))

    if entity_type == "order":
        order = session.scalar(select(Order).where(Order.order_no == identifier))
        if order is None:
            raise NotFound("附件关联的订单不存在", details={"order_no": identifier})
        return AttachmentTarget(entity_type, identifier, order=order)

    if entity_type == "order_event":
        event = session.scalar(select(OrderEvent).where(OrderEvent.event_no == identifier))
        if event is None:
            raise NotFound("附件关联的订单事件不存在", details={"event_no": identifier})
        order = session.get(Order, event.order_id)
        return AttachmentTarget(entity_type, identifier, order=order, pool_id=event.pool_id)

    if entity_type == "cashflow":
        flow = session.scalar(select(Cashflow).where(Cashflow.flow_no == identifier))
        if flow is None:
            raise NotFound("附件关联的资金流水不存在", details={"flow_no": identifier})
        order = session.get(Order, flow.order_id) if flow.order_id is not None else None
        return AttachmentTarget(entity_type, identifier, order=order, pool_id=flow.pool_id)

    if entity_type == "installment":
        installment = session.scalar(
            select(Installment).where(Installment.inst_no == identifier)
        )
        if installment is None:
            raise NotFound("附件关联的分期合约不存在", details={"inst_no": identifier})
        return AttachmentTarget(entity_type, identifier, order=session.get(Order, installment.order_id))

    raise Validation("附件关联对象类型无效", details={"field": "entity_type", "value": entity_type})


def assert_permission(user: CurrentUser, target: AttachmentTarget, *, write: bool) -> None:
    if user.is_admin:
        return
    if target.entity_type == CATALOG_IMAGE:
        allowed = user.has(PERM_ORDER_TYPE_MANAGE)
    elif target.entity_type == "cashflow":
        # 资金流水附件「写」不得只凭读权限放行：须持任一资金写权限，
        # 否则 finance.read 的只读角色也能给流水挂/改附件（越权）。
        if write:
            allowed = user.has_any((
                PERM_DEPOSIT_POST, PERM_TRANSFER_POST, PERM_FINANCE_ORDER_EVENT_POST,
            ))
        else:
            allowed = user.has(PERM_FINANCE_READ)
    elif write:
        allowed = user.has_any((PERM_ORDER_UPDATE, PERM_ORDER_EVENT_POST))
    else:
        allowed = user.has_any((PERM_ORDER_CREATE, PERM_ORDER_EVENT_POST, PERM_FINANCE_READ, PERM_REPORT_READ))
    if not allowed:
        raise PermissionDenied("当前角色无权访问该附件", details={"entity_type": target.entity_type})


def assert_visible(session: Session, user: CurrentUser, target: AttachmentTarget) -> None:
    if user.is_admin:
        return
    if target.order is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None and session.scalar(
            select(Order.id).where(Order.id == target.order.id, scope)
        ) is None:
            raise NotFound("附件不存在")
    if target.pool_id is not None and (not user.can_see_pool(target.pool_id) or (
        target.entity_type == "order_event" and not user.has(PERM_FINANCE_READ)
    )):
        raise NotFound("附件不存在")
    if target.entity_type == "cashflow" and target.pool_id is None:
        raise NotFound("附件不存在")


