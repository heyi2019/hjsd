"""在同一合约锁内更正分期动作、关联流水和交付记录的操作人。"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments.queries.contract_access import get_installment
from app.business.installments.dispositions.delivery import delivery_event_for_update
from app.business.installments.schemas.operations import OperationOperatorsUpdateIn
from app.business.shared.installments.operation_keys import is_history_key, operation_action, payment_key
from app.business.shared.installments.payments import reversed_cashflow_condition
from app.business.shared.order_detail.funding_access import can_change_funding
from app.core.actor import actor_name as _actor
from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, CashflowSourceType
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.shared.audit import record_audit
from app.shared.operation_operators import (
    get_operation_operators,
    update_operation_operators,
)

from .queries.operation_access import can_view_current_settlement
from .queries.operation_details import load_operation_audits
from .queries.operation_history import settlement_superseded_in_history


def _operation_flow(db: Session, item: Installment, key: str, user: CurrentUser) -> Cashflow | None:
    if key != "CANCEL" and operation_action(key) != "PAY":
        return None
    refund = key == "CANCEL"
    query = select(Cashflow).where(
        Cashflow.source_type == CashflowSourceType.INSTALLMENT.value,
        Cashflow.source_id == item.inst_no, Cashflow.order_id == item.order_id,
        Cashflow.deleted_at.is_(None),
    )
    if refund:
        query = query.where(Cashflow.category == "REFUND")
    else:
        flow_no = payment_key(key).flow_no
        if not flow_no:
            raise Validation("历史收款汇总无法定位单笔流水，不能修改操作人")
        query = query.where(Cashflow.flow_no == flow_no, Cashflow.category == "INSTALLMENT_PAYMENT")
    flows = db.scalars(query.where(~reversed_cashflow_condition()).with_for_update().execution_options(populate_existing=True)).all()
    if any(not user.can_see_pool(flow.pool_id) for flow in flows):
        raise NotFound("关联资金流水不存在")
    if refund and not flows:
        if not user.can_change_action("REFUND", source="INSTALLMENT"):
            raise PermissionDenied("无权修改分期终止操作人")
        snapshot = db.scalar(select(AuditLog.after_json).where(
            AuditLog.entity_type == "installment", AuditLog.entity_id == item.inst_no,
            AuditLog.action == AuditAction.INSTALLMENT_CANCEL.value,
        ).order_by(AuditLog.id.desc()).limit(1))
        if snapshot and Decimal(str(snapshot.get("refund_amount", -1))) == 0:
            return None
    if len(flows) != 1 or flows[0].direction != ("OUT" if refund else "IN"):
        raise Conflict("无法确定唯一有效的收退款流水，不能修改操作人")
    if not can_change_funding(user, "INSTALLMENT", flows[0].pool_id, flows[0].category):
        raise PermissionDenied("无权修改分期收退款操作人")
    return flows[0]


def change_operation_operators(
    db: Session, installment_id: int, operation_key: str, payload: OperationOperatorsUpdateIn, user: CurrentUser,
) -> tuple[Installment, dict[str, list[AuditLog]] | None]:
    # 与同一合约的收款及其他操作人修改串行，避免并发覆盖及错误审计前值。
    item = get_installment(db, installment_id, user, for_update=True)
    audits = load_operation_audits(db, [item.inst_no], user) if operation_key in {"SETTLE", "CONFIRM_RECOVERY"} else None
    logs = audits[item.inst_no] if audits is not None else []
    if is_history_key(operation_key) or settlement_superseded_in_history(logs, operation_key):
        raise Validation("历史动作仅可查看，不能修改操作人")
    existing = get_operation_operators(
        db,
        entity_type="installment",
        entity_id=item.inst_no,
        operation_key=operation_key,
    )
    if existing is None or (operation_key == "SETTLE" and not can_view_current_settlement(db, item, user, logs)):
        raise NotFound("业务动作操作人记录不存在")
    if payload.expected_operator_user_ids is not None and list(existing.operator_user_ids) != payload.expected_operator_user_ids:
        raise Conflict("动作操作人已变化，请刷新后核对", code=ErrorCode.VERSION_CONFLICT)
    flow = _operation_flow(db, item, operation_key, user)
    delivery = delivery_event_for_update(db, item) if operation_key == "DELIVER" else None
    snapshot = {"order_id": item.order_id, "inst_no": item.inst_no, "operation_key": operation_key,
                "occurred_at": existing.occurred_at.isoformat()}
    if delivery is not None:
        snapshot.update(event_no=delivery.event_no, event_operator_user_ids=delivery.operator_user_ids)
    if flow is not None:
        snapshot.update(flow_no=flow.flow_no, pool_id=flow.pool_id, amount=str(flow.amount),
                        direction=flow.direction, occurred_on=flow.occurred_on.isoformat(),
                        flow_operator_user_ids=flow.operator_user_ids)
    before = {**snapshot, "operator_user_ids": list(existing.operator_user_ids)}
    update_operation_operators(db, existing, actor=_actor(user), operator_user_ids=payload.operator_user_ids)
    if flow is not None:
        flow.operator_user_ids = list(payload.operator_user_ids)
        flow.updated_by = _actor(user)
        snapshot["flow_operator_user_ids"] = list(flow.operator_user_ids)
    if delivery is not None:
        delivery.operator_user_ids = list(payload.operator_user_ids)
        delivery.updated_by = _actor(user)
        snapshot["event_operator_user_ids"] = delivery.operator_user_ids
    record_audit(
        db,
        action=AuditAction.ORDER_UPDATE,
        entity_type="installment_operation_operators",
        entity_id=f"{item.inst_no}:{operation_key}",
        actor=_actor(user),
        before=before,
        after={**snapshot, "operator_user_ids": payload.operator_user_ids},
    )
    return item, audits
