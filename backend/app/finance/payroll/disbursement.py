"""已核算工资的发放、续发和收支登记。"""
from decimal import Decimal
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.domain.payroll import PayrollPayment, PayrollStatement
from app.settings.field_definitions.pools import assert_pool_usable
from app.core.security import CurrentUser
from app.finance.cashflow.writes.create import create_cashflow
from app.shared.audit import record_audit
from app.core.write_revision import check_revision

from .calculation import payment_deduction
from .payments import payment_totals
from .snapshots import locked_payment_revision
from .periods import lock_employee_period


def pay(db: Session, *, month: str, user_id: int, pool_id: int, occurred_on: date,
        amount: Decimal, note: str | None, actor: str, user: CurrentUser, expected_revision: str | None = None,
        proof_images: list[str] | None = None) -> dict:
    validate_payment_proof(db, "FUNDPAYROLL", proof_images)
    period = lock_employee_period(db, user_id, month, allow_locked_payment=True)
    # 员工锁已串行化同一员工的写入。续发只锁已结算的工资单，不再锁整期业务订单。
    statement = db.scalar(select(PayrollStatement).where(
        PayrollStatement.month == period.start, PayrollStatement.user_id == user_id,
        PayrollStatement.locked_at.is_not(None),
    ).with_for_update().execution_options(populate_existing=True))
    if statement is None:
        raise Validation("请先统一核算全工作室工资，再登记发放")
    if statement.snapshot.get("batch_end") and occurred_on < period.end:
        raise Validation("发放日期必须晚于核算结束日期")
    paid, credited = payment_totals(db, statement.id)
    if expected_revision is not None:
        revision = locked_payment_revision(db, period, statement.snapshot, paid)
        check_revision(expected_revision, revision, "工资明细")
    payable = Decimal(statement.snapshot["payable"])
    remaining = payable - paid
    money = to_money(amount)
    if money <= 0 or money > remaining:
        raise Validation("发放金额必须大于零且不超过待发金额")
    if not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在")
    assert_pool_usable(db, pool_id)
    if occurred_on > date.today():
        raise Validation("发放日期不能晚于今天")
    deduction = payment_deduction(statement.snapshot, paid=paid, credited=credited, amount=money)
    # 与划转一致，先分配支出流水号，后分配收入流水号。
    gross_amount = money + deduction
    flow = create_cashflow(db, pool_id=pool_id, occurred_on=occurred_on, direction="OUT",
                           ledger_type="STUDIO", category="工资", amount=gross_amount, actor=actor,
                           entry_source="PAYROLL", payroll_generated=True, note=note, user=user, proof_images=proof_images) if gross_amount else None
    deduction_flow = create_cashflow(db, pool_id=pool_id, occurred_on=occurred_on, direction="IN" if deduction > 0 else "OUT",
                                     ledger_type="STUDIO", category="工资扣款" if deduction > 0 else "工资扣款退回", amount=abs(deduction), actor=actor,
                                     entry_source="PAYROLL", payroll_generated=True, note=note, user=user,
                                     proof_images=None if gross_amount else proof_images) if deduction else None
    if flow is None:
        flow = deduction_flow
    payment = PayrollPayment(statement_id=statement.id, cashflow_id=flow.id, amount=money,
                             deduction_cashflow_id=deduction_flow.id if deduction_flow and deduction_flow is not flow else None,
                             created_by=actor, updated_by=actor)
    db.add(payment)
    db.flush()
    record_audit(db, action="PAYROLL_PAYMENT", entity_type="payroll_payment", entity_id=payment.id,
                 actor=actor, after={"statement_id": statement.id, "cashflow_id": flow.id,
                                     "amount": str(money), "pool_id": pool_id,
                                     "flow_no": flow.flow_no, "gross_amount": str(gross_amount),
                                     "deduction_cashflow_id": payment.deduction_cashflow_id,
                                     "deduction_flow_no": deduction_flow.flow_no if deduction_flow else None,
                                     "deduction_amount": str(deduction)})
    return {"id": payment.id, "cashflow_id": flow.id, "remaining": str(remaining - money)}
