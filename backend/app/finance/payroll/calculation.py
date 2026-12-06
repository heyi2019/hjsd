"""工资金额、应发与负数结转口径。"""
from dataclasses import dataclass
from decimal import Decimal

from app.core.money import to_money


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
