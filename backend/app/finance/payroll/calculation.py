"""工资金额、负数结转与期次发薪提醒。"""
from calendar import monthrange
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal, localcontext

from app.core.money import ZERO, to_money

PAYROLL_START_DATE = date(2026, 11, 16)


def _first_payday_after(period_end: date, payday: int) -> date:
    """期末当天仍属本期。短月顺延到下月时，重新使用配置的原始日号。"""
    last_day = monthrange(period_end.year, period_end.month)[1]
    candidate = period_end.replace(day=min(payday, last_day))
    if candidate > period_end:
        return candidate
    next_month = period_end.replace(day=last_day) + timedelta(days=1)
    return next_month.replace(day=min(payday, monthrange(next_month.year, next_month.month)[1]))


def payroll_summary(items: list[dict], period_end: date, *, payday: int | None, today: date) -> dict:
    """仅汇总真实工资行，历史期次按包含在期次内的最后一天判断。"""
    totals = {field: sum((to_money(row[field]) for row in items), ZERO)
              for field in ("payable", "paid", "remaining")}
    due = (
        payday is not None and today > period_end
        and today >= _first_payday_after(period_end, payday)
        and any(row["status"] not in {"PAID", "SETTLED", "OVERPAID"} for row in items)
    )
    return {**totals, "payday": payday, "is_historical": period_end < PAYROLL_START_DATE, "payment_due": due}


@dataclass(frozen=True)
class PayrollAmounts:
    result: Decimal
    payable: Decimal
    next_carry: Decimal


def calculate_payroll(*, profit: Decimal, bonus: Decimal, deduction: Decimal,
                      carry: Decimal) -> PayrollAmounts:
    bonus, deduction, carry = map(to_money, (bonus, deduction, carry))
    if min(bonus, deduction, carry) < 0:
        raise ValueError("奖金、扣款和结转余额不能为负数")
    result = to_money(to_money(profit) + bonus - deduction - carry)
    zero = Decimal("0.00")
    return PayrollAmounts(result=result, payable=max(result, zero), next_carry=max(-result, zero))


def snapshot_deduction(snapshot: dict) -> Decimal:
    """历史调整额抵减扣款，读取与续发按同一净额计算。"""
    return Decimal(snapshot["deduction"]) - Decimal(snapshot.get("deduction_adjustment", "0"))


def payment_deduction(snapshot: dict, *, paid: Decimal, credited: Decimal, amount: Decimal) -> Decimal:
    """按累计实发分摊扣款，再扣除已入账部分，避免分次取整产生尾差。"""
    if snapshot.get("deduction_income_policy") != "proportional":
        return ZERO
    payable = Decimal(snapshot["payable"])
    total = max(-payable, snapshot_deduction(snapshot))
    with localcontext() as context:
        context.prec = 50
        deduction = to_money(total * (paid + amount) / payable) - credited
    return max(ZERO if total >= 0 else -amount, deduction)
