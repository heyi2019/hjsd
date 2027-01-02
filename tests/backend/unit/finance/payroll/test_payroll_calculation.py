"""PAYROLL-01 工资金额、负数结转与期次发薪提醒。"""
from datetime import date
from decimal import Decimal

import pytest

from app.finance.payroll.calculation import calculate_payroll, payroll_summary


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
    from app.shared.business_period import period_for_date
    actual = period_for_date(date.fromisoformat(day), 16, [(date.fromisoformat(effective), start_day)])
    assert tuple(value.isoformat() for value in actual) == expected


def test_payroll_reminder_uses_month_end_and_only_finished_periods_with_outstanding_work():
    end = date(2027, 2, 15)
    last_day = date(2027, 2, 28)
    items = [
        {"payable": "100.03", "paid": "0.00", "remaining": "100.03", "status": "DRAFT"},
        {"payable": "20.01", "paid": "20.01", "remaining": "0.00", "status": "PAID"},
    ]
    summary = payroll_summary(items, end, payday=31, today=last_day)
    assert summary == {"payable": Decimal("120.04"), "paid": Decimal("20.01"), "remaining": Decimal("100.03"),
                       "payday": 31, "is_historical": False, "payment_due": True}
    assert not payroll_summary(items, end, payday=31, today=date(2027, 2, 27))["payment_due"]
    assert not payroll_summary(items, last_day, payday=1, today=last_day)["payment_due"]
    assert not payroll_summary(items, date(9999, 12, 15), payday=1, today=last_day)["payment_due"]
    assert not payroll_summary(items[1:], end, payday=31, today=last_day)["payment_due"]


@pytest.mark.parametrize(("period_end", "payday", "today", "due"), [
    ("2026-11-15", 10, "2026-11-16", False),
    ("2026-11-15", 10, "2026-12-09", False),
    ("2026-11-15", 10, "2026-12-10", True),
    ("2026-11-15", 20, "2026-11-20", True),
    ("2026-11-15", 20, "2027-01-01", True),
    ("2026-12-15", 15, "2026-12-31", False),
    ("2026-12-15", 15, "2027-01-15", True),
    ("2027-02-28", 31, "2027-03-30", False),
    ("2027-02-28", 31, "2027-03-31", True),
    ("2028-01-31", 31, "2028-02-28", False),
    ("2028-01-31", 31, "2028-02-29", True),
    ("2028-01-31", 31, "2028-03-01", True),
    ("2026-11-15", None, "2027-01-01", False),
])
def test_payment_due_starts_on_first_payday_after_period_and_persists(period_end, payday, today, due):
    items = [{"payable": "100.00", "paid": "40.00", "remaining": "60.00", "status": "PARTIAL"}]
    summary = payroll_summary(items, date.fromisoformat(period_end), payday=payday, today=date.fromisoformat(today))
    assert summary["payment_due"] is due
    assert summary["remaining"] == Decimal("60.00")


def test_zero_payroll_reminder_stops_after_settlement():
    items = [{"payable": "0.00", "paid": "0.00", "remaining": "0.00", "status": "DRAFT"}]
    end = date(2026, 11, 15)
    today = date(2026, 12, 1)
    assert payroll_summary(items, end, payday=20, today=today)["payment_due"]
    items[0]["status"] = "SETTLED"
    assert not payroll_summary(items, end, payday=20, today=today)["payment_due"]
    assert not payroll_summary([], end, payday=20, today=today)["payment_due"]

def test_reversed_payroll_keeps_signed_paid_and_separate_overpayment():
    """负数实发增加待发，超发余额不抵减其他员工待发。"""
    from app.finance.payroll.snapshots import locked_row

    snapshot = {"payable": "900.00", "result": "900.00", "deduction": "0.00"}
    negative = locked_row(snapshot, Decimal("-25.00"))
    overpaid = locked_row(snapshot, Decimal("950.00"))
    assert (negative["paid"], negative["remaining"], negative["status"]) == ("-25.00", "925.00", "UNPAID")
    assert (overpaid["remaining"], overpaid["overpaid"], overpaid["status"]) == ("0.00", "50.00", "OVERPAID")
    end = date(2026, 12, 15)
    today = date(2026, 12, 20)
    assert payroll_summary([negative, overpaid], end, payday=20, today=today)["remaining"] == Decimal("925.00")
    assert not payroll_summary([overpaid], end, payday=20, today=today)["payment_due"]
