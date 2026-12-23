"""登记返点并建立订单事件与收入流水。"""
from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.business.orders.event_processing.events import post_event
from app.core.errors import ErrorCode, NotFound, Validation
from app.core.input_validation import positive_amount
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, CashflowSourceType, Direction, OrderStatus, RebateType
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.finance.cashflow.writes.create import create_cashflow
from app.settings.field_definitions.pools import assert_pool_usable, require_pool_id
from app.shared.audit import record_audit
from app.shared.business_numbering import rebate_no as order_rebate_no
from app.shared.forms.form_field_rules import validate_form_extra
from app.shared.operation_operators import validate_optional_operator_ids
from app.shared.orders.order_access import get_order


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
    proof_images: list[str] | None = None,
) -> RebateRecord:
    """返点记录：来源订单必填且必须已成单（REB-01-02）。

    返点金额由登记人明确提供。
    """
    try:
        order = get_order(session, source_order_id, user, for_update=True)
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
    pool = assert_pool_usable(session, require_pool_id(pool_id))
    amount = positive_amount(amount, field="amount")
    operator_ids = validate_optional_operator_ids(session, operator_user_ids)
    field_context = {
        "source_order_id": source_order_id, "rebate_type": rebate_type, "amount": amount, "pool_id": pool.id,
        "collected_on": collected_on, "channel": channel, "note": note, "operator_user_ids": operator_ids,
    }
    validate_payment_proof(session, "INVREBATE", proof_images)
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
        note=note,
        form_extra=checked_extra,
        form_extra_scope="INVREBATE",
        form_extra_context=field_context,
        user=user,
        proof_images=proof_images, proof_scope="INVREBATE",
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
            "pool_id": pool.id,
        },
    )
    return record
