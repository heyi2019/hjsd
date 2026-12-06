"""PAYROLL-01 工资净额和负数结转的金额契约。"""
from decimal import Decimal
import pytest

from app.finance.payroll.calculation import calculate_payroll

@pytest.mark.parametrize(
    ("profit", "bonus", "deduction", "carry", "result", "payable", "next_carry"),
    [
        ("5000", "500", "200", "300", "5000.00", "5000.00", "0.00"),
        ("-400", "100", "200", "300", "-800.00", "0.00", "800.00"),
        ("-100", "100", "0", "0", "0.00", "0.00", "0.00"),
    ],
)
def test_payroll_result_and_negative_carry(profit, bonus, deduction, carry, result, payable, next_carry):
    actual = calculate_payroll(
        profit=Decimal(profit), bonus=Decimal(bonus), deduction=Decimal(deduction),
        carry=Decimal(carry),
    )
    assert actual.result == Decimal(result)
    assert actual.payable == Decimal(payable)
    assert actual.next_carry == Decimal(next_carry)


@pytest.mark.parametrize("field", ["bonus", "deduction", "carry"])
def test_payroll_rejects_negative_bonus_deduction_and_carry(field):
    values = dict(profit=Decimal("0"), bonus=Decimal("0"), deduction=Decimal("0"), carry=Decimal("0"))
    values[field] = Decimal("-1")
    with pytest.raises(ValueError):
        calculate_payroll(**values)


@pytest.mark.parametrize(("day", "effective", "start_day", "expected"), [
    ("2026-11-15", "2026-11-16", 1, ("2026-10-16", "2026-11-15")),
    ("2026-11-16", "2026-11-16", 1, ("2026-11-16", "2026-11-30")),
    ("2026-12-01", "2026-11-16", 1, ("2026-12-01", "2026-12-31")),
    ("2026-11-19", "2026-11-16", 20, ("2026-11-16", "2026-11-19")),
    ("2026-11-20", "2026-11-16", 20, ("2026-11-20", "2026-12-19")),
])
def test_payroll_period_change_bridges_without_overlaps(day, effective, start_day, expected):
    from datetime import date
    from app.finance.payroll.periods import period_for_date
    actual = period_for_date(date.fromisoformat(day), 16, [(date.fromisoformat(effective), start_day)])
    assert tuple(value.isoformat() for value in actual) == expected
