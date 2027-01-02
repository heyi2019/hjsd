"""工资实发与扣款汇总，按账户权限裁剪付款凭证。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session, aliased, load_only

from app.core.money import ZERO
from app.core.security import PERM_FINANCE_READ, CurrentUser
from app.domain.payroll import PayrollPayment
from app.domain.trade_models.cashflow import Cashflow
from app.finance.shared.cashflow_filters import reversal_exists, reversal_query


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


def _effective_payment_amounts(deduction_flow):
    payment = PayrollPayment
    refund_only = Cashflow.category == "工资扣款退回"
    deduction = case(
        (refund_only, -Cashflow.amount),
        (deduction_flow.direction == "IN", deduction_flow.amount),
        else_=-func.coalesce(deduction_flow.amount, ZERO),
    )
    main_reversed = reversal_exists(Cashflow)
    deduction_reversed = case((refund_only, main_reversed), else_=reversal_exists(deduction_flow))
    gross_removed = case((~refund_only & main_reversed, Cashflow.amount), else_=ZERO)
    deduction_removed = case((deduction_reversed, deduction), else_=ZERO)
    return payment.amount - gross_removed + deduction_removed, deduction - deduction_removed


def _payment_amount_query():
    deduction_flow = aliased(Cashflow)
    paid, credited = _effective_payment_amounts(deduction_flow)
    return (select(PayrollPayment.statement_id, func.sum(paid), func.sum(credited))
            .select_from(PayrollPayment).join(Cashflow, Cashflow.id == PayrollPayment.cashflow_id)
            .outerjoin(deduction_flow, deduction_flow.id == PayrollPayment.deduction_cashflow_id)
            .where(PayrollPayment.voided_at.is_(None)).group_by(PayrollPayment.statement_id))


def statement_payments(session: Session, locked_ids: list[int], viewer: CurrentUser | None, *,
                         summary_only: bool) -> tuple[dict[int, Decimal], dict[int, list[dict]], dict[int, Decimal]]:
    """实发合计涵盖全部有效付款。账户权限只裁剪明细凭证，不影响余额与版本。"""
    paid = defaultdict(lambda: ZERO)
    vouchers = defaultdict(list)
    credited_by_statement = defaultdict(lambda: ZERO)
    if not locked_ids:
        return paid, vouchers, credited_by_statement
    if summary_only or (viewer is not None and not viewer.has(PERM_FINANCE_READ)):
        for sid, net, credited in session.execute(
            _payment_amount_query().where(PayrollPayment.statement_id.in_(locked_ids))
        ):
            paid[sid] = net
            credited_by_statement[sid] = credited
        return paid, vouchers, credited_by_statement

    deduction_flow = aliased(Cashflow)
    effective_paid, effective_deduction = _effective_payment_amounts(deduction_flow)
    main_reversed_at = reversal_query(timestamp=True).limit(1).scalar_subquery()
    deduction_reversed_at = reversal_query(deduction_flow, timestamp=True).limit(1).scalar_subquery()
    reversed_at = case(
        (PayrollPayment.deduction_cashflow_id.is_(None), main_reversed_at),
        (deduction_reversed_at.is_not(None), main_reversed_at),
    )
    for payment, flow, deduction, net, credited, reversed_on, partially_reversed in session.execute(select(
        PayrollPayment, Cashflow, deduction_flow, effective_paid, effective_deduction, reversed_at,
        main_reversed_at.is_not(None) | deduction_reversed_at.is_not(None),
    ).options(
        load_only(deduction_flow.id, deduction_flow.pool_id, deduction_flow.flow_no, deduction_flow.amount, deduction_flow.direction),
        load_only(Cashflow.id, Cashflow.flow_no, Cashflow.pool_id, Cashflow.occurred_on, Cashflow.note, Cashflow.amount, Cashflow.category, Cashflow.direction),
    ).join(
        Cashflow, Cashflow.id == PayrollPayment.cashflow_id).outerjoin(
        deduction_flow, deduction_flow.id == PayrollPayment.deduction_cashflow_id).where(
        PayrollPayment.statement_id.in_(locked_ids)).order_by(PayrollPayment.id)):
        if payment.voided_at is None:
            paid[payment.statement_id] += net
            credited_by_statement[payment.statement_id] += credited
        if viewer is not None and not (
            viewer.can_see_pool(flow.pool_id)
            and (deduction is None or viewer.can_see_pool(deduction.pool_id))
        ):
            continue
        voided_at = payment.voided_at or reversed_on
        vouchers[payment.statement_id].append({
            "id": payment.id, "cashflow_id": flow.id, "flow_no": flow.flow_no, "pool_id": flow.pool_id,
            "occurred_on": flow.occurred_on.isoformat(), "amount": str(payment.amount),
            **_payment_vouchers(flow, deduction),
            "effective_amount": str(ZERO if voided_at else net),
            "effective_deduction_amount": str(ZERO if voided_at else credited),
            "partially_reversed": bool(partially_reversed and not voided_at),
            "operator": payment.created_by, "note": flow.note,
            "voided_at": voided_at.isoformat() if voided_at else None,
        })
    return paid, vouchers, credited_by_statement


def payment_totals(session: Session, statement_id: int) -> tuple[Decimal, Decimal]:
    """续发按工资单一次汇总实发和已入账扣款。历史退回可能只有一张支出凭证。"""
    row = session.execute(_payment_amount_query().where(PayrollPayment.statement_id == statement_id)).one_or_none()
    return (row[1], row[2]) if row else (ZERO, ZERO)
