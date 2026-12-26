"""工资明细、结算和发放写入。"""
from decimal import Decimal, localcontext
from datetime import date

from sqlalchemy import func, or_, select, text
from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.time import now_second
from app.domain.payroll import PayrollItem, PayrollOrderLock, PayrollPayment, PayrollProject, PayrollSettings, PayrollStatement
from app.settings.field_definitions.pools import assert_pool_usable
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import Cashflow
from app.domain.users import User
from app.core.security import CurrentUser
from app.finance.cashflow.writes.create import create_cashflow
from app.shared.audit import record_audit
from app.shared.orders.profit_allocation import allocation_date_expression

from app.core.write_revision import check_revision
from .order_locks import lock_orders
from .calculation import PAYROLL_START_DATE, calculate_payroll
from .reading import _prior_carry, period_commissions
from .periods import earlier_period_starts, period_bounds
from .commission_orders import shares_by_period


def save_payday(db: Session, *, payday: int, actor: str) -> int:
    settings = db.get(PayrollSettings, 1, with_for_update=True)
    before = {"payday": settings.payday} if settings else None
    if settings is None:
        settings = PayrollSettings(id=1, payday=payday, created_by=actor, updated_by=actor)
        db.add(settings)
    else:
        settings.payday, settings.updated_by = payday, actor
    record_audit(db, action="PAYROLL_SETTINGS_UPDATE", entity_type="payroll_settings", entity_id=1,
                 actor=actor, before=before, after={"payday": payday})
    return payday


def _lock_employee_period(db: Session, user_id: int, period: str, *, allow_locked_payment: bool = False) -> None:
    start, end = period_bounds(db, period)
    db.execute(text("SELECT pg_advisory_xact_lock(:namespace, :key)"),
               {"namespace": 197805, "key": user_id})
    if db.get(User, user_id) is None:
        raise NotFound("员工不存在")
    if end > PAYROLL_START_DATE and db.scalar(select(PayrollStatement.id).where(PayrollStatement.user_id == user_id,
                                                     PayrollStatement.month > start,
                                                     PayrollStatement.locked_at.is_not(None)).limit(1)):
        current_locked = allow_locked_payment and db.scalar(select(PayrollStatement.id).where(
            PayrollStatement.user_id == user_id, PayrollStatement.month == start,
            PayrollStatement.locked_at.is_not(None)).limit(1))
        if not current_locked:
            raise Validation("后续期次工资已结算，不能修改本期工资")


def delete_item(db: Session, *, item_id: int, actor: str) -> None:
    item = db.get(PayrollItem, item_id)
    if item is None or item.deleted_at is not None:
        raise NotFound("工资项目明细不存在")
    statement = db.get(PayrollStatement, item.statement_id)
    if statement is None:
        raise NotFound("工资单不存在")
    _lock_employee_period(db, statement.user_id, statement.month.isoformat())
    statement = db.get(PayrollStatement, item.statement_id, with_for_update=True, populate_existing=True)
    item = db.get(PayrollItem, item_id, with_for_update=True, populate_existing=True)
    if statement is None or statement.locked_at:
        raise Validation("工资已锁定，不可更改")
    if item is None or item.deleted_at is not None:
        raise NotFound("工资项目明细不存在")
    item.deleted_at, item.updated_by = now_second(), actor
    record_audit(db, action="PAYROLL_ITEM_DELETE", entity_type="payroll_item", entity_id=item.id,
                 actor=actor, before={"amount": str(item.amount), "name": item.project_name, "note": item.note})


def add_item(db: Session, *, month: str, user_id: int, project_id: int, amount: Decimal,
             note: str | None, actor: str) -> PayrollItem:
    _lock_employee_period(db, user_id, month)
    start, _ = period_bounds(db, month)
    statement = db.scalar(select(PayrollStatement).where(PayrollStatement.month == start,
                                                         PayrollStatement.user_id == user_id).with_for_update().execution_options(populate_existing=True))
    if statement and statement.locked_at:
        raise Validation("工资已锁定，不可更改")
    project = db.get(PayrollProject, project_id)
    if project is None or not project.active:
        raise Validation("工资项目不存在或已停用")
    money = to_money(amount)
    if money <= 0:
        raise Validation("金额必须大于零")
    if statement is None:
        statement = PayrollStatement(month=start, user_id=user_id, created_by=actor, updated_by=actor)
        db.add(statement)
        db.flush()
    item = PayrollItem(statement_id=statement.id, project_id=project.id, project_name=project.name,
                       kind=project.kind, amount=money, note=note, created_by=actor, updated_by=actor)
    db.add(item)
    db.flush()
    record_audit(db, action="PAYROLL_ITEM_CREATE", entity_type="payroll_item", entity_id=item.id,
                 actor=actor, after={"statement_id": statement.id, "kind": item.kind, "amount": str(money), "note": note})
    return item


def settle_nonpositive(db: Session, *, month: str, user_id: int, actor: str, expected_revision: str | None = None) -> dict:
    _lock_employee_period(db, user_id, month)
    start, end = period_bounds(db, month)
    _lock_month_orders(db, PAYROLL_START_DATE, end)
    _assert_earlier_statements_settled(db, user_id, start)
    statement = db.scalar(select(PayrollStatement).where(PayrollStatement.month == start,
                                                         PayrollStatement.user_id == user_id).with_for_update().execution_options(populate_existing=True))
    if statement and statement.locked_at:
        raise Validation("工资已结算")
    view = period_commissions(db, month)
    row = next((item for item in view["items"] if item["user_id"] == user_id), None)
    if row is None:
        raise Validation("没有可结算的工资")
    check_revision(expected_revision, row.pop("revision"), "工资明细")
    if row["pending_orders"] or view["unidentified_pending_orders"]:
        raise Validation("存在未配置或待调整的分润，请先处理")
    if Decimal(row["payable"]) > 0:
        raise Validation("正数工资应登记发放")
    if end <= PAYROLL_START_DATE and Decimal(row["next_carry"]) > 0 and db.scalar(
        select(PayrollStatement.id).where(PayrollStatement.user_id == user_id, PayrollStatement.month > start,
                                          PayrollStatement.locked_at.is_not(None)).limit(1)
    ):
        raise Validation("后续工资已锁定，无法结转这笔历史负工资，请核对后再结算")
    lock_orders(db, row["order_ids"], month=start, actor=actor,
                    deferred={item["order_id"]: item["deferred_from"] for item in row["orders"] if item.get("deferred_from")})
    if statement is None:
        statement = PayrollStatement(month=start, user_id=user_id, created_by=actor, updated_by=actor)
        db.add(statement)
        db.flush()
    statement.locked_at = now_second()
    statement.snapshot = {**row, "locked_at": statement.locked_at.isoformat()}
    statement.updated_by = actor
    record_audit(db, action="PAYROLL_SETTLE", entity_type="payroll_statement", entity_id=statement.id,
                 actor=actor, after=statement.snapshot)
    return statement.snapshot


def _lock_month_orders(db: Session, start: date, end: date) -> None:
    sale_date = allocation_date_expression()
    prior_locked = select(PayrollOrderLock.order_id).where(PayrollOrderLock.month < end)
    list(db.scalars(select(Order.id).where(or_((sale_date >= start) & (sale_date < end), Order.id.in_(prior_locked)))
                    .order_by(Order.id).with_for_update()))


def _assert_historical_carry_settled(db: Session, user_id: int, before: date) -> None:
    """首次锁定后期前，检查仍可结转的历史草稿。历史正工资允许倒序补发。"""
    statement, item = PayrollStatement, PayrollItem
    drafts = db.execute(
        select(statement.month, func.sum(item.amount).filter(item.kind == "BONUS"),
               func.sum(item.amount).filter(item.kind == "DEDUCTION"))
        .join(item, item.statement_id == statement.id)
        .where(statement.user_id == user_id, statement.month < before,
               statement.locked_at.is_(None), item.deleted_at.is_(None))
        .group_by(statement.month).order_by(statement.month)
    ).all()
    if not drafts:
        return
    latest = db.execute(
        select(statement.month, statement.snapshot["next_carry"].as_string())
        .where(statement.user_id == user_id, statement.locked_at.is_not(None))
        .order_by(statement.month.desc()).limit(1)
    ).first()
    carry = Decimal(latest[1] or "0") if latest else Decimal(0)
    for month, bonus, deduction in drafts:
        if latest and month < latest[0]:
            continue
        amounts = calculate_payroll(profit=Decimal(0), bonus=bonus or Decimal(0),
                                    deduction=deduction or Decimal(0), carry=carry)
        if amounts.next_carry > 0:
            raise Validation(f"请先结算 {month.isoformat()} 起的历史负工资，再办理后期工资")


def _assert_earlier_statements_settled(db: Session, user_id: int, start: date) -> None:
    starts = earlier_period_starts(db, start)
    _assert_historical_carry_settled(db, user_id, starts[0] if starts else start)
    if not starts:
        return
    statement = PayrollStatement
    previous = {month: (locked_at, carry) for month, locked_at, carry in db.execute(
        select(statement.month, statement.locked_at, statement.snapshot["next_carry"].as_string())
        .where(statement.user_id == user_id, statement.month.in_(starts))
    )}
    periods = shares_by_period(db, starts, start)
    carry_due = _prior_carry(db, starts[0], user_id).get(user_id, 0) > 0
    for current in starts:
        shares = periods[current]
        locked_at, carry = previous.get(current, (None, None))
        # 零分润也需确认结算。未明确归属的订单仍阻断全员发薪。
        has_salary = (current in previous or carry_due or user_id in shares.amounts
                      or user_id in shares.pending)
        if (has_salary and not locked_at) or shares.unidentified:
            raise Validation(f"存在未结算的往期工资（{current:%Y-%m}），请先处理")
        if locked_at:
            carry_due = Decimal(carry or "0") > 0


def pay(db: Session, *, month: str, user_id: int, pool_id: int, occurred_on: date,
        amount: Decimal, note: str | None, actor: str, user: CurrentUser, expected_revision: str | None = None,
        proof_images: list[str] | None = None) -> dict:
    validate_payment_proof(db, "FUNDPAYROLL", proof_images)
    _lock_employee_period(db, user_id, month, allow_locked_payment=True)
    start, end = period_bounds(db, month)
    _lock_month_orders(db, PAYROLL_START_DATE, end)
    statement = db.scalar(select(PayrollStatement).where(PayrollStatement.month == start,
                                                         PayrollStatement.user_id == user_id).with_for_update().execution_options(populate_existing=True))
    if not statement or not statement.locked_at:
        _assert_earlier_statements_settled(db, user_id, start)
    view = period_commissions(db, month)
    row = next((item for item in view["items"] if item["user_id"] == user_id), None)
    if row is None:
        raise Validation("没有可发放的工资")
    check_revision(expected_revision, row.pop("revision"), "工资明细")
    if not statement or not statement.locked_at:
        if row["pending_orders"] or view["unidentified_pending_orders"]:
            raise Validation("存在未配置或待调整的分润，请先处理")
        if Decimal(row["payable"]) <= 0:
            raise Validation("零或负数工资应确认结算")
        lock_orders(db, row["order_ids"], month=start, actor=actor,
                    deferred={item["order_id"]: item["deferred_from"] for item in row["orders"] if item.get("deferred_from")})
        if statement is None:
            statement = PayrollStatement(month=start, user_id=user_id, created_by=actor, updated_by=actor)
            db.add(statement)
            db.flush()
        statement.locked_at = now_second()
        statement.snapshot = {**row, "locked_at": statement.locked_at.isoformat(), "deduction_income_policy": "proportional"}
        statement.updated_by = actor
    payments = list(db.scalars(select(PayrollPayment).where(PayrollPayment.statement_id == statement.id,
                                                            PayrollPayment.voided_at.is_(None))))
    paid = sum((payment.amount for payment in payments), Decimal("0.00"))
    remaining = Decimal(statement.snapshot["payable"]) - paid
    money = to_money(amount)
    if money <= 0 or money > remaining:
        raise Validation("发放金额必须大于零且不超过待发金额")
    if not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在")
    assert_pool_usable(db, pool_id)
    if occurred_on > date.today():
        raise Validation("发放日期不能晚于今天")
    deduction = Decimal("0.00")
    payable = Decimal(statement.snapshot["payable"])
    if statement.snapshot.get("deduction_income_policy") == "proportional":
        total_deduction = max(-payable, Decimal(statement.snapshot["deduction"]) - Decimal(statement.snapshot.get("deduction_adjustment", "0")))
        credited = Decimal("0.00")
        for payment in payments:
            flow_id = payment.deduction_cashflow_id or payment.cashflow_id
            prior_flow = db.get(Cashflow, flow_id)
            if payment.deduction_cashflow_id or prior_flow.category == "工资扣款退回":
                credited += -prior_flow.amount if prior_flow.category == "工资扣款退回" else prior_flow.amount
        with localcontext() as context:
            context.prec = 50
            deduction = to_money(total_deduction * (paid + money) / payable) - credited
        deduction = max(Decimal("0.00") if total_deduction >= 0 else -money, deduction)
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
