"""REPORT-01 报表功能契约：月度损益、分润对账、业务损益 与订单利润口径。"""
from __future__ import annotations

from _deposit_test_data import deposit_counterparty

import csv
import io
from datetime import date, datetime
from decimal import Decimal
from itertools import groupby
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.errors import PermissionDenied, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    OrderStatus,
)
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.users import User
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow
from app.finance.deposits.lifecycle import lose_deposit
from app.finance.deposits.writes import create_deposit
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations
from app.operations.reports.profit import order_profit_detail
from app.operations.reports.monthly_pnl import monthly_pnl_report
from app.operations.reports.commission import commission_reconciliation
from app.operations.reports.business_pnl import business_pnl_report
from app.shared.order_amounts import order_amounts


@pytest.mark.parametrize("report", [
    {"items": [], "total": "invalid"},
    {"items": None, "total": {}},
    {"total": {}},
    {"items": []},
])
def test_report_export_rejects_invalid_internal_report(seeded_client, headers, monkeypatch, report):
    from importlib import import_module

    router = import_module("app.operations.router")
    monkeypatch.setattr(router, "report_for_export", lambda *args, **kwargs: report)
    with pytest.raises((KeyError, TypeError)):
        seeded_client.get("/api/reports/monthly-pnl/export.csv", headers=headers)


def test_report_viewer_can_read_employee_options_for_operations_filter(
    seeded_client, viewer_headers
):
    response = seeded_client.get("/api/users/options", headers=viewer_headers)
    assert response.status_code == 200, response.text
    assert all(item["is_active"] for item in response.json())
    # VIEWER 按自身范围可读分润报表；全员查看（all_people）需全量范围，见门槛测试。
    report = seeded_client.get(
        "/api/reports/commission",
        headers=viewer_headers,
    )
    assert report.status_code == 200, report.text


D = date(2026, 10, 4)        # 主测试日（与 m4 一致）
EARLY = date(2026, 9, 15)    # 月初侧样本（用于 from 过滤）
MID_GATE = date(2026, 10, 1)  # 月份闸门


def _order(seeded_db, *, trade_date: date = D, account_id: int | None = None):
    if account_id is None:
        account_id = create_account(
            seeded_db,
            game_account=f"report-{uuid4().hex[:12]}",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        ).id
    return create_order(
        seeded_db, order_type="HS", trade_date=trade_date, actor="pytest",
        account_id=account_id,
    )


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


def _direct_cost(seeded_db, order_id: int, amount: str, occurred_on: date) -> None:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    create_cashflow(
        seeded_db,
        pool_id=pool.id,
        occurred_on=occurred_on,
        direction="OUT",
        accounting_attribute="SELF_DIRECT_COST",
        category="OTHER",
        amount=Decimal(amount),
        actor="pytest",
        order_id=order_id,
        note="订单直接支出",
    )


def _set_equal_allocations(seeded_db, order) -> None:
    profit = order_amounts(seeded_db, order.id)["PROFIT"]
    company_rate = Decimal("50") if profit < 0 else Decimal("40")
    person_rate = (Decimal("100") - company_rate) / 2
    policy_allocations.set_allocations(seeded_db, order.id, items=[
        {"user_id": 7, "role": "OWNER", "allocation_rate": person_rate},
        {"user_id": 8, "role": "OWNER", "allocation_rate": person_rate},
        {"user_id": None, "role": "OWNER", "allocation_rate": company_rate},
    ], actor="pytest")


@pytest.mark.parametrize("report_name", ["monthly-pnl", "order-profit", "commission"])
@pytest.mark.parametrize("descending", [False, True])
def test_report_export_matches_page_order(seeded_db, seeded_client, headers, report_name, descending):
    orders = []
    for occurred_on in (EARLY, D, D):
        order = _order(seeded_db, trade_date=occurred_on)
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=occurred_on, actor="pytest")
        post_event(seeded_db, order.id, event_type="SELL", amount="160", occurred_on=occurred_on, actor="pytest")
        _set_equal_allocations(seeded_db, order)
        orders.append(order)
    response = seeded_client.get(f"/api/reports/{report_name}/export.csv", headers=headers,
        params={"sort_desc": str(descending).lower(), "all_people": "true"})
    assert response.status_code == 200, response.text
    rows = [row for row in csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))) if row["行类型"] == "明细"]
    if report_name == "monthly-pnl":
        assert [row["月份"] for row in rows] == (["2026-10", "2026-09"] if descending else ["2026-09", "2026-10"])
    else:
        order_numbers = [order_no for order_no, _rows in groupby(row["订单号"] for row in rows)]
        expected = [order.order_no for order in orders]
        assert order_numbers == (list(reversed(expected)) if descending else expected)
        if report_name == "commission":
            assert len(rows) > len(order_numbers)  # one group expands to several people, kept together


def test_order_profit_pages_keep_full_totals_and_export(seeded_db, seeded_client, headers):
    orders = []
    for trade_day in (EARLY, D, D):
        order = _order(seeded_db, trade_date=trade_day)
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=trade_day, actor="pytest")
        post_event(seeded_db, order.id, event_type="SELL", amount="160", occurred_on=trade_day, actor="pytest")
        orders.append(order)
    params = {"limit": 1, "offset": 1, "sort_desc": True}
    page = seeded_client.get("/api/reports/order-profit", params=params, headers=headers)
    assert page.status_code == 200, page.text
    data = page.json()
    assert data["count"] == 3
    assert [row["order_id"] for row in data["items"]] == [orders[1].id]
    assert data["total"] == {"income": "480.00", "cost": "300.00", "rebate": "0", "net_profit": "180.00"}
    ascending = seeded_client.get("/api/reports/order-profit", params={"limit": 2, "offset": 0, "sort_desc": False}, headers=headers)
    assert [row["order_id"] for row in ascending.json()["items"]] == [orders[0].id, orders[1].id]
    empty = seeded_client.get("/api/reports/order-profit", params={"limit": 1, "offset": 20}, headers=headers).json()
    assert empty["items"] == [] and empty["count"] == 3 and empty["total"] == data["total"]
    exported = seeded_client.get("/api/reports/order-profit/export.csv", params={"sort_desc": "true"}, headers=headers)
    rows = [row for row in csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))) if row["行类型"] == "明细"]
    assert [row["订单号"] for row in rows] == [order.order_no for order in reversed(orders)]


def test_order_profit_custom_columns_use_order_and_current_account_fields(seeded_db, seeded_client, headers):
    from app.domain.lists import ListCustomColumn

    order = _order(seeded_db)
    post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, actor="pytest")
    post_event(seeded_db, order.id, event_type="SELL", amount="160", occurred_on=D, actor="pytest")
    order.form_extra = {**(order.form_extra or {}), "profit_note": "订单编码", "shared_tag": "订单旧值"}
    order.option_label_snapshot = {"profit_note": "订单历史名称", "shared_tag": "订单旧名称"}
    account = seeded_db.get(Account, order.account_id)
    account.form_extra = {"shared_tag": "当前库存值"}
    seeded_db.add_all([
        ListCustomColumn(scope="RPT_ORDER_PROFIT", column_key="extra:profit_note", source_key="profit_note", label="订单字段", field_type="TEXT"),
        ListCustomColumn(scope="RPT_ORDER_PROFIT", column_key="extra:shared_tag", source_key="shared_tag", label="库存字段", field_type="TEXT"),
    ])
    seeded_db.commit()
    response = seeded_client.get("/api/reports/order-profit", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json()["items"] if item["order_id"] == order.id)
    assert {key: row["extra_values"][key] for key in ("profit_note", "shared_tag")} == {
        "profit_note": "订单编码", "shared_tag": "当前库存值",
    }
    assert row["option_label_snapshot"] == {"profit_note": "订单历史名称"}
    assert (row["income"], row["cost"], row["net_profit"]) == ("160.00", "100.00", "60.00")
    export = seeded_client.get("/api/reports/order-profit/export.csv", headers=headers)
    assert export.status_code == 200, export.text
    record = next(item for item in csv.DictReader(io.StringIO(export.text.lstrip("\ufeff"))) if item["订单号"] == order.order_no)
    assert (record["订单字段"], record["库存字段"]) == ("订单历史名称", "当前库存值")
    unbound = create_order(seeded_db, order_type="DG", trade_date=D, actor="pytest", bind_inventory=False,
                           imported_order_no="DG0997")
    post_event(seeded_db, unbound.id, event_type="SELL", amount="30", occurred_on=D, actor="pytest", historical_import=True)
    unbound.account_snapshot = {"game_account": "历史账号", "extra_values": {"shared_tag": "账号快照值"}}
    seeded_db.commit()
    response = seeded_client.get("/api/reports/order-profit", headers=headers)
    row = next(item for item in response.json()["items"] if item["order_id"] == unbound.id)
    assert row["extra_values"]["shared_tag"] == "账号快照值"


def test_commission_pages_keep_filtered_totals_people_and_export(seeded_db, seeded_client, headers):
    orders = []
    for trade_day in (EARLY, D, D):
        order = _order(seeded_db, trade_date=trade_day)
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=trade_day, actor="pytest")
        post_event(seeded_db, order.id, event_type="SELL", amount="160", occurred_on=trade_day, actor="pytest")
        _set_equal_allocations(seeded_db, order)
        orders.append(order)
    params = {"all_people": "true", "user_id": 7, "limit": 1, "offset": 1, "sort_desc": "true"}
    page = seeded_client.get("/api/reports/commission", params=params, headers=headers)
    assert page.status_code == 200, page.text
    result = page.json()
    assert [group["order_id"] for group in result["order_groups"]] == [orders[1].id]
    assert result["total"] == {"order_count": 3, "profit_base": "54.00"}
    assert {person["user_id"] for person in result["people"]} == {7, 8}
    assert all(row["user_id"] == 7 for row in _commission_details(result))
    ascending = seeded_client.get("/api/reports/commission", params={**params, "offset": 0, "limit": 2, "sort_desc": "false"}, headers=headers)
    assert [group["order_id"] for group in ascending.json()["order_groups"]] == [orders[0].id, orders[1].id]
    exported = seeded_client.get("/api/reports/commission/export.csv", params={"all_people": "true", "user_id": 7, "sort_desc": "true"}, headers=headers)
    all_rows = list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))
    assert "订单数" in all_rows[0] and "order_count" not in all_rows[0]
    assert next(row for row in all_rows if row["行类型"] == "合计")["订单数"] == "3"
    rows = [row for row in all_rows if row["行类型"] == "明细"]
    assert [row["订单号"] for row in rows] == [order.order_no for order in reversed(orders)]


# --------------------------------------------------------------------- 月度损益 月度
class TestMonthlyPnl:
    def test_studio_income_and_cost_are_included_once_and_cross_period_reversals_follow_their_dates(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db)
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, actor="pytest")
        post_event(seeded_db, order.id, event_type="SELL", amount="160", occurred_on=D, actor="pytest")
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

        november = _month_item(monthly_pnl_report(seeded_db, from_date=later, to_date=later), "2026-11")
        assert november["studio_other_income"] == Decimal("-20.00")
        assert november["operating_expense"] == Decimal("-30.00")
        assert november["operating_profit"] == Decimal("10.00")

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

        params = {"from": D.isoformat(), "to": D.isoformat()}
        api = seeded_client.get("/api/reports/monthly-pnl", params=params, headers=headers)
        assert api.status_code == 200, api.text
        assert api.json()["items"][0]["studio_other_income"] == "20.00"
        exported = seeded_client.get("/api/reports/monthly-pnl/export.csv", params=params, headers=headers)
        assert exported.status_code == 200, exported.text
        exported_rows = list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))
        assert exported_rows[0]["工作室其他收入"] == "20.00"
        assert exported_rows[0]["经营利润"] == "50.00"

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
            seeded_db, order.id, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="pytest",
        )
        _direct_cost(seeded_db, order.id, "200.00", EARLY)
        post_event(
            seeded_db, order.id, event_type="SELL", amount="1300.00",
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
            event_type="BUY",
            amount="500.00",
            occurred_on=D,
            actor="pytest",
        )
        sell, _ = post_event(
            seeded_db,
            order.id,
            event_type="SELL",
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
        post_event(seeded_db, order.id, event_type="SELL", amount="900.00",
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


def test_order_profit_scopes_downstream_reads_to_requested_sale_dates(seeded_db, monkeypatch):
    in_range = _order(seeded_db, trade_date=D)
    outside = _order(seeded_db, trade_date=EARLY)
    for order, day in ((in_range, D), (outside, EARLY)):
        post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
        post_event(seeded_db, order.id, event_type="SELL", amount="160", occurred_on=day, actor="pytest")
    captured_order_ids: list[list[int]] = []

    def capture_cashflow_order_ids(session, *, order_ids=None, from_date=None, to_date=None):
        captured_order_ids.append(list(order_ids or []))
        return {}

    monkeypatch.setattr(
        "app.operations.reports.profit.cashflow_totals_by_order",
        capture_cashflow_order_ids,
    )

    report = order_profit_detail(seeded_db, from_date=MID_GATE)

    assert [item["order_id"] for item in report["items"]] == [in_range.id]
    assert captured_order_ids == [[in_range.id]]


# --------------------------------------------------------------------- 分润对账 提成
class TestCommission:
    def test_personal_commission_total_reuses_rounding_without_detail_queries(self, seeded_db):
        from sqlalchemy import event
        from app.workbench.overview.service import workbench_summary

        for sale in ("100.01", "90.00"):
            order = _order(seeded_db)
            post_event(seeded_db, order.id, event_type="BUY", amount="100.00", occurred_on=D, actor="pytest")
            post_event(seeded_db, order.id, event_type="SELL", amount=sale, occurred_on=D, actor="pytest")
            _set_equal_allocations(seeded_db, order)

        user = CurrentUser.build(id=7, username="seeduser7", roles=["OPERATOR"], owner_scope="SELF")
        report = commission_reconciliation(seeded_db, user=user, mine=True, from_date=MID_GATE, to_date=D)
        statements = []
        connection = seeded_db.connection()

        def record(_connection, _cursor, statement, _params, _context, _executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(" ".join(statement.lower().split()))

        event.listen(connection, "before_cursor_execute", record)
        try:
            summary = workbench_summary(seeded_db, user=user, from_date=MID_GATE, to_date=D)
        finally:
            event.remove(connection, "before_cursor_execute", record)
        # 盈利一分钱时，人员池四舍五入为一分钱；先配置的 30% 取整为零，
        # 最后配置的人员取得一分钱。亏损单本人承担 2.50 元。
        assert summary["personal_earnings"] == report["total"]["profit_base"] == Decimal("-2.50")
        assert not any("from accounts where accounts.id in" in sql for sql in statements)
        # personal_commission_total 只取本人分润总额，不得装配 commission_reconciliation
        # 那种「两列 + join orders」逐单查最新售出日期的报表明细 SQL（N+1 风险）。
        # 注意：order_amounts.cashflow_totals_by_order 算「回收收入」会发一条三列批量查询
        # （order_id, occurred_on, amount ... where order_id in (...)）——它是口径必需的
        # 单条批量查询，不是逐单明细，故此处只匹配「occurred_on 后直接 from」的明细形态，放行它。
        assert not any(
            "select order_events.order_id, order_events.occurred_on from" in sql
            for sql in statements
        ), [sql for sql in statements if "order_events.order_id, order_events.occurred_on" in sql]

    def test_commission_limits_profit_calculation_to_order_date_range(self, seeded_db, monkeypatch):
        import app.operations.reports.commission as commission_service

        orders = []
        for trade_day in (EARLY, D, date(2026, 11, 4)):
            order = _order(seeded_db, trade_date=trade_day)
            post_event(seeded_db, order.id, event_type="BUY", amount="1000.00", occurred_on=trade_day, actor="pytest")
            post_event(seeded_db, order.id, event_type="SELL", amount="1300.00", occurred_on=trade_day, actor="pytest")
            _set_equal_allocations(seeded_db, order)
            orders.append(order)

        user = CurrentUser.build(id=7, username="seeduser7", roles=["OPERATOR"], owner_scope="SELF")
        calculate = commission_service.cashflow_totals_by_order
        calculated_ids = []

        def track_calculation(session, *, order_ids):
            calculated_ids.append(set(order_ids))
            return calculate(session, order_ids=order_ids)

        monkeypatch.setattr(commission_service, "cashflow_totals_by_order", track_calculation)
        result = commission_reconciliation(seeded_db, user=user, mine=True, from_date=MID_GATE, to_date=D)
        assert calculated_ids == [{orders[1].id}]
        assert result["total"] == {"order_count": 1, "profit_base": Decimal("90.00")}
        assert {item["user_id"] for item in _commission_details(result)} == {7}

        calculated_ids.clear()
        all_time = commission_reconciliation(seeded_db, user=user, mine=True)
        assert calculated_ids == [{order.id for order in orders}]
        assert all_time["total"] == {"order_count": 3, "profit_base": Decimal("270.00")}

    def test_my_commission_only_returns_the_logged_in_users_allocations(self, seeded_db):
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=date.today(),
            actor="seeduser7",
            owner_id=8,
            account_snapshot={"game_account": "my-commission-account"},
        )
        post_event(
            seeded_db, order.id, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="seeduser7",
        )
        post_event(
            seeded_db, order.id, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="seeduser7",
        )
        _set_equal_allocations(seeded_db, order)

        user = CurrentUser.build(
            id=7,
            username="seeduser7",
            roles=["OPERATOR"],
            owner_scope="SELF",
            display_name="种子用户7",
        )
        data = commission_reconciliation(
            seeded_db, user=user, mine=True
        )

        assert {item["user_id"] for item in _commission_details(data)} == {7}
        assert data["total"]["order_count"] == 1
        assert data["total"]["profit_base"] == Decimal("90.00")
        assert commission_reconciliation(seeded_db, user=user)["total"]["order_count"] == 0
        assert commission_reconciliation(seeded_db, user=user, mine=True, user_id=8)["total"]["order_count"] == 0
        from app.workbench.overview.service import workbench_summary
        assert workbench_summary(seeded_db, user=user, from_date=D, to_date=D)["personal_earnings"] == Decimal("90.00")

    def test_all_people_commission_can_be_filtered_back_to_one_person(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="seeduser1",
        )
        post_event(
            seeded_db, order.id, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="seeduser1",
        )
        _set_equal_allocations(seeded_db, order)
        former_employee = seeded_db.get(User, 7)
        assert former_employee is not None
        former_employee.display_name = "离职同事"
        former_employee.is_active = False
        seeded_db.flush()
        # 全员分润需全量数据范围（2026-11-29 收紧门槛）：本用例验证的是历史离职
        # 分润可筛选，不是权限拒绝，故用 ALL 范围用户承载业务断言。
        scoped_user = CurrentUser.build(
            id=7, username="seeduser7", roles=["VIEWER"], owner_scope="ALL"
        )

        all_people = commission_reconciliation(
            seeded_db, user=scoped_user, all_people=True
        )
        assert {item["user_id"] for item in _commission_details(all_people)} == {7, 8, None}
        assert next(item for item in _commission_details(all_people) if item["user_id"] == 7)["user_name"] == "离职同事"
        assert next(person for person in all_people["people"] if person["user_id"] == 7) == {
            "user_id": 7, "user_name": "离职同事", "is_active": False,
        }

        one_person = commission_reconciliation(
            seeded_db, user=scoped_user, all_people=True, user_id=8
        )
        assert {item["user_id"] for item in _commission_details(one_person)} == {8}
        assert {person["user_id"] for person in one_person["people"]} == {7, 8}

        personal = commission_reconciliation(seeded_db, user=scoped_user, mine=True)
        assert {person["user_id"] for person in personal["people"]} == {7}
        response = seeded_client.get("/api/reports/commission", params={"all_people": "true", "user_id": 7}, headers=headers)
        assert response.status_code == 200, response.text
        assert _commission_details(response.json())[0]["user_name"] == "离职同事"
        assert {person["user_id"] for person in response.json()["people"]} == {7, 8}
        options = seeded_client.get("/api/users/options", headers=headers)
        assert options.status_code == 200
        assert 7 not in {person["id"] for person in options.json()}

    def test_all_people_commission_requires_full_data_scope(self, seeded_db):
        """全员分润门槛（2026-11-29 收紧）：SELF/TEAM 用户不得解除 owner_scope。"""
        scoped = CurrentUser.build(
            id=7, username="seeduser7", roles=["VIEWER"], owner_scope="SELF"
        )
        with pytest.raises(PermissionDenied, match="当前数据范围无权查看全员分润"):
            commission_reconciliation(seeded_db, user=scoped, all_people=True)
        # 同为 VIEWER 但全量范围：放行，证明门槛按数据范围而非角色收紧。
        full = CurrentUser.build(
            id=7, username="seeduser7", roles=["VIEWER"], owner_scope="ALL"
        )
        commission_reconciliation(seeded_db, user=full, all_people=True)

    def test_allocations_drill_down_and_date_filters(self, seeded_db):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="seeduser1",
        )
        post_event(
            seeded_db, order.id, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="seeduser1",
        )
        policy_allocations.set_allocations(
            seeded_db, order.id,
            items=[{"allocation_type": kind, "user_id": 7 if kind == "OPERATION" else None, "role": "OWNER", "allocation_rate": 60 if kind == "OPERATION" else 0} for kind in ("BUY", "SELL", "OPERATION", "COMPANY")],
            actor="pytest",
        )

        data = commission_reconciliation(seeded_db)
        assert data["total"]["order_count"] == 1
        assert len(data["order_groups"]) == 1
        assert data["order_groups"][0]["order_no"] == order.order_no
        assert len(data["order_groups"][0]["orders"]) == 4
        assert all(item["user_name"] == "公司" for item in _commission_details(data) if item["user_id"] is None)
        account = seeded_db.get(Account, order.account_id)
        assert account is not None
        account.inventory_entry_at = datetime(2026, 10, 2, 9, 30)
        seeded_db.flush()
        data = commission_reconciliation(seeded_db)
        assert data["order_groups"][0]["inventory_date"] == date(2026, 10, 2)
        assert data["order_groups"][0]["outbound_date"] == D
        person = next(item for item in _commission_details(data) if item["user_id"] == 7)
        assert person["profit_base"] == 180
        assert person["rate"] == 60

        # 已完成订单与进行中订单都属于有效提成对账范围。
        completed = _order(seeded_db)
        post_event(
            seeded_db, completed.id, event_type="BUY", amount="500.00",
            occurred_on=D, actor="seeduser1",
        )
        post_event(
            seeded_db, completed.id, event_type="SELL", amount="800.00",
            occurred_on=D, actor="seeduser1",
        )
        completed.status = OrderStatus.COMPLETED.value
        policy_allocations.set_allocations(
            seeded_db, completed.id,
            items=[{"allocation_type": kind, "user_id": 7 if kind == "OPERATION" else None, "role": "OWNER", "allocation_rate": 60 if kind == "OPERATION" else 0} for kind in ("BUY", "SELL", "OPERATION", "COMPANY")],
            actor="pytest",
        )

        data = commission_reconciliation(seeded_db)
        person_orders = [item for item in _commission_details(data) if item["user_id"] == 7]
        assert len(person_orders) == 2
        assert {item["order_id"] for item in person_orders} == {
            order.id,
            completed.id,
        }

        # 日期过滤：交易日在区间外 → continue，无数据
        assert (
            commission_reconciliation(
                seeded_db, to_date=date(2026, 10, 1)
            )["order_groups"]
            == []
        )
        assert (
            commission_reconciliation(
                seeded_db, from_date=date(2026, 10, 10)
            )["order_groups"]
            == []
        )

    def test_commission_export_honors_mine_and_user_id(self, seeded_db, seeded_client, headers):
        """分润对账 导出必须跟随页面的「我的收益/指定员工」，不能恒定默认全员口径。"""
        import csv
        import io

        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="pytest",
        )
        post_event(
            seeded_db, order.id, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="pytest",
        )
        _set_equal_allocations(seeded_db, order)

        def exported_user_ids(query: dict, auth: dict) -> set[int]:
            response = seeded_client.get(
                "/api/reports/commission/export.csv", params=query, headers=auth
            )
            assert response.status_code == 200, response.text
            rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
            person_index = rows[0].index("人员 ID")
            return {int(row[person_index]) for row in rows[1:] if row[0] == "明细" and row[person_index]}

        assert exported_user_ids({"all_people": "true"}, headers) == {7, 8}
        # 指定员工：修复前 user_id 被导出接口忽略，仍导出两人。
        assert exported_user_ids({"all_people": "true", "user_id": "8"}, headers) == {8}

        mine_user = CurrentUser.build(
            id=7, username="seeduser7", roles=["ADMIN"], display_name="种子用户7"
        )
        mine_headers = {"Authorization": f"Bearer {build_access_token(mine_user)}"}
        # 我的收益：修复前 mine 被导出接口忽略，仍导出两人。
        assert exported_user_ids({"mine": "true"}, mine_headers) == {7}

        former_employee = seeded_db.get(User, 7)
        assert former_employee is not None
        former_employee.display_name = "离职同事"
        former_employee.is_active = False
        seeded_db.flush()
        response = seeded_client.get(
            "/api/reports/commission/export.csv", params={"all_people": "true", "user_id": 7}, headers=headers,
        )
        assert response.status_code == 200, response.text
        rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
        name_index = rows[0].index("分润人员")
        assert [row[name_index] for row in rows[1:] if row[0] == "明细"] == ["离职同事"]


# --------------------------------------------------------------------- 业务损益 业务
# --------------------------------------------------------------------- 订单利润明细
# --------------------------------------------------------------------- API 日期参数
class TestReportsApiDateParams:
    def test_from_to_query_aliases(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="pytest",
        )
        _direct_cost(seeded_db, order.id, "200.00", EARLY)
        post_event(
            seeded_db, order.id, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="pytest",
        )

        pnl = seeded_client.get(
            "/api/reports/monthly-pnl?from=2026-10-01&to=2026-10-31",
            headers=headers,
        )
        assert pnl.status_code == 200, pnl.text
        months = [item["month"] for item in pnl.json()["items"]]
        assert months == ["2026-10"]

        profit = seeded_client.get(
            "/api/reports/order-profit?from=2026-10-01&to=2026-10-31",
            headers=headers,
        )
        assert profit.status_code == 200, profit.text
        assert [item["trade_date"] for item in profit.json()["items"]] == ["2026-10-04"]

    def test_reports_follow_owner_and_pool_scope(self, seeded_client, seeded_db):
        mine = _order(seeded_db)
        mine.owner_id = 9
        other = _order(seeded_db)
        other.owner_id = 8
        seeded_db.flush()
        for order, amount in ((mine, "100"), (other, "200")):
            post_event(
                seeded_db, order.id, event_type="BUY", amount=amount,
                occurred_on=D, actor="pytest",
            )
            post_event(seeded_db, order.id, event_type="SELL", amount=amount, occurred_on=D, actor="pytest")

        operator = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        operator_headers = {"Authorization": f"Bearer {build_access_token(operator)}"}
        profit = seeded_client.get("/api/reports/order-profit", headers=operator_headers)
        assert profit.status_code == 200, profit.text
        assert [row["order_no"] for row in profit.json()["items"]] == [mine.order_no]

        finance = CurrentUser.build(
            id=9,
            username="finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        finance_headers = {"Authorization": f"Bearer {build_access_token(finance)}"}
        funds = seeded_client.get("/api/reports/daily-funds", headers=finance_headers)
        assert funds.status_code == 404

    def test_report_export_is_csv_and_viewer_cannot_export(
        self, seeded_client, headers, viewer_headers
    ):
        exported = seeded_client.get(
            "/api/reports/order-profit/export.csv",
            params={"from": "2026-10-01", "to": "2026-10-31"},
            headers=headers,
        )
        assert exported.status_code == 200, exported.text
        assert exported.headers["content-type"].startswith("text/csv")
        assert "attachment" in exported.headers["content-disposition"]
        header = exported.content.decode("utf-8-sig").splitlines()[0].split(",")
        assert header[0] == "行类型"
        # 2026-10-29 起表头用「列表字段」的中文列名：已登记列不再出现英文键。
        # 该用例的时间窗内无订单明细，表头由合计行字段构成，故只断言中文口径。
        assert "收入" in header
        assert "income" not in header

        denied = seeded_client.get(
            "/api/reports/order-profit/export.csv", headers=viewer_headers
        )
        assert denied.status_code == 403

    def test_scoped_business_pnl_hides_foreign_rebates(self, seeded_db):
        foreign_order = _order(seeded_db)
        foreign_order.owner_id = 8
        seeded_db.flush()
        seeded_db.add(
            RebateRecord(
                rebate_no="RB-R5-SCOPE",
                source_order_id=foreign_order.id,
                rebate_type="SELL",
                amount=to_money("500"),
                collected_on=D,
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()
        scoped = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )

        data = business_pnl_report(seeded_db, user=scoped)
        assert all(row["order_type"] != foreign_order.order_type for row in data["items"])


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
            order_type="HS",
            trade_date=date(2026, 10, 4),
            actor="pytest",
            account_id=account.id,
        )
        post_event(
            seeded_db,
            order.id,
            event_type="BUY",
            amount="1000.00",
            occurred_on=date(2026, 10, 4),
            actor="pytest",
        )
        post_event(seeded_db, order.id, event_type="SELL", amount="1500", occurred_on=D, actor="pytest")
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

    def test_business_pnl_legacy_rebate_columns_are_removed(self, seeded_db):
        """11-05 二次裁决：结算展示列下线，返点金额全站只认 amount。"""
        data = business_pnl_report(seeded_db)
        for item in data["items"]:
            assert {"main_income", "cost", "main_profit"} <= set(item)
            for key in ("settled_rebate", "uncollected_rebate", "full_income"):
                assert key not in item
        for key in ("settled_rebate", "uncollected_rebate", "full_income"):
            assert key not in data["total"]

    def test_order_profit_totals_are_consistent(self, seeded_db):
        data = order_profit_detail(seeded_db)
        for item in data["items"]:
            # 净利 = 资金明细所有收入 − 所有支出（11-05 裁决）；
            # 返点独立成列、不进净利。
            assert item["net_profit"] == (
                item["income"] - item["cost"]
            )

    def test_commission_drills_down_to_orders(self, seeded_db):
        data = commission_reconciliation(seeded_db)
        assert set(data["total"]) == {"order_count", "profit_base"}
        for order in data["order_groups"]:
            assert order["orders"]
            assert sum(o["profit_base"] for o in order["orders"]) == order["profit_base"]
        assert data["total"]["order_count"] == len(data["order_groups"])


# ----------------------------------------------------- 覆盖补口：池作用域与日期窗口
from app.finance.rebate.rebate_create import create_rebate  # noqa: E402
from app.operations.reports.export import report_for_export  # noqa: E402
from app.operations.router import business_pnl  # noqa: E402


def _pool1_user(seeded_db) -> CurrentUser:
    """真实 User 行 + 仅授权池 1 的 CurrentUser（orders.owner_id 有 FK 约束）。"""
    from app.core.tokens import hash_password
    from app.domain.users import User

    row = User(
        username=f"r2scope-{uuid4().hex[:8]}",
        display_name="月度损益 Scope",
        password_hash=hash_password("scope-pass-123"),
        role="OPERATOR",
        owner_scope="SELF",
        pool_ids=[1],
        team_ids=[],
        is_active=True,
    )
    seeded_db.add(row)
    seeded_db.flush()
    return CurrentUser(
        id=row.id,
        username=row.username,
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset({1}),
        owner_scope="SELF",
    )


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
        seeded_db, order_type="HS", trade_date=D, actor="pytest",
        account_id=account_id,
    )
    order.owner_id = user.id
    seeded_db.flush()
    late = date(2026, 11, 20)
    # 窗口 [2026-10-01, 2026-10-31] 两侧各一笔返点：早于 from / 晚于 to
    create_rebate(
        seeded_db, source_order_id=order.id, rebate_type="BUY",
        amount=Decimal("30"), collected_on=EARLY, actor="pytest",
    )
    create_rebate(
        seeded_db, source_order_id=order.id, rebate_type="BUY",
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


def test_visible_order_profit_is_complete_while_studio_amounts_follow_pool_scope(seeded_db):
    from app.operations.data_center import data_center_summary

    user = _pool1_user(seeded_db)
    order = _order(seeded_db, trade_date=D)
    order.owner_id = user.id
    seeded_db.flush()
    post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, pool_id=1, actor="pytest")
    post_event(seeded_db, order.id, event_type="SELL", amount="300", occurred_on=D, pool_id=2, actor="pytest")
    for pool_id, amount in ((1, "20"), (2, "90")):
        create_cashflow(seeded_db, pool_id=pool_id, occurred_on=D, direction="IN", ledger_type="STUDIO",
            accounting_attribute="SELF_REVENUE", category="OTHER", amount=amount, actor="pytest")

    assert order_profit_detail(seeded_db, user=user)["total"]["net_profit"] == Decimal("200.00")
    assert business_pnl_report(seeded_db, user=user)["total"]["main_profit"] == Decimal("200.00")
    monthly = _month_item(monthly_pnl_report(seeded_db, from_date=D, to_date=D, user=user), "2026-10")
    assert monthly["sales_income"] == Decimal("300.00")
    assert monthly["studio_other_income"] == Decimal("20.00")
    assert monthly["operating_profit"] == Decimal("220.00")
    summary = data_center_summary(seeded_db, from_date=D, to_date=D, user=user)
    assert summary["account_sale_profit"] == Decimal("200.00")
    assert summary["studio_other_income"] == Decimal("20.00")
    assert summary["profit"] == Decimal("220.00")


def test_report_for_export_monthly_pnl_and_order_profit(seeded_db):
    """导出统一入口：monthly-pnl / business-pnl / order-profit 三个分支。"""
    monthly = report_for_export(seeded_db, "monthly-pnl", user=None)
    assert "items" in monthly
    business = report_for_export(seeded_db, "business-pnl", user=None)
    assert "items" in business
    profit = report_for_export(seeded_db, "order-profit", user=None)
    assert "items" in profit


def test_router_business_pnl_endpoint(seeded_db):
    out = business_pnl(db=seeded_db, user=None, from_date=None, to_date=None)
    assert "items" in out
