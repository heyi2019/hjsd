"""PAYROLL-02 期初工资余额。"""
from datetime import date
from decimal import Decimal
from app.business.orders.creation.create import create_order
from app.finance.payroll.batches import calculate_batch
from app.finance.payroll.reading import period_commissions
from integration.finance.payroll.payroll_fixtures import _confirm_salary, _dated_salary_item, _first_salary_studio


def test_first_salary_report_uses_earliest_order(seeded_db):
    """手选完整首期后，按实际起点发放并在报表展示完整范围。"""
    from app.core.security import CurrentUser
    from app.finance.cashflow.reads.studio_reporting import studio_payroll_payments
    from app.finance.payroll.disbursement import pay

    db = seeded_db
    day = date(2026, 6, 10)
    create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest")
    month = "2026-07-16"
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, month)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, month)
    row, = _confirm_salary(db, day.isoformat(), date(2026, 8, 15))["items"]
    assert Decimal(row["payable"]) == 150
    assert row["period_start"] == day.isoformat()
    assert {item["recognized_on"] for item in row["items"]} == {"2026-06-18", "2026-08-01"}
    from app.finance.payroll.reading import period_commissions
    revision = period_commissions(db, day.isoformat())["items"][0]["revision"]
    pay(db, expected_revision=revision, month=day.isoformat(), user_id=1, pool_id=1, occurred_on=date(2026, 8, 22), amount=Decimal(150),
        actor="pytest", user=CurrentUser.build(id=1, username="admin", roles=["ADMIN"]), note=None)
    payment, = studio_payroll_payments(db, occurred_from=None, occurred_to=None, user=None)
    assert (payment["period_start"], payment["period_end"]) == (day, date(2026, 8, 15))


def test_first_salary_accepts_early_item_before_any_statement(seeded_db):
    """首笔项目可以直接登记开业日奖金，不依赖七月工资草稿。"""
    db = seeded_db
    key = _first_salary_studio(db)
    assert period_commissions(db, key)["accounting_start"] == "2026-06-10"
    _dated_salary_item(db, "BONUS", "2026-06-10", 50, key)
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 8, 15))["total"]) == 50


def test_first_salary_split_keeps_unselected_items(seeded_db):
    """按核算日拆分首期，早段和尾段项目可分别核算一次。"""
    from app.finance.payroll.periods import occupied_dates

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    _dated_salary_item(db, "BONUS", "2026-07-03", 10, key)
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 6, 30))["total"]) == 50
    assert Decimal(_confirm_salary(db, "2026-07-01", date(2026, 8, 15))["total"]) == 110
    assert [row["start"] for row in occupied_dates(db)] == [date(2026, 6, 10), date(2026, 7, 1)]


def test_first_salary_lock_cannot_shrink_or_expand(seeded_db):
    """锁定首期后，其他月份入口不能重复登记，新增更早订单不改变已核算范围。"""
    import pytest
    from app.core.errors import Validation
    from app.finance.payroll.periods import occupied_dates

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    _confirm_salary(db, "2026-06-10", date(2026, 8, 15))
    original = occupied_dates(db)
    with pytest.raises(Validation, match="已统一核算"):
        _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-10")
    with pytest.raises(Validation, match="有效的工资月份起始日期"):
        _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-16")
    create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                 trade_date=date(2026, 5, 10), actor="pytest")
    _dated_salary_item(db, "BONUS", "2026-05-20", 10, "2026-05-16")
    assert occupied_dates(db) == original
    with pytest.raises(Validation, match="已核算"):
        calculate_batch(db, date(2026, 6, 16), date(2026, 7, 15))
    assert Decimal(_confirm_salary(db, "2026-05-16", date(2026, 6, 9))["total"]) == 10
    assert occupied_dates(db)[-1] == original[0]


def test_first_salary_middle_then_tail_keeps_early_gap(seeded_db):
    """先算首期中段再算尾段，开业日到中段之前的奖金仍能独立补算。"""
    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-12", 30, key)
    _dated_salary_item(db, "BONUS", "2026-06-25", 40, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 50, key)
    for start, end, amount in [("2026-06-20", date(2026, 6, 30), 40),
                               (key, date(2026, 8, 15), 50),
                               ("2026-06-10", date(2026, 6, 19), 30)]:
        assert Decimal(_confirm_salary(db, start, end)["total"]) == amount


def test_first_salary_split_details_match_batch_across_drafts(seeded_db):
    """首期拆段后，按核算日跨草稿汇总，全员摘要、个人明细和统一核算一致。"""
    from app.finance.payroll.reading import payroll_overview

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _confirm_salary(db, "2026-06-10", date(2026, 6, 30))
    _dated_salary_item(db, "BONUS", "2026-07-03", 10, "2026-07-01")
    summary = payroll_overview(db, key, summary_only=True)
    assert Decimal(summary["summary"]["payable"]) == 110
    for employee in (None, 1):
        row, = period_commissions(db, key, employee_id=employee)["items"]
        assert Decimal(row["payable"]) == 110
        assert row["period_start"] == "2026-07-01"
        assert {entry["recognized_on"] for entry in row["items"]} == {"2026-07-03", "2026-08-01"}
    assert Decimal(_confirm_salary(db, "2026-07-01", date(2026, 8, 15))["total"]) == 110
    assert Decimal(period_commissions(db, "2026-07-01")["items"][0]["payable"]) == 110


def test_positive_first_salary_does_not_block_later_batch(seeded_db):
    """首期跨月扣款和奖金合计为正时，允许先核算后期，不重复扣款。"""
    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "DEDUCTION", "2026-06-18", 30, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _dated_salary_item(db, "BONUS", "2026-08-20", 80, "2026-08-16")
    assert Decimal(calculate_batch(db, date(2026, 6, 10), date(2026, 8, 15))["total"]) == 70
    assert Decimal(_confirm_salary(db, "2026-08-16", date(2026, 9, 15))["total"]) == 80
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 8, 15))["total"]) == 70


def test_first_salary_debt_does_not_cross_closed_gap(seeded_db):
    """已锁中段隔开的早段负工资不能用尾段奖金抵消。"""
    import pytest
    from app.core.errors import Validation

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-25", 40, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _confirm_salary(db, "2026-06-20", date(2026, 6, 30))
    _dated_salary_item(db, "DEDUCTION", "2026-06-18", 30, "2026-06-16")
    _dated_salary_item(db, "BONUS", "2026-08-20", 80, "2026-08-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 8, 16), date(2026, 9, 15))


def test_first_salary_debt_stays_with_employee_across_drafts(seeded_db):
    """分段草稿员工可独立查看，其他员工的奖金不能掩盖首期欠款。"""
    import pytest
    from app.core.errors import Validation
    from app.finance.payroll.items import add_item

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    bonus = _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _confirm_salary(db, "2026-06-10", date(2026, 6, 30))
    _dated_salary_item(db, "DEDUCTION", "2026-07-03", 130, "2026-07-01")
    add_item(db, month="2026-07-01", user_id=2, project_id=bonus.project_id, amount=Decimal(80),
             recognized_on=date(2026, 7, 4), note=None, actor="pytest")
    row, = period_commissions(db, key, employee_id=2)["items"]
    assert (row["user_id"], Decimal(row["payable"])) == (2, 80)
    _dated_salary_item(db, "BONUS", "2026-08-20", 80, "2026-08-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 8, 16), date(2026, 9, 15))
    rows = _confirm_salary(db, "2026-07-01", date(2026, 8, 15))["items"]
    assert {r["user_id"]: Decimal(r["result"]) for r in rows} == {1: -30, 2: 80}
    assert Decimal(_confirm_salary(db, "2026-08-16", date(2026, 9, 15))["total"]) == 50


def test_first_salary_tail_keeps_existing_early_drafts(seeded_db):
    """先算八月尾段不重建六月已有草稿，再补算早段时两张草稿各计一次。"""
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    db = seeded_db
    key = _first_salary_studio(db)
    early = _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    extra = _dated_salary_item(db, "BONUS", "2026-06-19", 10, "2026-06-16")
    _dated_salary_item(db, "BONUS", "2026-08-03", 100, key)
    original = early.statement_id, extra.statement_id

    def profits():
        return [(r["month"], r["net_profit"]) for r in monthly_pnl_report(db, group_by_day=True)["items"]]

    before = profits()
    assert Decimal(_confirm_salary(db, "2026-08-01", date(2026, 8, 15))["total"]) == 100
    assert (early.statement_id, extra.statement_id) == original
    row, = _confirm_salary(db, "2026-06-10", date(2026, 7, 31))["items"]
    assert Decimal(row["payable"]) == 60
    assert {entry["id"] for entry in row["items"]} == {early.id, extra.id}
    assert profits() == before


def test_first_salary_early_gap_nets_across_legacy_months(seeded_db):
    """中段锁定前的连续空档跨过旧月份边界，正余额允许先核算尾段。"""
    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-26", 40, key)
    _confirm_salary(db, "2026-06-25", date(2026, 6, 30))
    _dated_salary_item(db, "DEDUCTION", "2026-06-12", 30, "2026-05-16")
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-16")
    _dated_salary_item(db, "BONUS", "2026-08-03", 100, key)
    assert Decimal(calculate_batch(db, date(2026, 6, 10), date(2026, 6, 24))["total"]) == 20
    assert Decimal(_confirm_salary(db, "2026-07-01", date(2026, 8, 15))["total"]) == 100
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 6, 24))["total"]) == 20


def test_manual_batch_on_first_legacy_key_uses_only_selected_dates(seeded_db, seeded_client, headers):
    """手选七月十六日不扩展到开业日，前后项目可各自补算，不重复占用日期。"""
    db = seeded_db
    key = _first_salary_studio(db)
    for day, amount in [("2026-06-18", 50), ("2026-07-16", 60), ("2026-07-31", 40), ("2026-08-01", 20)]:
        _dated_salary_item(db, "BONUS", day, amount, key)
    path = "/api/payroll/batches"
    dates = {"start": key, "end": "2026-07-31"}
    preview = seeded_client.get(path + "/preview", headers=headers, params=dates)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    assert Decimal(data["total"]) == 100
    row, = data["items"]
    assert (row["period_start"], row["period_end"]) == (key, dates["end"])
    assert {i["recognized_on"] for i in row["items"]} == {key, dates["end"]}
    payload = {**dates, "revision": data["revision"]}
    result = seeded_client.post(path, headers=headers, json=payload)
    assert result.status_code == 200 and result.json() == dates
    assert seeded_client.get(path, headers=headers).json() == [{**dates, "key": key}]
    assert seeded_client.post(path, headers=headers, json=payload).status_code == 422
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 7, 15))["total"]) == 50
    assert Decimal(_confirm_salary(db, "2026-08-01", date(2026, 8, 15))["total"]) == 20
    locked = period_commissions(db, key)
    assert locked["accounting_start"] == key
    assert Decimal(locked["items"][0]["payable"]) == 100


def test_legacy_first_batch_preserves_frozen_opening_date(seeded_db):
    """历史批次保留旧键和已冻结的开业日起点，不按新手选规则重算。"""
    import pytest
    from app.core.errors import Validation
    from app.core.time import now_second
    from app.domain.payroll import PayrollStatement
    from app.finance.payroll.periods import occupied_dates

    db = seeded_db
    key = date.fromisoformat(_first_salary_studio(db))
    db.add(PayrollStatement(month=key, user_id=1, locked_at=now_second(), created_by="pytest", updated_by="pytest",
                            snapshot={"batch_start": "2026-06-10", "batch_end": "2026-08-15"}))
    db.flush()
    assert occupied_dates(db) == [{"key": key, "start": date(2026, 6, 10), "end": date(2026, 8, 15)}]
    with pytest.raises(Validation, match="已核算"):
        _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-16")


def test_first_salary_remaining_range_has_one_display_period(seeded_db):
    """首期前段已核算后，剩余日期查询和上月导航不重复展示奖扣。"""
    from app.finance.payroll.periods import payroll_period
    db = seeded_db
    key = _first_salary_studio(db)
    for day, amount in [("2026-06-18", 50), ("2026-07-03", 80), ("2026-08-01", 100)]:
        _dated_salary_item(db, "BONUS", day, amount, key)
    _confirm_salary(db, "2026-06-10", date(2026, 6, 30))
    assert period_commissions(db, "2026-07-01") == period_commissions(db, key)
    assert payroll_period(db, date.fromisoformat(key), previous=True) == (date(2026, 6, 10), date(2026, 6, 30))
