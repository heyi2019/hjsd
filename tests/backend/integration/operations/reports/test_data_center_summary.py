"""REPORT-01 数据中心汇总口径：售出、库存、工作室成本与利润。"""
from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.domain.foundation import Pool
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.deposits.writes import create_deposit
from app.business.orders.event_processing import events
from app.business.orders.creation.create import create_order
from app.business.inventory.account_create import create_account


TODAY = date(2026, 10, 6)


def _pool(seeded_db) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    return pool


def test_data_center_rejects_reversed_date_range(seeded_client, seeded_db, headers):
    response = seeded_client.get(
        "/api/reports/data-center",
        params={"from": "2026-10-31", "to": "2026-10-01"},
        headers=headers,
    )

    assert response.status_code == 422
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["details"] == {"from": "2026-10-31", "to": "2026-10-01"}


def test_data_center_separates_costs_and_combines_profit(seeded_client, seeded_db, headers, monkeypatch):
    sold_account = create_account(
        seeded_db,
        game_account="data-center-sold",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    sold_order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_id=sold_account.id,
    )
    events.post_event(
        seeded_db,
        sold_order.id,
        pool_id=1, event_type="BUY",
        amount=Decimal("100.00"),
        occurred_on=TODAY,
        actor="pytest",
    )
    events.post_event(
        seeded_db,
        sold_order.id,
        pool_id=1, event_type="SELL",
        amount=Decimal("160.00"),
        occurred_on=TODAY,
        actor="pytest",
    )

    inventory_account = create_account(
        seeded_db,
        game_account="data-center-inventory",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    inventory_order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_id=inventory_account.id,
    )
    events.post_event(
        seeded_db,
        inventory_order.id,
        pool_id=1, event_type="BUY",
        amount=Decimal("70.00"),
        occurred_on=TODAY,
        actor="pytest",
    )

    pool_id = _pool(seeded_db).id
    create_cashflow(
        seeded_db,
        pool_id=pool_id,
        occurred_on=TODAY,
        direction="OUT",
        accounting_attribute="OPERATING_EXPENSE",
        ledger_type="STUDIO",
        category="房租",
        amount=Decimal("30.00"),
        actor="pytest",
    )
    create_cashflow(
        seeded_db,
        pool_id=pool_id,
        occurred_on=TODAY,
        direction="IN",
        accounting_attribute="SELF_REVENUE",
        ledger_type="STUDIO",
        category="其他收入",
        amount=Decimal("20.00"),
        actor="pytest",
    )
    create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db),
        pool_id=pool_id,
        paid_on=TODAY,
        amount=Decimal("50.00"),
        actor="pytest",
    )

    # 数据中心只消费流水合计，不需要另查月报中的返点拆分。
    with monkeypatch.context() as patch:
        def unexpected_breakdown(*args, **kwargs):
            raise AssertionError("数据中心重复查询返点其中项")

        patch.setattr("app.operations.reports.monthly_pnl.active_rebate_totals_by_order", unexpected_breakdown)
        response = seeded_client.get("/api/reports/data-center", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "order_count": 2,
        "active_order_count": 1,
        "sold_cost": "100.00",
        "in_transit_cost": "70.00",
        "deposit_held": "50.00",
        "studio_cost": "30.00",
        "operating_expense": "30.00",
        "operating_profit": "50.00",
        "account_sale_profit": "60.00",
        "studio_other_income": "20.00",
        "profit": "50.00",
        "net_profit": "50.00",
        "recognized_income": "180.00",
        "recognized_expense": "130.00",
    }

    historical = {"from": "2000-01-01", "to": "2000-01-31"}
    old = seeded_client.get("/api/reports/data-center", params=historical, headers=headers).json()
    deposits = seeded_client.get("/api/deposits/page", params={"outstanding_only": True}, headers=headers).json()
    assert Decimal(old["deposit_held"]) == sum(Decimal(row["held_as_of_today"]) for row in deposits["items"]) == 50
    stocks = seeded_client.get("/api/reports/analysis", params={"dimension": "stock"}, headers=headers).json()
    assert sum(Decimal(row["cost"]) for row in stocks) == Decimal(response.json()["in_transit_cost"])
    assert old["order_count"] == old["active_order_count"] == 0
    assert Decimal(old["in_transit_cost"]) == 0

    # 最大可选截止日在按入库时间、建档时间过滤时仍包含当天。
    for endpoint, params in (("data-center", {}), ("analysis", {"dimension": "stock"}), ("daily-pnl", {})):
        url = f"/api/reports/{endpoint}"
        expected = seeded_client.get(url, params=params, headers=headers)
        bounded = seeded_client.get(url, params={**params, "to": date.max.isoformat()}, headers=headers)
        assert bounded.status_code == expected.status_code == 200, bounded.text
        assert bounded.json() == expected.json()

    installment_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
    installment_order.status = "INSTALLMENT"
    create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2000, 1, 1), actor="pytest")
    seeded_db.flush()
    period = {"trade_date_from": TODAY.isoformat(), "trade_date_to": TODAY.isoformat()}
    filtered = seeded_client.get("/api/orders", params={**period, "status": "IN_PROGRESS"}, headers=headers)
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["total"] == 2
    assert {item["id"] for item in filtered.json()["items"]} == {inventory_order.id, installment_order.id}
    summary = seeded_client.get("/api/reports/data-center", params={"from": TODAY.isoformat(), "to": TODAY.isoformat()}, headers=headers)
    assert summary.status_code == 200, summary.text
    assert summary.json()["active_order_count"] == filtered.json()["total"]
