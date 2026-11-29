"""finance 返点服务（REB-01）。"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.shared.business_numbering import rebate_no as order_rebate_no
from app.core.errors import ErrorCode, NotFound, Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import (
    AuditAction,
    CashflowSourceType,
    Direction,
    OrderStatus,
    RebateType,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.settings.field_definitions.pools import assert_pool_usable, require_default_pool
from app.shared.order_access import get_order
from app.shared.operation_operators import validate_optional_operator_ids
from app.business.orders.events import post_event
from app.shared.form_field_rules import validate_form_extra
from app.shared.rebate_links import REBATE_CORRECTION_REASON
from app.finance.rebate_access import LockedRebate, lock_rebate_links
from ._common import _positive

# --------------------------------------------------------------------- 返点
def create_rebate(
    session: Session,
    *,
    source_order_id: int,
    amount: Any,
    collected_on: date,
    actor: str,
    rebate_type: str | None = None,
    channel: str | None = None,
    note: str | None = None,
    operator_user_ids: list[int] | None = None,
    form_extra: dict[str, Any] | None = None,
    pool_id: int | None = None,
    user: CurrentUser | None = None,
) -> RebateRecord:
    """返点记录：来源订单必填且必须已成单（REB-01-02）。

    返点金额由登记人明确提供。
    """
    try:
        order = get_order(session, source_order_id, user)
    except NotFound as exc:
        if user is not None:
            raise
        raise Validation(
            f"来源订单 {source_order_id} 不存在",
            code=ErrorCode.RESOURCE_NOT_FOUND,
            details={"source_order_id": source_order_id},
        ) from exc
    if order.status not in (
        OrderStatus.ACTIVE.value,
        OrderStatus.INSTALLMENT.value,
        OrderStatus.COMPLETED.value,
    ):
        raise Validation(
            f"来源订单 {order.order_no} 状态 {order.status}，不可作为返点来源",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"order_no": order.order_no, "status": order.status},
        )
    if rebate_type not in RebateType.values():
        raise Validation(
            f"返点类型必须为 {RebateType.values()}",
            details={"field": "rebate_type", "value": rebate_type},
        )
    if rebate_type == RebateType.BUY.value and order.order_type not in ("HS", "TH"):
        raise Validation(
            "买号返点只能关联回收、提号订单",
            details={"rebate_type": rebate_type, "order_type": order.order_type},
        )
    # 返点资格由业务订单是否已创建决定；BUY/SELL 仅作为后续业务事实，
    # 不能阻止在订单创建后、售出前登记实际收到的返点。

    rebate_no = order_rebate_no(session, order_no=order.order_no, order_id=order.id)
    if pool_id is not None and user is not None and not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    pool = require_default_pool(session) if pool_id is None else assert_pool_usable(session, pool_id)
    amount = _positive(amount, field="amount")
    operator_ids = validate_optional_operator_ids(session, operator_user_ids)
    field_context = {
        "source_order_id": source_order_id, "rebate_type": rebate_type, "amount": amount,
        "collected_on": collected_on, "channel": channel, "note": note, "operator_user_ids": operator_ids,
    }
    checked_extra = validate_form_extra(session, order_type_code="INVREBATE", values=form_extra, context=field_context)
    record = RebateRecord(
        rebate_no=rebate_no,
        source_order_id=order.id,
        rebate_type=rebate_type,
        channel=channel,
        amount=amount,
        collected_on=collected_on,
        note=note,
        operator_user_ids=operator_ids,
        form_extra=checked_extra or None,
        created_by=actor,
        updated_by=actor,
    )
    session.add(record)
    session.flush()
    # 返点是业务动作，同时形成一笔收入资金明细；两者共享订单与发生日，
    # 资金明细通过统一来源引用回指动作，避免返点只停留在附属表里。
    event, _ = post_event(
        session,
        order.id,
        event_type="REBATE",
        amount=amount,
        occurred_on=collected_on,
        actor=actor,
        rebate_type=rebate_type,
        note=note,
        operator_user_ids=operator_ids,
        form_extra_scope="INVREBATE",
        form_extra=checked_extra,
        form_extra_context=field_context,
        source_type=CashflowSourceType.REBATE.value,
        source_id=record.rebate_no,
        user=user,
    )
    from app.finance.cashflow.writes.create import create_cashflow

    flow = create_cashflow(
        session,
        pool_id=pool.id,
        occurred_on=collected_on,
        direction=Direction.IN.value,
        category="REBATE",
        amount=amount,
        actor=actor,
        order_id=order.id,
        source_type=CashflowSourceType.ORDER_EVENT.value,
        source_id=event.event_no,
        operator_user_ids=operator_ids,
        note=note or f"{rebate_type} 返点",
        form_extra=checked_extra,
        form_extra_scope="INVREBATE",
        form_extra_context=field_context,
        user=user,
    )
    record_audit(
        session,
        action=AuditAction.REBATE_CREATE,
        entity_type="rebate_record",
        entity_id=record.rebate_no,
        actor=actor,
        after={
            "source_order": order.order_no,
            "amount": str(amount),
            "event_no": event.event_no,
            "flow_no": flow.flow_no,
        },
    )
    return record


def update_rebate(
    session: Session,
    rebate_id: int,
    *,
    actor: str,
    amount: Any = None,
    collected_on: date | None = None,
    collected_at: datetime | None = None,
    note: str | None = None,
    operator_user_ids: list[int] | None = None,
    form_extra: dict[str, Any] | None = None,
    user: CurrentUser | None = None,
) -> RebateRecord:
    locked = lock_rebate_links(session, rebate_id, user=user)
    return update_locked_rebate(session, locked, actor=actor, amount=amount, collected_on=collected_on,
                                collected_at=collected_at, note=note, operator_user_ids=operator_user_ids, form_extra=form_extra)


def update_locked_rebate(
    session: Session, locked: LockedRebate, *, actor: str, amount: Any = None,
    collected_on: date | None = None, collected_at: datetime | None = None,
    note: str | None = None, operator_user_ids: list[int] | None = None,
    form_extra: dict[str, Any] | None = None,
) -> RebateRecord:
    """更新已锁定并核验的返点、事件和流水。"""
    record, action_event, flow = locked
    if collected_at is not None:
        if collected_at.tzinfo is not None:
            raise Validation("返点时间不能包含时区")
        if collected_on is not None and collected_on != collected_at.date():
            raise Validation("返点日期与返点时间不一致")
        collected_on = collected_at.date()
    new_amount = _positive(amount, field="amount") if amount is not None else record.amount
    previous_at = (action_event.posted_at or action_event.created_at).replace(
        year=record.collected_on.year, month=record.collected_on.month, day=record.collected_on.day)
    before = {"amount": str(record.amount), "collected_on": str(record.collected_on), "note": record.note,
              "collected_at": previous_at.isoformat(),
              "operator_user_ids": record.operator_user_ids, "form_extra": record.form_extra,
              "event_source_type": action_event.source_type, "event_source_id": action_event.source_id,
              "flow_source_id": flow.source_id}
    if amount is not None:
        record.amount = new_amount
    if collected_on is not None:
        record.collected_on = collected_on
    if note is not None:
        record.note = note
    if operator_user_ids is not None:
        record.operator_user_ids = validate_optional_operator_ids(session, operator_user_ids)
    old_extra = dict(record.form_extra or {})
    if form_extra is not None:
        record.form_extra = validate_form_extra(session, order_type_code="INVREBATE", values=form_extra) or None
    repaired_link = action_event.source_type != "REBATE" or not action_event.source_id or not flow.source_id
    action_event.source_type = CashflowSourceType.REBATE.value
    action_event.source_id = record.rebate_no
    flow.source_id = action_event.event_no
    action_event.amount = record.amount
    action_event.occurred_on = record.collected_on
    if collected_at is not None:
        action_event.posted_at = collected_at.replace(microsecond=0)
        flow.created_at = collected_at.replace(microsecond=0)
    action_event.note = record.note
    action_event.updated_by = actor
    flow.amount = record.amount
    flow.occurred_on = record.collected_on
    flow.note = record.note or f"{record.rebate_type} 返点"
    flow.updated_by = actor
    if operator_user_ids is not None:
        action_event.operator_user_ids = record.operator_user_ids
        flow.operator_user_ids = record.operator_user_ids
    if form_extra is not None:
        event_extra = dict(action_event.form_extra or {})
        for key in old_extra:
            event_extra.pop(key, None)
        event_extra.update(record.form_extra or {})
        event_extra["rebate_type"] = record.rebate_type
        action_event.form_extra = event_extra
        flow.form_extra = record.form_extra
    record.updated_by = actor
    session.flush()
    current_at = (action_event.posted_at or action_event.created_at).replace(
        year=record.collected_on.year, month=record.collected_on.month, day=record.collected_on.day)
    record_audit(session, action=AuditAction.REBATE_UPDATE, entity_type="rebate_record", entity_id=record.rebate_no, actor=actor, before=before, after={"amount": str(record.amount), "collected_on": str(record.collected_on), "collected_at": current_at.isoformat(), "note": record.note, "operator_user_ids": record.operator_user_ids, "form_extra": record.form_extra, "event_no": action_event.event_no, "flow_no": flow.flow_no, "repaired_link": repaired_link})
    return record


def delete_rebate(session: Session, rebate_id: int, *, actor: str, user: CurrentUser | None = None,
                  reversed_on: date | None = None, operator_user_ids: list[int] | None = None) -> Cashflow:
    """撤销误登记，保留原凭证并冲销唯一关联的收入流水。"""
    locked = lock_rebate_links(session, rebate_id, user=user)
    return delete_locked_rebate(session, locked, actor=actor, user=user, reversed_on=reversed_on, operator_user_ids=operator_user_ids)


def delete_locked_rebate(session: Session, locked: LockedRebate, *, actor: str, user: CurrentUser | None = None,
                         reversed_on: date | None = None, operator_user_ids: list[int] | None = None) -> Cashflow:
    """撤销已锁定并核验的返点流水。"""
    from app.finance.cashflow.writes.reverse import reverse_cashflow

    record, event, flow = locked
    # 经创建审计验证的历史缺失关联，在同一事务内修复后再撤销。
    event.source_type = CashflowSourceType.REBATE.value
    event.source_id = record.rebate_no
    flow.source_id = event.event_no
    session.flush()
    reversal = reverse_cashflow(session, flow.id, reversed_on=reversed_on or now_second().date(), actor=actor,
                                reason=REBATE_CORRECTION_REASON, form_extra_scope=None, user=user,
                                allow_rebate_correction=True, operator_user_ids=operator_user_ids)
    record_audit(session, action=AuditAction.REBATE_DELETE, entity_type="rebate_record", entity_id=record.rebate_no,
                 actor=actor, before={"amount": str(record.amount), "event_no": event.event_no, "flow_no": flow.flow_no},
                 after={"reversal_flow_no": reversal.flow_no}, reason=REBATE_CORRECTION_REASON)
    return reversal


from app.business.collaboration import register_rebate_operations  # noqa: E402

register_rebate_operations(create_rebate, update_rebate, delete_rebate)

__all__ = [
    "create_rebate",
    "update_rebate",
    "delete_rebate",
]

