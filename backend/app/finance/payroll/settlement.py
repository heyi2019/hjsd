"""单人结算与往期工资校验。"""
from decimal import Decimal
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.money import ZERO
from app.core.time import now_second
from app.domain.payroll import PayrollItem, PayrollStatement
from app.shared.audit import record_audit
from app.core.write_revision import check_revision

from .order_locks import lock_orders, lock_period_orders
from .calculation import PAYROLL_START_DATE, calculate_payroll
from .reading import draft_for_settlement
from .snapshots import apply_revision, locked_row, prior_carry
from .periods import CommissionPeriod, lock_employee_period
from .commission_orders import shares_by_period


def is_empty_salary_draft(row: dict) -> bool:
    """仅用于完整工资明细。零分润、奖扣相抵、待调整和结转都不是空草稿。"""
    return (row["status"] == "DRAFT" and not row["order_ids"] and not row["items"]
            and not row["pending_orders"] and Decimal(row["carry"]) == ZERO)


def settle_nonpositive(db: Session, *, month: str, user_id: int, actor: str, expected_revision: str | None = None) -> dict:
    period = lock_employee_period(db, user_id, month)
    statement = _lock_draft(db, period, user_id, actor, expected_revision)
    record_audit(db, action="PAYROLL_SETTLE", entity_type="payroll_statement", entity_id=statement.id,
                 actor=actor, after=statement.snapshot)
    row = locked_row(statement.snapshot, ZERO)
    apply_revision(period.key, row, {})
    return row


def _lock_draft(db: Session, period: CommissionPeriod, user_id: int, actor: str,
                expected_revision: str | None) -> PayrollStatement:
    """仅供旧版零工资和负工资结算使用。"""
    start, end = period.start, period.end
    # 后期已锁只限制旧版个人结算，未占用日期仍可登记、删除工资项目。
    if end > PAYROLL_START_DATE and db.scalar(select(PayrollStatement.id).where(
        PayrollStatement.user_id == user_id, PayrollStatement.month > start,
        PayrollStatement.locked_at.is_not(None),
    ).limit(1)):
        raise Validation("后续月份工资已结算，不能修改本月工资")
    lock_period_orders(db, PAYROLL_START_DATE, end)
    _assert_earlier_statements_settled(db, user_id, period)
    statement = db.scalar(select(PayrollStatement).where(
        PayrollStatement.month == start, PayrollStatement.user_id == user_id,
    ).with_for_update().execution_options(populate_existing=True))
    if statement and statement.locked_at:
        raise Validation("工资已结算")
    view = draft_for_settlement(db, period, user_id, statement)
    if not view["items"]:
        raise Validation("没有可结算的工资")
    row, = view["items"]
    check_revision(expected_revision, row.pop("revision"), "工资明细")
    if row["pending_orders"] or view["unidentified_pending_orders"]:
        raise Validation("存在未配置或待调整的分润，请先处理")
    # 删除或迁走最后一个项目后仍可能保留草稿。零分润订单和奖扣相抵仍需结算。
    if is_empty_salary_draft(row):
        raise Validation("没有可结算的工资")
    if Decimal(row["payable"]) > 0:
        raise Validation("正数工资请先统一核算")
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
    row["status"] = "SETTLED"
    statement.locked_at = now_second()
    statement.snapshot = {**row, "locked_at": statement.locked_at.isoformat()}
    statement.updated_by = actor
    return statement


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


def _assert_earlier_statements_settled(db: Session, user_id: int, period: CommissionPeriod) -> None:
    start, starts = period.start, period.earlier
    _assert_historical_carry_settled(db, user_id, starts[0] if starts else start)
    if not starts:
        return
    statement = PayrollStatement
    # 旧单保留锁薪与结转。草稿只查仍有有效项目的单据，订单和结转由下方独立判断。
    has_items = select(PayrollItem.id).where(
        PayrollItem.statement_id == statement.id, PayrollItem.deleted_at.is_(None),
    ).exists()
    previous = {month: (locked_at, carry) for month, locked_at, carry in db.execute(
        select(statement.month, statement.locked_at, statement.snapshot["next_carry"].as_string())
        .where(statement.user_id == user_id, statement.month.in_(starts),
               or_(statement.locked_at.is_not(None), has_items))
    )}
    periods = shares_by_period(db, starts, start, batch_starts=frozenset(period.calendar.batches))
    carry_due = prior_carry(db, starts[0], user_id).get(user_id, 0) > 0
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
