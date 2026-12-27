"""工资实发与扣款汇总，按账户权限裁剪付款凭证。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, aliased, load_only

from app.core.money import ZERO
from app.core.security import PERM_FINANCE_READ, CurrentUser
from app.domain.payroll import PayrollPayment
from app.domain.trade_models.cashflow import Cashflow


def _payment_vouchers(flow: Cashflow, deduction: Cashflow | None) -> dict:
    # 早期工资有仅扣款退回一张凭证的情形。
    refund_only = flow.category == "工资扣款退回"
    if refund_only:
        deduction = flow
    return {
        "gross_amount": "0.00" if refund_only else str(flow.amount),
        "deduction_cashflow_id": deduction.id if deduction else None,
        "deduction_flow_no": deduction.flow_no if deduction else None,
        "deduction_amount": (str(deduction.amount if deduction.direction == "IN" else -deduction.amount)
                             if deduction else "0.00"),
    }


def statement_payments(session: Session, locked_ids: list[int], viewer: CurrentUser | None, *,
                         summary_only: bool) -> tuple[dict[int, Decimal], dict[int, list[dict]]]:
    """实发合计涵盖全部有效付款。账户权限只裁剪明细凭证，不影响余额与版本。"""
    paid = defaultdict(lambda: ZERO)
    vouchers = defaultdict(list)
    if not locked_ids:
        return paid, vouchers
    if summary_only or (viewer is not None and not viewer.has(PERM_FINANCE_READ)):
        paid.update(session.execute(
            select(PayrollPayment.statement_id, func.sum(PayrollPayment.amount))
            .where(PayrollPayment.statement_id.in_(locked_ids), PayrollPayment.voided_at.is_(None))
            .group_by(PayrollPayment.statement_id)
        ).all())
        return paid, vouchers

    deduction_flow = aliased(Cashflow)
    for payment, flow, deduction in session.execute(select(PayrollPayment, Cashflow, deduction_flow).options(
        load_only(deduction_flow.id, deduction_flow.pool_id, deduction_flow.flow_no, deduction_flow.amount, deduction_flow.direction),
        load_only(Cashflow.id, Cashflow.flow_no, Cashflow.pool_id, Cashflow.occurred_on, Cashflow.note, Cashflow.amount, Cashflow.category, Cashflow.direction),
    ).join(
        Cashflow, Cashflow.id == PayrollPayment.cashflow_id).outerjoin(
        deduction_flow, deduction_flow.id == PayrollPayment.deduction_cashflow_id).where(
        PayrollPayment.statement_id.in_(locked_ids)).order_by(PayrollPayment.id)):
        if payment.voided_at is None:
            paid[payment.statement_id] += payment.amount
        if viewer is not None and not (
            viewer.can_see_pool(flow.pool_id)
            and (deduction is None or viewer.can_see_pool(deduction.pool_id))
        ):
            continue
        vouchers[payment.statement_id].append({
            "id": payment.id, "cashflow_id": flow.id, "flow_no": flow.flow_no, "pool_id": flow.pool_id,
            "occurred_on": flow.occurred_on.isoformat(), "amount": str(payment.amount),
            **_payment_vouchers(flow, deduction),
            "operator": payment.created_by, "note": flow.note,
            "voided_at": payment.voided_at.isoformat() if payment.voided_at else None,
        })
    return paid, vouchers


def payment_totals(session: Session, statement_id: int) -> tuple[Decimal, Decimal]:
    """续发按工资单一次汇总实发和已入账扣款。历史退回可能只有一张支出凭证。"""
    payment = PayrollPayment
    flow_id = func.coalesce(payment.deduction_cashflow_id, payment.cashflow_id)
    deduction = case(
        (Cashflow.category == "工资扣款退回", -Cashflow.amount),
        (payment.deduction_cashflow_id.is_not(None), Cashflow.amount),
        else_=ZERO,
    )
    paid, credited = session.execute(
        select(func.sum(payment.amount), func.sum(deduction))
        .select_from(payment).join(Cashflow, Cashflow.id == flow_id)
        .where(payment.statement_id == statement_id, payment.voided_at.is_(None))
    ).one()
    return paid or ZERO, credited or ZERO
