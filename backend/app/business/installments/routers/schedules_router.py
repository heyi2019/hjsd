"""installments.router：分期期次、延期、减免与操作人维护（HS-01-06）。"""
from __future__ import annotations


from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.shared.idempotency import complete_idempotency, reserve_idempotency
from app.core.database import get_db
from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.business.shared.order_detail.funding_access import can_change_funding
from app.core.security import (
    PERM_INSTALLMENT_READ,
    PERM_INSTALLMENT_WAIVE,
    PERM_INSTALLMENT_EXTEND,
    PERM_ORDER_UPDATE,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.enums import AuditAction, CashflowSourceType
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments.operation_schema import OperationOperatorsUpdateIn, ScheduleExtendIn, ScheduleWaiveIn
from app.business.shared.installment_payments import reversed_cashflow_condition
from app.business.shared.installment_reopen import settlement_superseded
from app.business.installments.output_schema import InstallmentOut, ScheduleOut
from app.business.installments import _shared as inst__shared
from app.business.installments.delivery import delivery_event_for_update
from app.business.installments.repayments.waive import waive_schedule as inst_waive
from app.business.installments.repayments.extend import extend_schedule as inst_extend
from app.core.actor import actor_name as _actor
from app.shared.operation_operators import (
    get_operation_operators,
    upsert_operation_operators,
)

from ._access import read_access
from .operation_access import can_view_current_settlement
from .responses import installment_output, schedule_output
from .revision import check_installment_revision


router = APIRouter(tags=["HS-01 分期合约"])

default_manage = require_permissions(PERM_ORDER_UPDATE, PERM_INSTALLMENT_READ)


def _operation_flow(db: Session, item: Installment, key: str, user: CurrentUser) -> Cashflow | None:
    if key != "CANCEL" and not key.startswith("PAY:"):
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
        parts = key.split(":")
        if len(parts) != 3:
            raise Validation("历史收款汇总无法定位单笔流水，不能修改操作人")
        query = query.where(Cashflow.flow_no == parts[2], Cashflow.category == "INSTALLMENT_PAYMENT")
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


@router.put(
    "/installments/{installment_id}/operation-operators/{operation_key}",
    response_model=InstallmentOut,
)
def update_installment_operation_operators(
    installment_id: int,
    operation_key: str,
    payload: OperationOperatorsUpdateIn,
    db: Session = Depends(get_db),
    user: CurrentUser = default_manage,
) -> InstallmentOut:
    """详情页只更新动作操作人，不改建单人和动作发生时间。"""
    # 与同一合约的收款及其他操作人修改串行，避免并发覆盖及错误审计前值。
    item = inst__shared.get_installment(db, installment_id, user, for_update=True)
    if ":history:" in operation_key or (
        operation_key in {"SETTLE", "CONFIRM_RECOVERY"} and settlement_superseded(db, item.inst_no, operation_key)
    ):
        raise Validation("历史动作仅可查看，不能修改操作人")
    existing = get_operation_operators(
        db,
        entity_type="installment",
        entity_id=item.inst_no,
        operation_key=operation_key,
    )
    if existing is None or (operation_key == "SETTLE" and not can_view_current_settlement(db, item, user)):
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
    upsert_operation_operators(
        db,
        entity_type="installment",
        entity_id=item.inst_no,
        operation_key=operation_key,
        actor=_actor(user),
        operator_user_ids=payload.operator_user_ids,
        occurred_at=existing.occurred_at,
    )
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
    return installment_output(db, item, user)

@router.get("/installments/{installment_id}/schedules", response_model=list[ScheduleOut])
def list_schedules(
    installment_id: int,
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> list[ScheduleOut]:
    installment = inst__shared.get_installment(db, installment_id, _user)
    rows = db.scalars(
        select(InstallmentSchedule)
        .where(InstallmentSchedule.installment_id == installment_id)
        .order_by(InstallmentSchedule.period_no)
    ).all()
    return [schedule_output(row, installment.status) for row in rows]

@router.post(
    "/installments/{installment_id}/schedules/{period_no}/waive",
    response_model=ScheduleOut,
)
def waive_schedule(
    installment_id: int,
    period_no: int,
    payload: ScheduleWaiveIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_WAIVE),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> ScheduleOut:
    inst__shared.get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/schedules/{period_no}/waive",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        return ScheduleOut.model_validate(replay)
    check_installment_revision(db, installment_id, user, payload.expected_revision)
    item = inst_waive(
        db,
        installment_id,
        period_no=period_no,
        amount=payload.amount,
        waived_on=payload.waived_on,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    installment = inst__shared.get_installment(db, installment_id, user)
    output = schedule_output(item, installment.status)
    complete_idempotency(record, output)
    return output

@router.post(
    "/installments/{installment_id}/schedules/{period_no}/extend",
    response_model=ScheduleOut,
)
def extend_schedule(
    installment_id: int,
    period_no: int,
    payload: ScheduleExtendIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_EXTEND),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> ScheduleOut:
    inst__shared.get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/schedules/{period_no}/extend",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        return ScheduleOut.model_validate(replay)
    check_installment_revision(db, installment_id, user, payload.expected_revision)
    item = inst_extend(
        db,
        installment_id,
        period_no=period_no,
        new_due_on=payload.new_due_on,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    installment = inst__shared.get_installment(db, installment_id, user)
    output = schedule_output(item, installment.status)
    complete_idempotency(record, output)
    return output

__all__ = ["router"]
