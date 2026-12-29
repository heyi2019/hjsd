"""附件关联对象解析及访问控制。"""
from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import (
    PERM_DEPOSIT_LOSS, PERM_DEPOSIT_POST, PERM_DEPOSIT_RELEASE, PERM_DEPOSIT_UPDATE,
    PERM_FINANCE_ORDER_EVENT_POST, PERM_FINANCE_READ,
    PERM_PAYROLL_PAY, PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_STUDIO_CREATE, PERM_STUDIO_UPDATE,
    PERM_ORDER_CREATE, PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE, PERM_REPORT_READ,
    PERM_ORDER_TYPE_MANAGE, PERM_TRANSFER_POST, CurrentUser,
    PERM_RECONCILIATION_READ, PERM_RECONCILIATION_CREATE, PERM_RECONCILIATION_CALIBRATE,
    STUDIO_CAPITAL, PERM_INSTALLMENT_PAY, PERM_INSTALLMENT_SETTLE, PERM_INSTALLMENT_CANCEL,
)
from app.domain.foundation import GameCatalogEntry
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.scope import owner_scope_filter
from app.shared.games.game_knowledge import CATALOG_IMAGE

ENTITY_TYPES = frozenset({"order", "order_event", "cashflow", "installment", "reconciliation", CATALOG_IMAGE})


@dataclass(frozen=True)
class AttachmentTarget:
    entity_type: str
    entity_id: str
    order: Order | None = None
    pool_id: int | None = None
    cashflow: Cashflow | None = None
    reconciliation: Reconciliation | None = None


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
        return AttachmentTarget(entity_type, identifier, order=order, pool_id=flow.pool_id, cashflow=flow)

    if entity_type == "installment":
        installment = session.scalar(
            select(Installment).where(Installment.inst_no == identifier)
        )
        if installment is None:
            raise NotFound("附件关联的分期合约不存在", details={"inst_no": identifier})
        return AttachmentTarget(entity_type, identifier, order=session.get(Order, installment.order_id))

    if entity_type == "reconciliation":
        if not identifier.isascii() or not identifier.isdecimal() or len(identifier) > 10:
            raise Validation("对账记录编号无效")
        recon = session.get(Reconciliation, int(identifier))
        if recon is None:
            raise NotFound("附件关联的对账记录不存在", details={"reconciliation_id": identifier})
        return AttachmentTarget(entity_type, identifier, pool_id=recon.pool_id, reconciliation=recon)

    raise Validation("附件关联对象类型无效", details={"field": "entity_type", "value": entity_type})


def _can_write_cashflow_attachment(user: CurrentUser, flow: Cashflow | None) -> bool:
    if flow is None or flow.deleted_at is not None:
        return False
    if flow.source_type == "TRANSFER":
        return user.has(PERM_TRANSFER_POST)
    if flow.source_type == "DEPOSIT":
        suffix = ".studio" if flow.ledger_type == "STUDIO" else ""
        if flow.category == "DEPOSIT_HOLD":
            return user.has_any((PERM_DEPOSIT_POST + suffix, PERM_DEPOSIT_UPDATE + suffix))
        if flow.direction == "IN":
            return user.has(PERM_DEPOSIT_RELEASE + suffix)
        return user.has(PERM_DEPOSIT_LOSS + suffix)
    if flow.entry_source == "PAYROLL":
        return all(user.has(code) for code in (PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_PAY))
    if flow.ledger_type == "STUDIO" and flow.source_type == "MANUAL":
        capital = STUDIO_CAPITAL.get(flow.category)
        if capital:
            return user.has(capital[1])
        return user.has_any((PERM_STUDIO_CREATE, PERM_STUDIO_UPDATE))
    return user.has(PERM_FINANCE_ORDER_EVENT_POST)


def assert_permission(user: CurrentUser, target: AttachmentTarget, *, write: bool) -> None:
    if user.is_admin:
        return
    if target.entity_type == CATALOG_IMAGE:
        allowed = user.has(PERM_ORDER_TYPE_MANAGE)
    elif target.entity_type == "cashflow":
        if write:
            allowed = _can_write_cashflow_attachment(user, target.cashflow)
        else:
            flow = target.cashflow
            allowed = flow is not None and user.has(PERM_FINANCE_READ) and (
                user.has("cashflow.read.studio" if flow.ledger_type == "STUDIO" else "cashflow.read")
                or (flow.order_id is not None and user.has("finance.detail.read"))
            )
    elif target.entity_type == "reconciliation":
        allowed = user.has_any((PERM_RECONCILIATION_CREATE, PERM_RECONCILIATION_CALIBRATE)) if write else user.has(PERM_RECONCILIATION_READ)
    elif write:
        allowed = user.has_any((PERM_ORDER_UPDATE, PERM_ORDER_EVENT_POST))
    else:
        allowed = user.has_any(("order.read", PERM_ORDER_CREATE, PERM_ORDER_EVENT_POST, PERM_REPORT_READ))
        if target.entity_type == "installment":
            allowed = allowed and user.has("installment.read")
    if not allowed:
        raise PermissionDenied("当前角色无权访问该附件", details={"entity_type": target.entity_type})


def can_review_own_proof(user: CurrentUser, target: AttachmentTarget) -> bool:
    """仅用于本人上传的凭证，调用方仍需校验归属、账户和上传人。"""
    if target.entity_type == "reconciliation":
        return user.has_any((PERM_RECONCILIATION_CREATE, PERM_RECONCILIATION_CALIBRATE))
    flow = target.cashflow
    if flow is None or flow.deleted_at is not None:
        return False
    if _can_write_cashflow_attachment(user, flow):
        return True
    if flow.order_id is None:
        return False
    if flow.source_type == "INSTALLMENT":
        if flow.category == "REFUND":
            return user.has(PERM_INSTALLMENT_CANCEL)
        return flow.category == "INSTALLMENT_PAYMENT" and user.has_any((
            PERM_INSTALLMENT_PAY, PERM_INSTALLMENT_SETTLE, PERM_ORDER_EVENT_POST,
        ))
    if flow.source_type == "ORDER":
        return user.has(PERM_ORDER_CREATE)
    return (flow.source_type == "ORDER_EVENT" or flow.entry_source == "ORDER_CASHFLOW") and user.has(PERM_ORDER_EVENT_POST)


def visible_proof_keys(session: Session, user: CurrentUser, kind: str, keys: set[str]) -> tuple[set[str], set[str]]:
    """批量应用附件读取权限、账户和订单归属范围，避免对每行分别查询。"""
    if not keys:
        return set(), set()
    targets: list[AttachmentTarget] = []
    if kind == "cashflow":
        query = select(Cashflow).where(Cashflow.flow_no.in_(keys))
        scope = owner_scope_filter(Order.owner_id, user, session) if not user.is_admin else None
        if scope is not None:
            query = query.where(Cashflow.order_id.is_(None) | Cashflow.order_id.in_(select(Order.id).where(scope)))
        targets = [AttachmentTarget(kind, flow.flow_no, pool_id=flow.pool_id, cashflow=flow)
                   for flow in session.scalars(query)]
    elif kind == "reconciliation":
        ids = [int(key) for key in keys if key.isascii() and key.isdecimal() and len(key) <= 10 and int(key) <= MAX_DATABASE_ID]
        targets = [AttachmentTarget(kind, str(row.id), pool_id=row.pool_id, reconciliation=row)
                   for row in session.scalars(select(Reconciliation).where(Reconciliation.id.in_(ids)))]
    visible, own_only = set(), set()
    for target in targets:
        try:
            assert_visible(session, user, target)
        except NotFound:
            continue
        try:
            assert_permission(user, target, write=False)
        except PermissionDenied:
            if can_review_own_proof(user, target):
                own_only.add(target.entity_id)
        else:
            visible.add(target.entity_id)
    return visible, own_only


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


