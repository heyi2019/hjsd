"""提前结清与违约标记（BAS-03）。"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any
from app.shared.forms.payment_proof import validate_payment_proof
from app.shared.audit import record_audit
from app.core.security import CurrentUser
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased
from app.core.errors import (
    Conflict,
    ErrorCode,
    Validation,
)
from app.core.money import to_money
from app.shared.orders.installment_amounts import total_receivable
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.time import now_second
from app.shared.operation_operators import upsert_operation_operators
from app.core.state_machine import (
    INSTALLMENT_TRANSITIONS,
    transition,
)
from app.domain.enums import (
    AuditAction,
    InstallmentStatus,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule

from app.settings.field_definitions.pools import require_pool_id
from .pay import pay

from .._shared import _merge_form_extra, configured_reason, get_installment, prepare_overdue_action


def _validate_settlement_date(session: Session, installment: Installment, paid_on: date) -> None:
    if paid_on > now_second().date():
        raise Validation("结清日期不能晚于今天", details={"field": "paid_on"})
    # 历史期次日期可能被补录覆盖，按合约核对未删除、未冲销的实际收款。
    reversal = aliased(Cashflow)
    reversed_flow = select(reversal.id).where(
        reversal.source_type == "REVERSAL", reversal.source_id == Cashflow.flow_no,
        reversal.deleted_at.is_(None),
    ).exists()
    latest = session.scalar(select(func.max(Cashflow.occurred_on)).where(
        Cashflow.order_id == installment.order_id,
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == installment.inst_no,
        Cashflow.category == "INSTALLMENT_PAYMENT", Cashflow.direction == "IN",
        Cashflow.deleted_at.is_(None), ~reversed_flow,
    ))
    if latest and paid_on < latest:
        raise Validation("结清日期不能早于最后收款日期", details={"field": "paid_on", "last_paid_on": latest.isoformat()})


def settle_early(
    session: Session,
    installment_id: int,
    *,
    paid_on: date,
    actor: str,
    pool_id: int | None = None,
    confirm_recovery: bool = False,
    note: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    proof_images: list[str] | None = None,
    user: CurrentUser | None = None,
) -> Installment:
    """提前收清剩余应收，逐期生成分期收入资金明细并关闭未来计划。"""
    installment = get_installment(session, installment_id, user, for_update=True)
    _validate_settlement_date(session, installment, paid_on)
    if confirm_recovery:
        if proof_images:
            raise Validation("确认追偿结清没有新增收款流水")
        if installment.status != "DEFAULTED" or pool_id is not None:
            raise Validation("仅已收齐的违约合约可确认追偿结清")
        schedules = session.scalars(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == installment.id,
        ).with_for_update()).all()
        if (not schedules or installment.paid_amount != total_receivable(installment)
                or any(p.received_amount + p.waived_amount != p.due_amount for p in schedules)
                or sum(p.received_amount for p in schedules) != installment.paid_amount):
            raise Validation("违约合约仍有未收款项或期次金额不一致")
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, "CONFIRM_RECOVERY", entity="分期合约")
        installment.updated_by = actor
    else:
        validate_payment_proof(session, "INSTSETTLE", proof_images)
        _merge_form_extra(
            session, installment, scope="INSTSETTLE", values=form_extra,
            context={"paid_on": paid_on, "pool_id": pool_id, "note": note, "operator_user_ids": operator_user_ids},
        )
        if installment.status in (
            InstallmentStatus.CANCELLED.value,
            InstallmentStatus.DELIVERED.value,
            InstallmentStatus.SETTLED.value,
            InstallmentStatus.DEFAULTED.value,
            InstallmentStatus.CLOSED.value,
        ):
            raise Conflict(
                f"合约 {installment.inst_no} 状态 {installment.status}，不可提前结清",
                code=ErrorCode.ORDER_STATUS_CONFLICT,
                details={"inst_no": installment.inst_no, "status": installment.status},
            )
        # pay() 会刷新同一合约；先在当前事务中写入表单值，避免刷新覆盖待保存的修改。
        session.flush()
        rows = session.scalars(
            select(InstallmentSchedule)
            .where(
                InstallmentSchedule.installment_id == installment.id,
                InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount
                < InstallmentSchedule.due_amount,
            )
            .order_by(InstallmentSchedule.period_no)
        ).all()
        if not rows:
            raise Validation("合约没有剩余应收，不能重复提前结清")
        pool_id = require_pool_id(pool_id)
        for row in rows:
            outstanding = (
                to_money(row.due_amount)
                - to_money(row.received_amount)
                - to_money(row.waived_amount)
            )
            # 按当前实现走不到这里：上面的查询已用 `received + waived < due` 过滤，
            # 三列都是 DECIMAL(18,2)，库上还有 ck_installment_schedules_settled_amount_within_due，
            # 故 outstanding 恒 ≥ 0.01。保留它是为了防「循环内的陈旧读」——若 payable 的
            # pay() 将来支持跨期顺延，前一期收款会把后一期补满，rows 里的 ORM 对象随之
            # 变更，该期就不该再收；删掉换来的不是安全，而是那种场景下 pay(amount<=0)
            # 抛 Validation、提前结清直接失败。要删请连这段注释一起删，别只删 if。
            if outstanding <= 0:  # pragma: no cover - 见上，不可达分支
                continue
            pay(
                session,
                installment.id,
                amount=outstanding,
                paid_on=paid_on,
                period_no=row.period_no,
                actor=actor,
                pool_id=pool_id,
                note=note,
                operator_user_ids=operator_user_ids,
                validate_form_fields=False,
                proof_images=proof_images,
                user=user,
            )
            # 同一次结清的凭证只挂到首笔实际收款。
            proof_images = None
    session.flush()
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_EARLY_SETTLE,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={
            "action": "CONFIRM_RECOVERY" if confirm_recovery else "SETTLE_EARLY",
            "paid_on": paid_on.isoformat(), "note": note,
            "paid_total": str(to_money(installment.paid_amount)),
            "status": installment.status,
        },
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="CONFIRM_RECOVERY" if confirm_recovery else "SETTLE",
        occurred_at=business_timestamp(paid_on, now_second()),
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return installment


def mark_default(
    session: Session,
    installment_id: int,
    *,
    actor: str,
    reason: str | None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
) -> Installment:
    """将逾期合约置为违约，保留未收计划供后续追偿。"""
    context = {**(form_extra or {}), "reason": reason, "operator_user_ids": operator_user_ids}
    text_reason = configured_reason(session, "INSTDEFAULT", reason, context, "违约处置必须填写原因")
    installment = get_installment(session, installment_id, user, for_update=True)
    _merge_form_extra(
        session, installment, scope="INSTDEFAULT", values=form_extra,
        context={"reason": reason, "operator_user_ids": operator_user_ids},
    )
    prepare_overdue_action(session, installment)
    if installment.status != InstallmentStatus.OVERDUE.value:
        raise Validation(
            f"合约 {installment.inst_no} 当前不是逾期状态，不能登记违约",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"inst_no": installment.inst_no, "status": installment.status},
        )
    installment.status = transition(
        INSTALLMENT_TRANSITIONS,
        installment.status,
        "DEFAULT",
        entity="分期合约",
    )
    installment.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_DEFAULT,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={"status": installment.status},
        reason=text_reason,
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="DEFAULT",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return installment
