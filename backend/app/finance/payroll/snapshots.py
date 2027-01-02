"""从已锁工资快照读取结转和余额，统一摘要、明细与续发的版本计算。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import Date, Numeric, cast, func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.core.money import ZERO, to_money
from app.core.write_revision import write_revision
from app.domain.payroll import PayrollOrderLock, PayrollStatement
from app.shared.orders.order_filters import order_id_in

from .calculation import snapshot_deduction
from .periods import CommissionPeriod


def latest_locked_statements(session: Session, employee_id: int | None = None):
    """每人最近锁薪月份和该期结转额，顺延与结转复用同一行。"""
    statement = PayrollStatement
    # 补算与原期按同一结转起点汇总。下一期锁定后，只读新一期的剩余欠款。
    target = func.coalesce(cast(statement.snapshot["carry_after"].as_string(), Date), statement.month)
    amount = func.sum(cast(statement.snapshot["next_carry"].as_string(), Numeric))
    latest = select(statement.user_id, target, amount).where(
        statement.locked_at.is_not(None),
    ).group_by(statement.user_id, target).ext(distinct_on(statement.user_id)).order_by(statement.user_id, target.desc())
    if employee_id is not None:
        latest = latest.where(statement.user_id == employee_id)
    return session.execute(latest).all()


def prior_carry(session: Session, start: date, employee_id: int | None = None, *, latest=None) -> dict[int, Decimal]:
    """只向最近锁定期之后结转。倒序补发时，后期快照已承接当时的欠款。"""
    rows = latest if latest is not None else latest_locked_statements(session, employee_id)
    return {uid: Decimal(amount or "0") for uid, month, amount in rows if month < start}


def locked_row(snapshot: dict, paid: Decimal) -> dict:
    payable = Decimal(snapshot["payable"])
    remaining = max(ZERO, payable - paid)
    overpaid = max(ZERO, paid - payable)
    if overpaid:
        status = "OVERPAID"
    elif remaining == 0:
        status = "SETTLED" if payable == 0 else "PAID"
    else:
        status = "PARTIAL" if paid > 0 else "UNPAID"
    gross = Decimal(snapshot["result"]) + snapshot_deduction(snapshot)
    saved = {key: value for key, value in snapshot.items()
             if key not in {"carry_after", "adjustment", "deduction_adjustment", "adjustments", "pending_adjustments"}}
    return {**saved, "gross": str(max(ZERO, gross)), "paid": str(paid), "remaining": str(remaining), "overpaid": str(overpaid), "status": status}


def apply_revision(period: str, row: dict, directions: dict[int, str], *,
                   credited: Decimal | None = None) -> None:
    # 旧工资单从订单锁补齐整单盈亏方向，不改写历史快照。账户权限和摘要裁剪不影响版本。
    row["orders"] = [
        {**detail, "direction": directions.get(detail["order_id"], detail.get("direction"))}
        for detail in row.get("orders", [])
    ]
    values = {key: value for key, value in row.items() if key not in {"payments", "revision", "user_name"}}
    if credited is not None:
        values["credited_deduction"] = str(to_money(credited))
    row["revision"] = write_revision(period, values)


def locked_directions(session: Session, period: CommissionPeriod, snapshots) -> dict[int, str]:
    """详情与续发均以锁薪当时的整单利润确定方向，兼容未存方向的旧快照。"""
    ids = {detail["order_id"] for snapshot in snapshots for detail in snapshot.get("orders", [])
           if not detail.get("direction")}
    if not ids:
        return {}
    lock = PayrollOrderLock
    return {oid: "LOSS" if Decimal(profit) < 0 else "PROFIT" for oid, profit in session.execute(
        select(lock.order_id, lock.snapshot["profit"].as_string())
        .where(lock.month == period.start, order_id_in(lock.order_id, ids))
    )}


def locked_payment_revision(session: Session, period: CommissionPeriod, snapshot: dict,
                            paid: Decimal, credited: Decimal) -> str:
    row = locked_row(snapshot, paid)
    apply_revision(period.key, row, locked_directions(session, period, [snapshot]), credited=credited)
    return row["revision"]
