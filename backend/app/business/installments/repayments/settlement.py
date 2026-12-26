"""提前结清及追偿结清。"""
from __future__ import annotations
from collections.abc import Mapping
from datetime import date
from typing import Any
from app.shared.forms.payment_proof import validate_payment_proof
from app.shared.audit import record_audit
from app.core.security import CurrentUser
from sqlalchemy.orm import Session
from app.core.errors import Conflict, ErrorCode, Validation
from app.core.money import to_money
from app.shared.orders.installment_amounts import period_balance, period_unpaid, total_receivable
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.time import now_second
from app.shared.operation_operators import operator_validation_scope, upsert_operation_operators
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.enums import AuditAction, InstallmentStatus
from app.domain.trade_models.installment import Installment
from app.settings.field_definitions.pools import pool_validation_batch, require_pool_id
from .pay import payment_order, post_schedule_payment
from ..reconciliation import reconcile_installment
from app.business.shared.installment_dates import validate_final_date
from ..write_lock import lock_installment_for_write
from app.business.installments.form_fields import merge_form_extra
from app.business.installments.schedule_rules import overdue_periods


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
    expected_revision: str | None = None,
) -> Installment:
    """提前收清剩余应收，逐期生成分期收入资金明细并关闭未来计划。"""
    installment, locked_rows = lock_installment_for_write(
        session, installment_id, user, expected_revision=expected_revision,
        reopen_actor=actor,
    )
    validate_final_date(session, installment, paid_on, "paid_on", "结清日期")
    checked = merge_form_extra(
        session, installment, scope="INSTSETTLE", values=form_extra,
        context={"paid_on": paid_on, "pool_id": pool_id, "note": note, "operator_user_ids": operator_user_ids},
    )
    with operator_validation_scope(session):
        if confirm_recovery:
            if proof_images:
                raise Validation("确认追偿结清没有新增收款流水")
            if installment.status != "DEFAULTED" or pool_id is not None:
                raise Validation("仅已收齐的违约合约可确认追偿结清")
            reconcile_installment(session, installment, locked_rows=locked_rows, require_collected=True)
            installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, "CONFIRM_RECOVERY", entity="分期合约")
            installment.updated_by = actor
        else:
            validate_payment_proof(session, "INSTSETTLE", proof_images)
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
            schedules = reconcile_installment(session, installment, locked_rows=locked_rows)
            rows = [row for row in schedules if period_unpaid(row)]
            if not rows:
                raise Validation("合约没有剩余应收，不能重复提前结清")
            pool_id = require_pool_id(pool_id)
            order = payment_order(session, installment)
            overdue = overdue_periods(schedules)
            operations = []
            with pool_validation_batch(session):
                for row in rows:
                    operation = post_schedule_payment(
                        session, installment, order, row,
                        money=to_money(period_balance(row)),
                        paid_on=paid_on, actor=actor, pool_id=pool_id, note=note,
                        operator_user_ids=operator_user_ids, proof_images=proof_images, user=user,
                        period_no=row.period_no, overdue=overdue,
                    )
                    operations.append(operation)
                    # 同一次结清的凭证只挂到首笔实际收款。
                    proof_images = None
            session.add_all(operations)
            if installment.status != InstallmentStatus.SETTLED.value or installment.paid_amount != total_receivable(installment):
                raise Validation("提前结清后仍有未收款项，请核对合约及期次")
        session.flush()
        record_audit(
            session,
            action=AuditAction.INSTALLMENT_EARLY_SETTLE,
            entity_type="installment",
            entity_id=installment.inst_no,
            actor=actor,
            after={
                **({"form_extra": checked} if checked else {}),
                "action": "CONFIRM_RECOVERY" if confirm_recovery else "SETTLE_EARLY",
                **({"pool_id": pool_id} if not confirm_recovery else {}),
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
