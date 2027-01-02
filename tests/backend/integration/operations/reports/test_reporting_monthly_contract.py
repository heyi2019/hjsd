"""REPORT-01 报表功能契约：月度损益、分润对账、业务损益 与订单利润口径。"""

from __future__ import annotations

from integration.operations.reports.report_data import report_order as _order, direct_cost as _direct_cost, pool1_user as _pool1_user
from integration.shared.deposit_test_data import deposit_counterparty

import csv

import io

from datetime import date, datetime

from decimal import Decimal


from uuid import uuid4

import pytest

from sqlalchemy import select

from app.business.inventory.account_create import create_account

from app.core.errors import Validation


from app.core.security import CurrentUser


from app.domain.foundation import Pool


from app.finance.cashflow.writes.create import create_cashflow

from integration.shared.historical_reversal import historical_reversal as reverse_cashflow

from app.finance.deposits.lifecycle import lose_deposit

from app.finance.deposits.writes import create_deposit

from app.business.orders.creation.create import create_order

from app.business.orders.event_processing.events import post_event

from app.business.profit_allocation import write as policy_allocations

from app.operations.reports.profit import order_profit_detail

from app.operations.reports.monthly_pnl import monthly_pnl_report


from app.operations.reports.business_pnl import business_pnl_report

from app.shared.orders.order_amounts import order_amounts

D = date(2026, 10, 4)        # 主测试日（与 m4 一致）

EARLY = date(2026, 9, 15)    # 月初侧样本（用于 from 过滤）

MID_GATE = date(2026, 10, 1)  # 月份闸门


def _month_item(data: dict, month: str) -> dict:
    matched = [item for item in data["items"] if item["month"] == month]
    assert matched, f"月份 {month} 不在报表中: {[i['month'] for i in data['items']]}"
    return matched[0]

def _commission_details(data: dict) -> list[dict]:
    return [
        detail
        for order in data["order_groups"]
        for detail in order["orders"]
    ]


def _set_equal_allocations(seeded_db, order) -> None:
    profit = order_amounts(seeded_db, order.id)["PROFIT"]
    company_rate = Decimal("50") if profit < 0 else Decimal("40")
    person_rate = (Decimal("100") - company_rate) / 2
    policy_allocations.set_allocations(seeded_db, order.id, items=[
        {"user_id": 7, "role": "OWNER", "allocation_rate": person_rate},
        {"user_id": 8, "role": "OWNER", "allocation_rate": person_rate},
        {"user_id": None, "role": "OWNER", "allocation_rate": company_rate},
    ], actor="pytest")

from app.finance.rebates.rebate_create import create_rebate  # noqa: E402


def test_monthly_pool_scope_and_date_window_filters(seeded_db):
    """池作用域用户：返点/运营费只认授权池，且发生日窗口外的行被跳过。"""
    user = _pool1_user(seeded_db)
    account_id = create_account(
        seeded_db,
        game_account=f"r2-scope-{uuid4().hex[:8]}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    ).id
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest",
        account_id=account_id,
    )
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [user.id]}
    seeded_db.flush()
    late = date(2026, 11, 20)
    # 窗口 [2026-10-01, 2026-10-31] 两侧各一笔返点：早于 from / 晚于 to
    create_rebate(
        seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY",
        amount=Decimal("30"), collected_on=EARLY, actor="pytest",
    )
    create_rebate(
        seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY",
        amount=Decimal("40"), collected_on=late, actor="pytest",
    )
    # 运营费用：池1窗口内 + 池2（无授权） + 池1窗口外两侧
    for occurred_on, pool_id, amount in (
        (D, 1, Decimal("10")),
        (D, 2, Decimal("99")),
        (EARLY, 1, Decimal("5")),
        (late, 1, Decimal("7")),
    ):
        create_cashflow(
            seeded_db, pool_id=pool_id, occurred_on=occurred_on,
            direction="OUT", accounting_attribute="OPERATING_EXPENSE", category="OFFICE",
            amount=amount, actor="pytest",
        )
    data = monthly_pnl_report(
        seeded_db, from_date=date(2026, 10, 1), to_date=date(2026, 10, 31),
        user=user,
    )
    oct_item = _month_item(data, "2026-10")
    assert oct_item["operating_expense"] == Decimal("10")
    # 窗口外返点不进「其中返点」：仅窗口内（无）→ 2026-10 该列为 0
    assert oct_item["rebate_income"] == Decimal("0")

class TestMonthlyPnl:
    def test_original_order_edit_refreshes_monthly_expense_detail_and_export(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db)
        buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=D, actor="pytest")
        seeded_db.commit()
        period = {"from": D.isoformat(), "to": D.isoformat()}
        for cost in ("100.00", "120.00"):
            if cost == "120.00":
                edit = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
                    "events": [{"id": buy.id, "expected_amount": "100", "amount": cost}],
                })
                assert edit.status_code == 200, edit.text
            def fetch(path, **params):
                response = seeded_client.get(f"/api/reports/{path}", headers=headers, params={**period, **params})
                assert response.status_code == 200, response.text
                return response
            month = fetch("monthly-pnl").json()["items"][0]
            detail = fetch("monthly-details", metric="recognized_expense").json()
            exported = next(csv.DictReader(io.StringIO(fetch("monthly-pnl/export.csv").text.lstrip("\ufeff"))))
            assert cost == month["recognized_expense"] == detail["total"] == exported["核算支出"]
            assert sum(Decimal(item["amount"]) for item in detail["items"]) == Decimal(cost)
            assert Decimal(month["order_profit"]) == Decimal(exported["订单利润"]) == 160 - Decimal(cost)

    def test_studio_income_and_cost_are_included_once_and_cross_period_reversals_follow_their_dates(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=D, actor="pytest")
        pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
        income = create_cashflow(seeded_db, pool_id=pool.id, occurred_on=D, direction="IN", ledger_type="STUDIO",
            accounting_attribute="SELF_REVENUE", category="OTHER", amount="20", actor="pytest")
        expense = create_cashflow(seeded_db, pool_id=pool.id, occurred_on=D, direction="OUT", ledger_type="STUDIO",
            accounting_attribute="OPERATING_EXPENSE", category="RENT", amount="30", actor="pytest")
        later = date(2026, 11, 2)
        reverse_cashflow(seeded_db, income.id, reversed_on=later, actor="pytest", reason="修正")
        reverse_cashflow(seeded_db, expense.id, reversed_on=later, actor="pytest", reason="修正")

        october = _month_item(monthly_pnl_report(seeded_db, from_date=D, to_date=D), "2026-10")
        assert october["sales_income"] == Decimal("160.00")
        assert october["studio_other_income"] == Decimal("20.00")
        assert october["cost"] == Decimal("100.00")
        assert october["operating_expense"] == Decimal("30.00")
        assert october["operating_profit"] == Decimal("50.00")
        assert october["net_profit"] == Decimal("50.00")
        assert october["studio_net"] == 10 and october["order_net_profit"] == 60
        assert (october["recognized_income"], october["recognized_expense"]) == (Decimal("180.00"), Decimal("130.00"))

        november = _month_item(monthly_pnl_report(seeded_db, from_date=later, to_date=later), "2026-11")
        assert november["studio_other_income"] == Decimal("-20.00")
        assert november["operating_expense"] == Decimal("-30.00")
        assert november["operating_profit"] == Decimal("10.00")
        assert november["net_profit"] == Decimal("10.00")
        assert november["studio_net"] == -10
        assert (november["recognized_income"], november["recognized_expense"]) == (Decimal("-20.00"), Decimal("-30.00"))

        for day, month in ((D, october), (later, november)):
            for metric in ("recognized_expense", "studio_other_income", "studio_expense"):
                details = seeded_client.get("/api/reports/monthly-details", headers=headers,
                                            params={"from": day, "to": day, "metric": metric})
                assert details.status_code == 200, details.text
                assert Decimal(details.json()["total"]) == month[metric]
                assert sum(Decimal(item["amount"]) for item in details.json()["items"]) == month[metric]

        for day, income, cost, profit in (
            (D, "20.00", "30.00", "50.00"),
            (later, "-20.00", "-30.00", "10.00"),
        ):
            summary = seeded_client.get(
                "/api/reports/data-center",
                params={"from": day.isoformat(), "to": day.isoformat()},
                headers=headers,
            )
            assert summary.status_code == 200, summary.text
            assert summary.json()["studio_other_income"] == income
            assert summary.json()["studio_cost"] == cost
            assert summary.json()["profit"] == profit

        interval = {"from": D.isoformat(), "to": later.isoformat()}
        overview = seeded_client.get("/api/reports/data-center", params=interval, headers=headers)
        monthly = seeded_client.get("/api/reports/monthly-pnl", params=interval, headers=headers)
        assert overview.status_code == monthly.status_code == 200
        assert [row["month"] for row in monthly.json()["items"]] == ["2026-10", "2026-11"]
        costs = seeded_client.get("/api/reports/monthly-details", params={**interval, "metric": "sold_cost"}, headers=headers)
        assert costs.status_code == 200, costs.text
        assert [item["number"] for item in costs.json()["items"]] == [order.order_no]
        assert Decimal(costs.json()["total"]) == Decimal(overview.json()["sold_cost"])
        for field in ("net_profit", "recognized_income", "recognized_expense"):
            total = sum(Decimal(row[field]) for row in monthly.json()["items"])
            assert total == Decimal(monthly.json()["total"][field]) == Decimal(overview.json()[field])

        params = {"from": D.isoformat(), "to": D.isoformat()}
        api = seeded_client.get("/api/reports/monthly-pnl", params=params, headers=headers)
        assert api.status_code == 200, api.text
        assert api.json()["items"][0]["studio_other_income"] == "20.00"
        exported = seeded_client.get("/api/reports/monthly-pnl/export.csv", params=params, headers=headers)
        assert exported.status_code == 200, exported.text
        exported_rows = list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))
        assert exported_rows[0]["工作室收入"] == "20.00"
        assert exported_rows[0]["经营利润"] == "50.00"
        assert Decimal(exported_rows[0]["当期净利润"]) == (
            Decimal(exported_rows[0]["核算收入"]) - Decimal(exported_rows[0]["核算支出"])
        )

    @pytest.mark.parametrize("ledger_type", ["BUSINESS", "STUDIO"])
    def test_deposit_loss_does_not_increase_operating_expense(self, seeded_db, ledger_type):
        pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
        assert pool is not None
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"), paid_on=D,
            ledger_type=ledger_type, actor="pytest",
        )
        lose_deposit(
            seeded_db, deposit.id, amount=Decimal("50"), lost_on=D,
            category="OPERATING_COST", reason="押金部分损失", actor="pytest",
        )
        create_cashflow(
            seeded_db, pool_id=pool.id, occurred_on=D, direction="OUT",
            ledger_type="STUDIO", accounting_attribute="OPERATING_EXPENSE",
            category="RENT", amount=Decimal("25"), actor="pytest",
        )

        month = _month_item(monthly_pnl_report(seeded_db, from_date=D, to_date=D), "2026-10")
        assert month["operating_expense"] == Decimal("25.00")
        assert month["operating_profit"] == Decimal("-25.00")

    def test_rejects_reversed_date_range(self, seeded_db):
        with pytest.raises(Validation, match="开始日期不能晚于结束日期"):
            monthly_pnl_report(
                seeded_db,
                from_date=date(2026, 10, 31),
                to_date=date(2026, 10, 1),
            )

    def test_sell_revenue_and_sale_date_filters(self, seeded_db):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="pytest",
        )
        _direct_cost(seeded_db, order.id, "200.00", EARLY)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="pytest",
        )

        full = monthly_pnl_report(seeded_db)
        oct_item = _month_item(full, "2026-10")
        assert oct_item["sales_income"] == 1300
        assert oct_item["cost"] == 1200
        assert not any(item["month"] == "2026-09" for item in full["items"])

        # 按售出日期筛选时，早于售出的成本仍归该订单售出月份。
        gated = monthly_pnl_report(seeded_db, from_date=MID_GATE)
        assert [i["month"] for i in gated["items"]] == ["2026-10"]
        assert gated["total"]["sales_income"] == 1300
        assert gated["total"]["operating_profit"] == 100
        early_only = monthly_pnl_report(
            seeded_db, to_date=date(2026, 9, 30)
        )
        assert early_only["items"] == []

    def test_cancelled_sell_is_reversed_in_reports(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db)
        post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount="500.00",
            occurred_on=D,
            actor="pytest",
        )
        sell, _ = post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="SELL",
            amount="800.00",
            occurred_on=D,
            actor="pytest",
        )
        post_event(
            seeded_db,
            order.id,
            event_type="CANCEL",
            amount="800.00",
            occurred_on=date(2026, 11, 2),
            actor="pytest",
            offset_event_id=sell.id,
            reason="售出撤销",
        )

        from app.operations.data_center import data_center_summary

        assert order_profit_detail(seeded_db)["items"] == []
        assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == 0
        assert business_pnl_report(seeded_db)["total"]["main_profit"] == 0
        summary = data_center_summary(seeded_db)
        assert summary["account_sale_profit"] == 0
        assert summary["in_transit_cost"] == 500
        assert summary["sold_cost"] == 0

        resale_day = date(2026, 12, 2)
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="900.00",
                   occurred_on=resale_day, actor="pytest")
        monthly = monthly_pnl_report(seeded_db)
        assert [item["month"] for item in monthly["items"]] == ["2026-12"]
        assert monthly["total"]["operating_profit"] == 400
        detail, = order_profit_detail(seeded_db)["items"]
        assert detail["sale_date"] == resale_day.isoformat()
        assert (detail["income"], detail["cost"], detail["net_profit"]) == (1700, 1300, 400)
        summary = data_center_summary(seeded_db)
        assert summary["in_transit_cost"] == 0
        assert summary["sold_cost"] == 500

        for day, expected in ((D, "0.00"), (resale_day, "400.00")):
            response = seeded_client.get(
                "/api/reports/data-center",
                params={"from": day.isoformat(), "to": day.isoformat()},
                headers=headers,
            )
            assert response.status_code == 200, response.text
            assert response.json()["account_sale_profit"] == expected

        from app.domain.trade_models.account import Account
        seeded_db.get(Account, order.account_id).cost_amount = Decimal("600")
        seeded_db.flush()
        current = data_center_summary(seeded_db)
        assert current["sold_cost"] == Decimal("600")
        assert current["account_sale_profit"] == Decimal("400")

class TestReports:
    def test_monthly_operating_expense_excludes_account_direct_cashflow(self, seeded_db):
        """账号直接支出资金明细进入直接成本，不进入运营费用（月度损益 验收口径）。"""
        from datetime import date

        account = create_account(
            seeded_db,
            game_account="m4-r2-account",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=date(2026, 10, 4),
            actor="pytest",
            account_id=account.id,
        )
        post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount="1000.00",
            occurred_on=date(2026, 10, 4),
            actor="pytest",
        )
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1500", occurred_on=D, actor="pytest")
        pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
        create_cashflow(
            seeded_db,
            pool_id=pool.id,
            occurred_on=date(2026, 10, 4),
            direction="OUT",
            accounting_attribute="SELF_DIRECT_COST",
            category="OTHER",
            amount=Decimal("300.00"),
            actor="pytest",
            order_id=order.id,
            note="账号直接支出",
        )
        data = monthly_pnl_report(seeded_db)
        month = [i for i in data["items"] if i["month"] == "2026-10"]
        assert month
        assert month[0]["cost"] == 1300
        assert month[0]["operating_expense"] == 0


def test_period_net_profit_keeps_order_deposits_and_excludes_unrelated_flows(seeded_db, seeded_client, headers, monkeypatch):
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.parties import Customer, CustomerLead
    from app.domain.users import User
    from app.settings.users.teams.writes import create_team

    order = _order(seeded_db)
    post_event(seeded_db, order.id, pool_id=1, event_type='BUY', amount='100', occurred_on=EARLY, actor='pytest')
    post_event(seeded_db, order.id, pool_id=1, event_type='SELL', amount='160', occurred_on=D, actor='pytest')
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [7]}
    for no, direction, amount, source, attribute, category, order_id in (
        ('test-deposit-hold', 'OUT', '40', 'DEPOSIT', 'DEPOSIT', 'DEPOSIT_HOLD', order.id),
        ('test-deposit-back', 'IN', '10', 'DEPOSIT', 'DEPOSIT', 'DEPOSIT_RELEASE', order.id),
        ('test-transfer', 'OUT', '50', 'TRANSFER', 'INTERNAL_TRANSFER', 'OTHER', None),
        ('test-other', 'IN', '20', 'MANUAL', 'SELF_REVENUE', 'OTHER', None),
    ):
        seeded_db.add(Cashflow(flow_no=no, pool_id=1, occurred_on=D, direction=direction,
            amount=Decimal(amount), source_type=source, source_id='test' if source == 'TRANSFER' else None,
            accounting_attribute=attribute, category=category, order_id=order_id))
    seeded_db.add_all([
        Customer(customer_no='daily-c1', display_name='团队客户', owner_id=7, created_at=datetime(2026, 10, 5)),
        Customer(customer_no='daily-c2', display_name='其他客户', owner_id=8, created_at=datetime(2026, 10, 5)),
        CustomerLead(lead_no='daily-l1', owner_id=7, created_at=datetime(2026, 10, 5)),
        CustomerLead(lead_no='daily-l2', owner_id=8, created_at=datetime(2026, 10, 5)),
    ])
    seeded_db.flush()
    team = create_team(seeded_db, name='日常团队', description=None, actor='pytest')
    from app.shared.scope import team_member_ids
    assert order.business_operator_ids[0] == 7
    assert 7 in team_member_ids(seeded_db, team.id)
    report = monthly_pnl_report(seeded_db)
    assert _month_item(report, '2026-10')['net_profit'] == Decimal('30')
    assert report['total']['net_profit'] == Decimal('30')
    assert report['total']['recognized_income'] == Decimal('170')
    details = seeded_client.get("/api/reports/monthly-details", headers=headers, params={
        "metric": "recognized_income", "from": EARLY, "to": D})
    assert details.status_code == 200, details.text
    payload = details.json()
    assert Decimal(payload["total"]) == report["total"]["recognized_income"]
    assert {row["number"]: Decimal(row["amount"]) for row in payload["items"]} == {
        order.order_no: Decimal("170")}

    assert report['total']['recognized_expense'] == Decimal('140')
    response = seeded_client.get('/api/reports/data-center', params={'from': '2026-10-01', 'to': '2026-10-31'}, headers=headers)
    assert response.status_code == 200, response.text
    assert Decimal(response.json()['net_profit']) == Decimal('30')
    assert Decimal(response.json()['recognized_income']) == Decimal('170')
    assert Decimal(response.json()['recognized_expense']) == Decimal('140')
    def unused_breakdown(*args, **kwargs):
        raise AssertionError("每日经营不单查返点其中项")

    with monkeypatch.context() as patch:
        patch.setattr("app.operations.reports.monthly_pnl.active_rebate_totals_by_order", unused_breakdown)
        daily = seeded_client.get('/api/reports/daily-pnl', params={'from': '2026-10-01', 'to': '2026-10-31'}, headers=headers)
    assert daily.status_code == 200, daily.text
    customer_day = next(item for item in daily.json()['items'] if item['date'] == '2026-10-05')
    assert (customer_day['new_customer_count'], customer_day['new_lead_count']) == (2, 2)
    row = next(item for item in daily.json()['items'] if item['date'] == D.isoformat())
    assert (row['order_count'], row['recognized_order_count']) == (1, 1)
    assert (Decimal(row['recognized_income']), Decimal(row['recognized_expense']), Decimal(row['net_profit'])) == (Decimal('170'), Decimal('140'), Decimal('30'))
    seeded_db.get(User, 8).team_ids = []
    seeded_db.flush()
    team_daily = seeded_client.get('/api/reports/daily-pnl', params={'from': '2026-10-01', 'to': '2026-10-31', 'team_id': team.id}, headers=headers)
    assert team_daily.status_code == 200, team_daily.text
    team_customer_day = next(item for item in team_daily.json()['items'] if item['date'] == '2026-10-05')
    assert (team_customer_day['new_customer_count'], team_customer_day['new_lead_count']) == (1, 1)
    team_row = next(item for item in team_daily.json()['items'] if item['date'] == D.isoformat())
    assert (Decimal(team_row['recognized_income']), Decimal(team_row['recognized_expense']), Decimal(team_row['net_profit'])) == (Decimal('170'), Decimal('140'), Decimal('30'))
    params = {'from': D.isoformat(), 'to': D.isoformat(), 'team_id': team.id}
    detail = seeded_client.get('/api/reports/order-profit', params={**params, 'limit': 10}, headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()['count'] == team_row['recognized_order_count']
    assert Decimal(detail.json()['total']['net_profit']) == Decimal(team_row['outbound_profit'])
    exported = seeded_client.get('/api/reports/daily-pnl/export.csv', params=params, headers=headers)
    assert exported.status_code == 200, exported.text
    assert '已核算订单数' in exported.text and '已核算订单利润' in exported.text
    from app.core.security import CurrentUser
    from app.operations.reports.daily_pnl import daily_pnl_report
    outsider = CurrentUser.build(id=8, username='seeduser8', roles=['OPERATOR'], owner_scope='SELF')
    assert daily_pnl_report(seeded_db, from_date=D, to_date=D, user=outsider, team_id=team.id)['items'] == []
    scoped = daily_pnl_report(seeded_db, from_date=date(2026, 10, 5), to_date=date(2026, 10, 5), user=outsider)
    assert (scoped['items'][0]['new_customer_count'], scoped['items'][0]['new_lead_count']) == (1, 1)
    no_customer_permission = CurrentUser(id=7, username='limited', owner_scope='ALL')
    restricted = daily_pnl_report(seeded_db, from_date=date(2026, 10, 4), to_date=date(2026, 10, 5), user=no_customer_permission)
    assert all(item['date'] != '2026-10-05' for item in restricted['items'])
    assert restricted['items'][0]['new_customer_count'] is None
    assert restricted['items'][0]['new_lead_count'] is None


def test_deleted_studio_expense_is_removed_from_period_net_profit(seeded_db, seeded_client, headers):
    from app.finance.cashflow.writes.studio import delete_cashflow
    from app.finance.cashflow.cashflow_schemas import StudioCashflowDeleteExpected

    flow = create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction='OUT', ledger_type='STUDIO',
        accounting_attribute='OPERATING_EXPENSE', category='RENT', amount='30', actor='pytest')
    period = {'from': D.isoformat(), 'to': D.isoformat()}
    before = seeded_client.get('/api/reports/data-center', params=period, headers=headers)
    assert Decimal(before.json()['net_profit']) == Decimal('-30')
    expected = StudioCashflowDeleteExpected.model_validate(flow, from_attributes=True)
    delete_cashflow(seeded_db, flow.id, expected=expected, actor='pytest')
    after = seeded_client.get('/api/reports/data-center', params=period, headers=headers)
    assert Decimal(after.json()['net_profit']) == Decimal('0')
    assert monthly_pnl_report(seeded_db, from_date=D, to_date=D)['total']['net_profit'] == Decimal('0')


def test_payroll_expenses_do_not_change_profit_for_split_payments(seeded_db, seeded_client, headers):
    """分次实发按经营日筛选，扣款与支出合为一笔，未发部分不进入经营损益。"""
    from app.domain.users import User

    employee = seeded_db.get(User, 1)
    employee.display_name = "测试员工"
    seeded_db.flush()
    root = "/api/payroll/periods/2026-11-16/employees/1"
    for kind, amount in (("BONUS", "1000"), ("DEDUCTION", "100")):
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": kind, "kind": kind}).json()
        added = seeded_client.post(root + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={"project_id": project["id"], "recognized_on": "2026-11-19", "amount": amount})
        assert added.status_code == 201, added.text
    def net(day):
        response = seeded_client.get("/api/reports/monthly-pnl", headers=headers, params={"from": day, "to": day})
        return Decimal(response.json()["total"]["net_profit"])

    assert net("2026-11-19") == -900
    outside = seeded_client.post(root + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                 json={"project_id": project["id"], "recognized_on": "2026-12-16", "amount": "1"})
    assert outside.status_code == 422
    ids = []
    dates = {"start": "2026-11-16", "end": "2026-12-15"}
    preview = seeded_client.get("/api/payroll/batches/preview", params=dates, headers=headers).json()
    assert seeded_client.post("/api/payroll/batches", headers=headers,
                              json={**dates, "revision": preview["revision"]}).status_code == 200
    for day, amount in (("2026-12-16", "450"), ("2026-12-17", "225")):
        paid = seeded_client.post(root + "/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"expected_revision": seeded_client.get(root, headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": day, "amount": amount})
        assert paid.status_code == 201, paid.text
        ids.append(paid.json()["id"])
    assert net("2026-11-19") == -900
    assert net("2026-11-15") == net("2026-12-16") == 0
    path = "/api/reports/payroll-expenses"
    period = {"from": "2026-11-16", "to": "2026-12-15"}
    response = seeded_client.get(path, headers=headers, params=period)
    assert response.status_code == 200, response.text
    common = {"employee_id": 1, "employee_name": "测试员工", "period_start": "2026-11-16", "period_end": "2026-12-15"}
    assert response.json() == {
        "items": [
            {**common, "id": ids[1], "paid_on": "2026-12-17", "recognized_on": "2026-12-15",
             "gross": "250.00", "deduction": "25.00", "net": "225.00"},
            {**common, "id": ids[0], "paid_on": "2026-12-16", "recognized_on": "2026-12-15",
             "gross": "500.00", "deduction": "50.00", "net": "450.00"},
        ],
        "people": [{"employee_id": 1, "employee_name": "测试员工",
                    "gross": "750.00", "deduction": "75.00", "net": "675.00"}],
        "total": {"gross": "750.00", "deduction": "75.00", "net": "675.00"},
    }
    pnl = seeded_client.get("/api/reports/monthly-pnl", headers=headers, params=period).json()["total"]
    assert (pnl["studio_expense"], pnl["studio_other_income"], pnl["operating_profit"]) == ("900.00", "0", "-900.00")
    assert Decimal(pnl["studio_net"]) == 900 and Decimal(pnl["net_profit"]) == -900
    last = seeded_client.get(path, headers=headers, params={"from": "2026-12-15", "to": "2026-12-15"})
    assert last.json()["items"] == response.json()["items"]
    assert seeded_client.get(path, headers=headers, params={"from": "2026-12-16"}).json()["items"] == []
    assert seeded_client.get(path, headers=headers, params={"from": "2026-12-16", "to": "2026-12-15"}).status_code == 422

    from app.domain.payroll import PayrollPayment
    from app.finance.payroll.payments import statement_payments

    first = seeded_db.get(PayrollPayment, ids[0])
    reverse_cashflow(seeded_db, first.deduction_cashflow_id, reversed_on=date(2026, 12, 20),
                     actor="pytest", reason="历史冲销")
    paid, vouchers, _ = statement_payments(seeded_db, [first.statement_id], None, summary_only=False)
    voucher = vouchers[first.statement_id][0]
    assert (voucher["amount"], voucher["deduction_amount"]) == ("450.00", "50.00")
    assert Decimal(voucher["effective_amount"]) == 500
    assert Decimal(voucher["effective_deduction_amount"]) == 0
    assert voucher["partially_reversed"] and not voucher["voided_at"]
    assert paid[first.statement_id] == Decimal("725.00")
    assert seeded_client.get(path, headers=headers, params=period).json()["total"]["net"] == "725.00"
    assert net("2026-11-19") == -900


def test_payroll_expenses_keep_refund_only_payment_and_exclude_reversals(seeded_db, seeded_client, headers):
    """仅扣款退回的历史凭证抵减扣款，已冲销工资不计笔数，普通工作室支出不混入。"""
    from app.domain.payroll import PayrollStatement, PayrollPayment

    statement = PayrollStatement(month=date(2026, 11, 16), user_id=1, locked_at=datetime(2026, 12, 1),
                                 snapshot={"user_name": "历史姓名"}, created_by="pytest", updated_by="pytest")
    seeded_db.add(statement)
    seeded_db.flush()
    fields = dict(pool_id=1, occurred_on=date(2026, 12, 1), ledger_type="STUDIO", direction="OUT", actor="pytest")
    create_cashflow(seeded_db, category="RENT", amount="30", **fields)
    for category, amount in (("工资", "90.00"), ("工资扣款退回", "3.05")):
        flow = create_cashflow(seeded_db, category=category, amount=amount, payroll_generated=True,
                               entry_source="PAYROLL", **fields)
        payment = PayrollPayment(statement_id=statement.id, cashflow_id=flow.id, amount=Decimal(amount),
                                 created_by="pytest", updated_by="pytest")
        seeded_db.add(payment)
        if category == "工资":
            payment.voided_at = datetime(2026, 12, 16)
            reverse_cashflow(seeded_db, flow.id, reversed_on=date(2026, 12, 16), actor="pytest", reason="历史冲销")
    seeded_db.flush()
    response = seeded_client.get("/api/reports/payroll-expenses", headers=headers)
    assert response.status_code == 200, response.text
    row, = response.json()["items"]
    assert row["employee_name"] == "历史姓名" and row["recognized_on"] == "2026-12-01"
    assert response.json()["total"] == {"gross": "0.00", "deduction": "-3.05", "net": "3.05"}
    assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == Decimal("-30.00")


def test_payroll_expenses_require_all_grants_and_limit_visible_pools(seeded_db, seeded_client, monkeypatch):
    """少任一权限拒绝查询，未授权账户的工资不进入合计或明细。"""
    from app.settings.auth.session import get_current_user

    path = "/api/reports/payroll-expenses"
    grants = frozenset({"finance.read", "report.pnl.read", "payroll.read", "payroll.read.all"})
    flow = create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", ledger_type="STUDIO",
                           category="工资", amount="123.45", entry_source="PAYROLL", payroll_generated=True, actor="pytest")

    def read(permissions, pools):
        viewer = CurrentUser(id=2, username="test", permissions=permissions, pool_ids=frozenset(pools))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: viewer)
        return seeded_client.get(path)

    for missing in grants:
        assert read(grants - {missing}, {1}).status_code == 403
    hidden = read(grants, {2})
    assert hidden.json()["items"] == hidden.json()["people"] == [] and Decimal(hidden.json()["total"]["net"]) == 0
    visible = read(grants, {1}).json()
    row, = visible["items"]
    assert row["employee_id"] is None and row["employee_name"] == "未关联工资单"
    assert row["period_start"] is None and row["period_end"] is None
    assert row["recognized_on"] == row["paid_on"] == D.isoformat()
    assert visible["total"]["net"] == "123.45"
    # 未关联工资单的冲销也按原凭证归期。原笔所在日与冲销所在日均不再单列。
    reverse_cashflow(seeded_db, flow.id, reversed_on=date(2026, 11, 1), actor="pytest", reason="历史冲销")
    reversed_report = read(grants, {1}).json()
    assert reversed_report["items"] == reversed_report["people"] == []
    assert Decimal(reversed_report["total"]["net"]) == 0
    for params in ({"to": D.isoformat()}, {"from": "2026-11-01"}):
        assert seeded_client.get(path, params=params).json()["items"] == []



def test_payroll_expenses_separate_namesakes_and_workspaces(seeded_db, seeded_client, headers):
    """同名员工按员工编号汇总，切换到另一工作室后不可见原工作室的薪资。"""
    from app.domain.payroll import PayrollStatement, PayrollPayment
    from app.settings.users.teams.writes import create_team

    for employee_id, amount in ((1, "13.15"), (2, "21.08")):
        statement = PayrollStatement(month=date(2026, 11, 16), user_id=employee_id, locked_at=datetime(2026, 12, 1),
                                     snapshot={"user_name": "同名员工"}, created_by="pytest", updated_by="pytest")
        seeded_db.add(statement)
        seeded_db.flush()
        flow = create_cashflow(seeded_db, pool_id=1, occurred_on=date(2026, 12, 1), direction="OUT",
                               ledger_type="STUDIO", category="工资", amount=amount, actor="pytest",
                               payroll_generated=True, entry_source="PAYROLL")
        seeded_db.add(PayrollPayment(statement_id=statement.id, cashflow_id=flow.id, amount=Decimal(amount),
                                     created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    first = create_team(seeded_db, name="工资工作室", description=None, actor="pytest")
    other = create_team(seeded_db, name="其他工作室", description=None, actor="pytest")
    path = "/api/reports/payroll-expenses"
    report = seeded_client.get(path, headers={**headers, "X-Team-Id": str(first.id)}).json()
    assert {p["employee_id"]: p["net"] for p in report["people"]} == {1: "13.15", 2: "21.08"}
    assert report["total"]["net"] == "34.23"
    empty = seeded_client.get(path, headers={**headers, "X-Team-Id": str(other.id)}).json()
    assert empty["items"] == empty["people"] == [] and Decimal(empty["total"]["net"]) == 0


def test_investment_report_combines_capital_only_months_and_operating_profit(seeded_db, seeded_client, headers):
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN

    user = CurrentUser.build(id=1, username="capital", roles=[ROLE_SUPER_ADMIN])
    later = date(2026, 11, 2)
    for day, direction, category, amount in [
        (date(2026, 9, 1), "IN", "OTHER", "27.31"),
        (D, "IN", "投资款", "123.45"), (later, "OUT", "利润提取", "20.01"),
        (later, "OUT", "RENT", "7.30"),
    ]:
        create_cashflow(seeded_db, pool_id=1, occurred_on=day, direction=direction, category=category,
                        ledger_type="STUDIO", amount=amount, actor=user.username, user=user)
    response = seeded_client.get("/api/reports/investment", params={"from": D, "to": later}, headers=headers)
    assert response.status_code == 200, response.text
    rows = response.json()["items"]
    assert [r["month"] for r in rows] == ["2026-10", "2026-11"]
    assert [(Decimal(r["investment"]), Decimal(r["operating_profit"]), Decimal(r["withdrawal"])) for r in rows] == [
        (Decimal("123.45"), 0, 0), (0, Decimal("-7.30"), Decimal("20.01")),
    ]
    assert Decimal(response.json()["total"]["net_profit"]) == Decimal("-7.30")
    ledger = seeded_client.get("/api/reports/capital-ledger", headers=headers, params={"from": D, "to": later})
    assert ledger.status_code == 200, ledger.text
    one_day = seeded_client.get("/api/reports/capital-ledger", headers=headers, params={"from": D, "to": D}).json()
    assert one_day["OUT"]["items"] == [] and Decimal(one_day["OUT"]["total"]) == 0
    assert one_day["IN"] == ledger.json()["IN"]
    for day, direction, expected in [(D, "IN", "123.45"), (later, "OUT", "20.01")]:
        detail = seeded_client.get("/api/reports/investment-flows", headers=headers,
                                   params={"from": day, "to": day, "direction": direction})
        assert detail.status_code == 200, detail.text
        flow, = detail.json()
        assert flow["pool_id"] == 1 and flow["pool_name"]
        assert flow["number"] and flow["day"] == day.isoformat()
        assert Decimal(flow["amount"]) == Decimal(expected)
        reconciliation = seeded_client.get("/api/reports/investment-flows", headers=headers,
            params={"from": day, "to": day, "direction": direction, "include_total": True})
        assert reconciliation.status_code == 200, reconciliation.text
        assert ledger.json()[direction] == reconciliation.json()
        assert reconciliation.json()["items"] == [flow]
        assert Decimal(reconciliation.json()["total"]) == Decimal(expected)


def test_withdrawal_uses_recognized_order_profit_and_releases_deleted_amount(seeded_db):
    from app.core.security import ROLE_SUPER_ADMIN
    from app.finance.cashflow.cashflow_schemas import StudioCashflowDeleteExpected
    from app.finance.cashflow.writes.studio import delete_cashflow
    from app.finance.write_revisions import studio_revision

    user = CurrentUser.build(id=1, username="capital", roles=[ROLE_SUPER_ADMIN])
    order = _order(seeded_db)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000", occurred_on=D, actor="pytest")
    _direct_cost(seeded_db, order.id, "200", EARLY)
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300", occurred_on=D, actor="pytest")
    fields = dict(pool_id=1, ledger_type="STUDIO", actor=user.username, user=user, occurred_on=D)
    create_cashflow(seeded_db, direction="IN", category="投资款", amount="500", **fields)
    create_cashflow(seeded_db, direction="OUT", category="房租", amount="20.01", **fields)
    profit = monthly_pnl_report(seeded_db)["total"]["operating_profit"]
    assert profit == Decimal("79.99")
    with pytest.raises(Validation, match="累计未提取利润"):
        create_cashflow(seeded_db, direction="OUT", category="利润提取", amount="80", **fields)
    flow = create_cashflow(seeded_db, direction="OUT", category="利润提取", amount=profit, **fields)
    with pytest.raises(Validation, match="累计未提取利润"):
        create_cashflow(seeded_db, direction="OUT", category="利润提取", amount="0.01", **fields)
    delete_cashflow(seeded_db, flow.id, actor=user.username, user=user, expected_revision=studio_revision(flow),
                    expected=StudioCashflowDeleteExpected(pool_id=1, occurred_on=D, direction="OUT", amount=profit))
    create_cashflow(seeded_db, direction="OUT", category="利润提取", amount=profit, **fields)
    assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == profit


def test_operating_totals_follow_amount_day_and_source_changes(seeded_db, monkeypatch):
    """经营汇总随更正跨日移桶，工资回落明细，禁用汇总的结果与加速路径相同。"""
    from app.finance.cashflow.reads import studio_reporting
    from app.shared.cashflow_totals import totals_ready

    assert totals_ready(seeded_db, studio=True)
    flow = create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", ledger_type="STUDIO",
                           accounting_attribute="OPERATING_EXPENSE", category="RENT", amount="30", actor="pytest")
    flow.amount = Decimal("42.31")
    flow.occurred_on = date(2026, 11, 20)
    seeded_db.flush()
    assert studio_reporting.studio_totals_by_date(seeded_db) == {flow.occurred_on: (0, Decimal("42.31"))}
    before = monthly_pnl_report(seeded_db)
    flow.entry_source = "PAYROLL"
    seeded_db.flush()
    assert monthly_pnl_report(seeded_db)["total"]["net_profit"] == 0
    flow.entry_source = None
    seeded_db.flush()
    monkeypatch.setattr(studio_reporting, "totals_ready", lambda *a, **kw: False)
    assert monthly_pnl_report(seeded_db) == before


def test_first_payroll_report_filters_on_frozen_dates(seeded_db, seeded_client, headers):
    """首期旧键早发归实际起日，期内按发放日，补发归截止日，分月查询不重不漏。"""
    from app.domain.payroll import PayrollPayment, PayrollStatement

    statement = PayrollStatement(month=date(2026, 7, 16), user_id=1, locked_at=datetime(2026, 8, 16),
                                 snapshot={"batch_start": "2026-06-10", "batch_end": "2026-08-15"},
                                 created_by="pytest", updated_by="pytest")
    seeded_db.add(statement)
    seeded_db.flush()
    for paid, amount in [("2026-06-05", "10"), ("2026-06-20", "20"), ("2026-08-17", "40")]:
        flow = create_cashflow(seeded_db, pool_id=1, occurred_on=date.fromisoformat(paid), direction="OUT",
                              ledger_type="STUDIO", category="工资", amount=amount, entry_source="PAYROLL",
                              payroll_generated=True, actor="pytest")
        seeded_db.add(PayrollPayment(statement_id=statement.id, cashflow_id=flow.id, amount=Decimal(amount),
                                     created_by="pytest", updated_by="pytest"))
    seeded_db.flush()

    def report(**params):
        response = seeded_client.get("/api/reports/payroll-expenses", headers=headers, params=params)
        assert response.status_code == 200, response.text
        return response.json()

    june = report(**{"from": "2026-06-01", "to": "2026-06-30"})
    assert june["total"]["net"] == "30.00"
    assert [(row["paid_on"], row["recognized_on"]) for row in june["items"]] == [
        ("2026-06-20", "2026-06-20"), ("2026-06-05", "2026-06-10")]
    assert report(to="2026-06-09")["items"] == []
    assert report(**{"from": "2026-07-01", "to": "2026-07-31"})["items"] == []
    late, = report(**{"from": "2026-08-15", "to": "2026-08-15"})["items"]
    assert (late["period_start"], late["period_end"], late["paid_on"]) == ("2026-06-10", "2026-08-15", "2026-08-17")
    assert report()["total"]["net"] == "70.00"
    assert monthly_pnl_report(seeded_db)["total"]["net_profit"] == 0


def test_payroll_refund_without_source_matches_vouchers(seeded_db, seeded_client, headers):
    """发放关联的无标记扣款退回按负扣款汇总，冲销抵消原笔，不影响损益。"""
    from app.domain.payroll import PayrollPayment, PayrollStatement
    from app.finance.payroll.payments import payment_totals, statement_payments

    statement = PayrollStatement(month=date(2026, 11, 16), user_id=1, locked_at=datetime(2026, 12, 16),
                                 snapshot={"user_name": "历史员工"}, created_by="pytest", updated_by="pytest")
    seeded_db.add(statement)
    seeded_db.flush()
    for category, amount, source in [("工资", "30", "PAYROLL"), ("工资扣款退回", "30", None), ("工资扣款退回", "40", "PAYROLL")]:
        flow = create_cashflow(seeded_db, pool_id=1, occurred_on=date(2026, 12, 20), direction="OUT",
                              ledger_type="STUDIO", category=category, amount=amount, entry_source="PAYROLL",
                              payroll_generated=True, actor="pytest")
        flow.entry_source = source
        seeded_db.add(PayrollPayment(statement_id=statement.id, cashflow_id=flow.id, amount=Decimal(amount),
                                     created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    path = "/api/reports/payroll-expenses"
    report = seeded_client.get(path, headers=headers).json()
    assert report["total"] == {"gross": "30.00", "deduction": "-70.00", "net": "100.00"}
    vouchers = statement_payments(seeded_db, [statement.id], None, summary_only=False)[1][statement.id]
    assert {r["id"]: (r["gross"], r["deduction"]) for r in report["items"]} == {
        v["id"]: (v["gross_amount"], v["deduction_amount"]) for v in vouchers}
    reverse_cashflow(seeded_db, flow.id, reversed_on=date(2026, 12, 22), actor="pytest", reason="历史冲销")
    report = seeded_client.get(path, headers=headers).json()
    assert len(report["items"]) == 2
    assert report["total"] == {"gross": "30.00", "deduction": "-30.00", "net": "60.00"}
    assert payment_totals(seeded_db, statement.id) == (Decimal("60"), Decimal("-30"))
    for summary_only in (True, False):
        paid, _, _ = statement_payments(seeded_db, [statement.id], None, summary_only=summary_only)
        assert paid[statement.id] == Decimal("60")
    ledger = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    assert {row["payroll_user_name"] for row in ledger if row["entry_source"] == "PAYROLL"} == {"历史员工"}
    _, vouchers, _ = statement_payments(seeded_db, [statement.id], None, summary_only=False)
    assert [v["amount"] for v in vouchers[statement.id] if v["voided_at"]] == ["40.00"]
    orphan = create_cashflow(seeded_db, pool_id=1, occurred_on=date(2026, 12, 23), direction="OUT",
                            ledger_type="STUDIO", category="工资", amount="13", entry_source="PAYROLL",
                            payroll_generated=True, actor="pytest")
    reverse_cashflow(seeded_db, orphan.id, reversed_on=date(2027, 1, 2), actor="pytest", reason="历史冲销")
    for params in ({}, {"from": "2026-12-23", "to": "2026-12-23"}):
        rows = seeded_client.get(path, headers=headers, params=params).json()["items"]
        assert all(row["employee_id"] is not None for row in rows)
    from app.core.tokens import build_access_token
    auditor = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="ALL", pool_ids=frozenset({1}))
    audit = seeded_client.get("/api/audit-logs", headers={"Authorization": f"Bearer {build_access_token(auditor)}"})
    assert audit.status_code == 200
    assert all(row["entity_type"] != "cashflow" for row in audit.json()["items"])
    assert monthly_pnl_report(seeded_db)["total"]["net_profit"] == 0
