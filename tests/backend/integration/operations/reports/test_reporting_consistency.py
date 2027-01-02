"""REPORT-01：核对同日一致与跨期各自的日期口径。"""
from __future__ import annotations

from uuid import uuid4

from datetime import date, datetime
from decimal import Decimal

import pytest
from integration.shared.query_counts import count_selects

from app.business.orders.event_processing.event_scenarios import HistoricalEvent
from app.business.orders.event_processing import events
from app.business.orders.creation.create import create_order
from app.business.inventory.account_create import create_account
from app.business.profit_allocation.write import set_allocations
from app.operations.data_center import data_center_summary
from app.operations.reports.analysis import analysis_report
from app.operations.reports.profit import order_profit_detail
from app.operations.reports.business_pnl import business_pnl_report
from app.operations.reports.monthly_pnl import monthly_pnl_report
from app.operations.reports.daily_pnl import daily_pnl_report
from app.operations.reports.commission import commission_reconciliation
from app.finance.cashflow.writes.create import create_cashflow

TODAY = date(2026, 10, 17)


@pytest.mark.parametrize("report", ["data_center", "daily_pnl", "commission"])
def test_report_reuses_order_queries_within_request(seeded_db, report):
    account = create_account(seeded_db, game_account="report-batch", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, account_id=account.id, actor="pytest")
    for kind, amount in [("BUY", "100.00"), ("SELL", "160.01")]:
        events.post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=TODAY, actor="pytest")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}])
    with count_selects(seeded_db) as queries:
        if report == "data_center":
            result = data_center_summary(seeded_db, from_date=TODAY, to_date=TODAY)
            assert result["account_sale_profit"] == result["profit"] == Decimal("60.01")
        elif report == "daily_pnl":
            day = daily_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY, user=None)["items"][0]
            assert (day["outbound_order_count"], day["recognized_order_count"], day["outbound_profit"]) == (1, 1, Decimal("60.01"))
        else:
            result = commission_reconciliation(seeded_db, from_date=TODAY, to_date=TODAY)
            assert result["order_groups"][0]["outbound_date"] == TODAY
            assert result["total"]["profit_base"] == Decimal("60.01")
    assert queries.total() > 0
    assert queries.total() - len(queries) == 0
    if report == "data_center":
        assert result["sold_cost"] == Decimal("100.00")
    if report == "daily_pnl":
        # 客户与需求的可见范围独立过滤，按日计数合在一次读取里。
        assert sum("customers.created_at" in sql or "customer_leads.created_at" in sql for sql, _ in queries) == 1
    # 售出事件只选一次，日期筛选、核算、出库和分润展示共用结果。
    assert sum(sql.lower().count("order_events.occurred_on desc") for sql, _ in queries) == 1


def test_commission_reuses_entry_dates_for_losses_without_loading_full_orders(seeded_db):
    """亏损分润按入库日匹配，按售出日归期，日期和分配明细只读必要字段。"""
    from sqlalchemy import event
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import OrderProfitAllocation
    from app.domain.trade_models.order import Order

    entry = date(2026, 9, 15)
    account = create_account(seeded_db, game_account="commission-dates", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=entry, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=entry, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("80"), occurred_on=TODAY, actor="pytest")
    # 九月入库的亏损订单适用规则一，必须逐单指定公司比例。
    set_allocations(seeded_db, order.id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": None, "role": "OWNER", "allocation_rate": "50"},
    ])
    account.inventory_entry_at = datetime(2026, 9, 15, 13, 30)
    seeded_db.flush()
    seeded_db.expunge_all()
    loaded = set()

    def track_load(_session, instance):
        if isinstance(instance, (Order, Account, OrderProfitAllocation)):
            loaded.add(type(instance).__name__)

    event.listen(seeded_db, "loaded_as_persistent", track_load)
    try:
        with count_selects(seeded_db) as queries:
            result = commission_reconciliation(seeded_db, from_date=TODAY, to_date=TODAY)
    finally:
        event.remove(seeded_db, "loaded_as_persistent", track_load)
    row, = result["order_groups"]
    assert (row["inventory_date"], row["outbound_date"], row["profit_base"]) == (entry, TODAY, Decimal("-20"))
    assert sum("stocks.inventory_entry_at" in sql for sql, _ in queries) == 1
    assert not loaded


@pytest.mark.parametrize("report", ["page", "full", "business", "analysis"])
def test_profit_reports_reuse_sale_date_for_filter_and_result(seeded_db, report):
    """订单利润、业务损益和经营分析在日期筛选、分页与展示中只取一次有效售出日。"""
    bought = date(2026, 9, 30)
    for sold, amount in [(bought, "200"), (TODAY, "160.01"), (TODAY, "80")]:
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=bought, actor="pytest")
        events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=bought, actor="pytest")
        events.post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal(amount), occurred_on=sold, actor="pytest")

    with count_selects(seeded_db) as queries:
        if report == "analysis":
            row, = analysis_report(seeded_db, "efficiency", TODAY, TODAY, None)
            assert (row["count"], row["profit"], row["days"]) == (2, Decimal("40.01"), 17)
        elif report == "business":
            total = business_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)["total"]
            assert (total["order_count"], total["main_profit"]) == (2, Decimal("40.01"))
        else:
            result = order_profit_detail(
                seeded_db, from_date=TODAY, to_date=TODAY, limit=1 if report == "page" else None,
            )
            assert (result["count"], result["total"]["net_profit"]) == (2, Decimal("40.01"))
            assert {row["sale_date"] for row in result["items"]} == {"2026-10-17"}
            if report == "page":
                assert [row["net_profit"] for row in result["items"]] == [Decimal("-20.00")]
            else:
                assert len(result["items"]) == 2
    # 按订单主键去重，取消或下架等无售出事件的订单不会合并到同一空键。
    assert sum(sql.lower().count("distinct on (orders.id)") * n for (sql, _), n in queries.items()) == 1
    assert sum(sql.lower().count("left outer join order_events") * n for (sql, _), n in queries.items()) == 1
    assert sum(sql.lower().count("order_events.occurred_on desc") * n for (sql, _), n in queries.items()) == 1


def test_analysis_groups_keep_snapshots_buyers_and_owners_without_unrelated_joins(seeded_db, seeded_client, headers):
    """经营分析按维度关联账号或负责人，保留快照优先级、复购和亏损统计。"""
    from app.domain.parties import Customer, OrderCustomerRole

    from app.operations.reports.analysis import analysis_orders

    buyer = Customer(customer_no="analysis-buyer", display_name="复购买家", owner_id=1)
    seeded_db.add(buyer)
    seeded_db.flush()
    for index, sale in enumerate(("150", "80")):
        account = create_account(seeded_db, game_account=f"analysis-{index}", business_mode="SELF",
                                 inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 10 + index), form_extra={"business_responsible_ids": [1]},
                             account_id=account.id, actor="pytest")
        events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=TODAY, actor="pytest")
        events.post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal(sale), occurred_on=TODAY, actor="pytest")
        account.game_type, account.channel_region = "current-game", "current-channel"
        order.account_snapshot = {"game_type": "old-game", "channel_region": ""}
        seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=buyer.id, role="BUYER"))
    seeded_db.flush()
    coverage = {}
    assert analysis_report(seeded_db, "ranking", TODAY, TODAY, None, coverage=coverage) == []
    assert coverage == {"orders": 0, "profit": Decimal("0"), "pending": 0, "unconfigured": 2}
    assert analysis_report(seeded_db, "performance", TODAY, TODAY, None) == []
    cycles = analysis_orders(seeded_db, "efficiency", "HS", TODAY, TODAY, None, cycle=True)
    assert [row["days"] for row in cycles] == [7, 6]
    assert analysis_report(seeded_db, "efficiency", TODAY, TODAY, None)[0]["days"] == Decimal("6.50")
    monthly = seeded_client.get("/api/reports/analysis", headers=headers, params={
        "dimension": "efficiency", "from": TODAY, "to": TODAY, "limit": 1, "offset": 1,
    }).json()
    for dimension, group in [("game", "old-game"), ("channel", "current-channel")]:
        report = seeded_client.get("/api/reports/order-profit", headers=headers, params={
            dimension: group, "from": TODAY, "to": TODAY, "limit": 1, "offset": 1,
        }).json()
        month, = report["months"]
        assert month["month"] == TODAY.isoformat()[:7]
        assert month["count"] == report["count"] == 2
        assert Decimal(month["amount"]) == Decimal(report["total"]["net_profit"]) == 30
    point, = monthly["cycle_months"]
    orders = seeded_client.get("/api/reports/analysis-orders", headers=headers, params={
        "dimension": "efficiency", "group": "", "cycle": True, "from": TODAY, "to": TODAY,
    }).json()
    assert point == {"month": TODAY.isoformat()[:7], "count": len(orders), "total_days": sum(order["days"] for order in orders)}
    assert point["count"] == 2 and point["total_days"] == 13
    trend = seeded_client.get("/api/reports/analysis", headers=headers, params={
        "dimension": "risk", "from": TODAY, "to": TODAY, "limit": 1, "offset": 1,
    }).json()
    assert trend["items"] == []
    day, = trend["loss_days"]
    details = seeded_client.get("/api/reports/loss-orders", headers=headers, params={"day": day["day"]}).json()
    assert day["day"] == TODAY.isoformat()
    assert day["count"] == len(details) == 1
    assert Decimal(day["profit"]) == sum(Decimal(row["profit"]) for row in details) == Decimal("-20")
    for dimension, label in (("game", "old-game"), ("channel", "current-channel"),
                             ("customer", "期内复购"), ("risk", "HS")):
        with count_selects(seeded_db) as queries:
            row, = analysis_report(seeded_db, dimension, TODAY, TODAY, None)
        if dimension in ("game", "channel"):
            from app.operations.reports.export import profit_csv_file
            args = dict(from_date=TODAY, to_date=TODAY, user=None, **{dimension: label})
            page = order_profit_detail(seeded_db, limit=1, **args)
            assert (page["count"], page["total"]["net_profit"]) == (row["count"], row["profit"])
            output, meta = profit_csv_file(seeded_db, sort_desc=True, **args)
            with output:
                assert page["items"][0]["order_no"] in output.read().decode("utf-8")
            assert meta["row_count"] == 2
            from sqlalchemy import select
            from app.domain.foundation import AuditLog
            exported = seeded_client.get("/api/reports/order-profit/export.csv", headers=headers,
                                         params={dimension: label, "order_type": "HS", "from": TODAY, "to": TODAY})
            assert exported.status_code == 200
            audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REPORT_EXPORT").order_by(AuditLog.id.desc()).limit(1))
            assert (audit.after_json[dimension], audit.after_json["order_type"]) == (label, "HS")
            assert order_profit_detail(seeded_db, **{**args, dimension: "other"})["count"] == 0
        detail, = analysis_orders(seeded_db, dimension, label, TODAY, TODAY, None)
        assert (detail["income"], detail["cost"], detail["profit"]) == (80, 100, -20)
        if dimension == "customer":
            assert row["buyer_count"] == 1
            period = {"from": TODAY, "to": TODAY, "group": label}
            buyers = seeded_client.get("/api/reports/customer-buyers", params=period, headers=headers)
            assert buyers.status_code == 200, buyers.text
            assert buyers.json() == [{"customer_id": buyer.id, "name": "复购买家", "customer_no": "analysis-buyer", "count": 2}]
            orders = seeded_client.get("/api/reports/analysis-orders", headers=headers,
                                       params={**period, "dimension": "customer", "customer_orders": True})
            assert orders.status_code == 200, orders.text
            filters = {**period, "dimension": "customer", "customer_orders": True}
            for customer_id, expected in [(buyer.id, orders.json()), (buyer.id + 10000, [])]:
                scoped = seeded_client.get("/api/reports/analysis-orders", headers=headers, params={**filters, "customer_id": customer_id})
                assert scoped.status_code == 200 and scoped.json() == expected
            from app.core.security import CurrentUser
            from app.operations.reports.analysis import customer_buyers
            viewer = CurrentUser(id=1, username="scope-test", pool_ids=frozenset({1}),
                                 permissions=frozenset({"finance.read", "customer.read", "report.profit.read"}))
            buyer.owner_id = None
            seeded_db.flush()
            assert customer_buyers(seeded_db, label, TODAY, TODAY, viewer) == [
                {"customer_id": None, "customer_no": None, "name": None, "count": 2}]
            assert analysis_orders(seeded_db, "customer", label, TODAY, TODAY, viewer,
                                   customer_orders=True, customer_id=buyer.id) == []
            assert customer_buyers(seeded_db, "成交买家", TODAY, TODAY, viewer) == [
                {"customer_id": None, "customer_no": None, "name": None, "count": 2}]
            buyer.owner_id = 1
            seeded_db.flush()
            assert len(orders.json()) == row["count"]
            assert {Decimal(item["profit"]) for item in orders.json()} == {Decimal("-20"), Decimal("50")}
        assert row["name"] == label
        assert row["kind"] == ("HS" if dimension == "performance" else None)
        assert (row["count"], row["profit"], row["losses"]) == (
            (1, Decimal("-20"), 1) if dimension == "risk" else (2, Decimal("30"), 1)
        )
        sql = " ".join(statement.lower() for statement, _ in queries)
        if dimension not in ("ranking", "performance"):
            assert "join users " not in sql
        if dimension not in ("game", "channel"):
            assert "join stocks " not in sql


    later = date(2026, 11, 3)
    account = create_account(seeded_db, game_account="cross-month-buyer", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=later, account_id=account.id, form_extra={"business_responsible_ids": [1]}, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "90")]:
        events.post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=later, actor="pytest")
    seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=buyer.id, role="BUYER"))
    seeded_db.flush()
    report = seeded_client.get("/api/reports/analysis", headers=headers, params={
        "dimension": "customer", "from": TODAY, "to": later, "limit": 1, "offset": 1,
    }).json()
    assert report["distinct_buyers"] == 1
    assert report["buyer_months"] == [{"month": "2026-10", "count": 1}, {"month": "2026-11", "count": 1}]
    start = date(2026, 11, 1)
    listed, = customer_buyers(seeded_db, "成交买家", start, later, viewer)
    items = analysis_orders(seeded_db, "customer", "成交买家", start, later, viewer, customer_orders=True, customer_id=listed["customer_id"])
    assert listed["count"] == len(items) == 1 and items[0]["id"] == order.id
    loss, = analysis_orders(seeded_db, "risk", "", start, later, None)
    assert loss["id"] == order.id and loss["profit"] == -10


def test_in_transit_cost_excludes_order_deposit_across_reports(seeded_db):
    """在库订单关联押金只计入押金占用，经营分析、每日经营、数据中心使用同一库存成本。"""
    from integration.shared.deposit_test_data import deposit_counterparty
    from app.finance.deposits.writes import create_deposit

    today = date.today()
    account = create_account(seeded_db, game_account="stock-deposit", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=today, account_id=account.id, actor="pytest")
    account.channel_region = "stock-channel"
    account.inventory_entry_at = datetime.combine(today, datetime.min.time())
    events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="3000", occurred_on=today, actor="pytest")
    create_deposit(seeded_db, source_order_id=order.id, counterparty_id=deposit_counterparty(seeded_db),
                   pool_id=1, amount="500", paid_on=today, actor="pytest")
    seeded_db.flush()

    day, = daily_pnl_report(seeded_db, from_date=today, to_date=today, user=None)["items"]
    assert day["inbound_occupied"] == Decimal("3000")
    center = data_center_summary(seeded_db, from_date=today, to_date=today)
    assert (center["in_transit_cost"], center["deposit_held"]) == (Decimal("3000"), Decimal("500"))
    from app.operations.reports.analysis import analysis_orders
    for dimension, stock_group in (("stock", "game"), ("stock", "channel"), ("age", "game")):
        with count_selects(seeded_db) as queries:
            row, = analysis_report(seeded_db, dimension, today, today, None, stock_group=stock_group)
        assert sum(queries.values()) == 1, "在库范围和在途成本应从同一查询读取"
        if stock_group == "channel":
            assert row["key"] == "stock-channel"
        detail, = analysis_orders(seeded_db, dimension, row["key"], today, today, None, stock_group=stock_group)
        assert (detail["id"], detail["cost"], detail["day"]) == (order.id, row["cost"], today)
        assert analysis_orders(seeded_db, dimension, row["key"], today, today, None, overdue=True, stock_group=stock_group) == []
        assert row["cost"] == Decimal("3000")


def test_cross_month_order_profit_is_grouped_by_sale_date(seeded_db):
    buy_date, sale_date = date(2026, 9, 20), date(2026, 10, 2)
    account = create_account(seeded_db, game_account="cross-month-sale", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=buy_date, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=buy_date, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("160"), occurred_on=sale_date, actor="pytest")

    september = order_profit_detail(seeded_db, from_date=buy_date, to_date=buy_date)
    october = order_profit_detail(seeded_db, from_date=sale_date, to_date=sale_date)
    assert september["items"] == []
    assert october["total"]["net_profit"] == Decimal("60.00")
    assert business_pnl_report(seeded_db, from_date=sale_date, to_date=sale_date)["total"]["main_profit"] == Decimal("60.00")
    assert data_center_summary(seeded_db, from_date=sale_date, to_date=sale_date)["account_sale_profit"] == Decimal("60.00")
    month = monthly_pnl_report(seeded_db, from_date=sale_date, to_date=sale_date)
    assert month["total"]["operating_profit"] == Decimal("60.00")
    daily = daily_pnl_report(seeded_db, from_date=buy_date, to_date=sale_date, user=None)["items"]
    assert [(item["date"], item["order_count"], item["recognized_order_count"], item["net_profit"]) for item in daily] == [
        (sale_date.isoformat(), 0, 1, Decimal("60.00")),
        (buy_date.isoformat(), 1, 0, Decimal("0")),
    ]
    stock = create_account(seeded_db, game_account="cross-month-stock", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    stock_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=buy_date, account_id=stock.id, actor="pytest")
    events.post_event(seeded_db, stock_order.id, pool_id=1, event_type="BUY", amount=Decimal("120"), occurred_on=buy_date, actor="pytest")
    account.inventory_entry_at = datetime.combine(buy_date, datetime.min.time())
    stock.inventory_entry_at = datetime(2026, 9, 21)
    seeded_db.flush()
    by_day = {item["date"]: item for item in daily_pnl_report(seeded_db, from_date=buy_date, to_date=sale_date, user=None)["items"]}
    assert (by_day[buy_date.isoformat()]["inbound_order_count"], by_day[buy_date.isoformat()]["inbound_occupied"]) == (1, Decimal("0"))
    assert (by_day["2026-09-21"]["inbound_order_count"], by_day["2026-09-21"]["inbound_occupied"]) == (1, Decimal("120"))
    assert (by_day[sale_date.isoformat()]["outbound_order_count"], by_day[sale_date.isoformat()]["outbound_profit"]) == (1, Decimal("60"))
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}])
    assert commission_reconciliation(seeded_db, from_date=buy_date, to_date=buy_date)["order_groups"] == []
    assert commission_reconciliation(seeded_db, from_date=sale_date, to_date=sale_date)["total"]["profit_base"] == Decimal("60.00")


def test_loss_analysis_keeps_system_offsale_without_sale_event(seeded_db):
    """亏损筛选保留无售出事件的本系统下架单，取整单收支并按下架日归期。"""
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.core.security import DEV_USERS

    entered, retired = date(2026, 11, 1), date(2026, 12, 3)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=entered, actor="pytest",
                         account_snapshot={"game_account": "loss-without-sale"})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=entered,
                    actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=retired, unlisted_at="2026-12-03T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.flush()
    assert analysis_report(seeded_db, "risk", entered, entered, None) == []
    days = {}
    row, = analysis_report(seeded_db, "risk", retired, retired, None, loss_days=days)
    assert (row["name"], row["count"], row["profit"]) == ("DG", 1, Decimal("-20"))
    assert days == {retired: {"day": retired, "count": 1, "profit": Decimal("-20")}}
    assert analysis_report(seeded_db, "risk", None, None, None) == [row]


def test_system_offsale_consignment_profit_is_recognized_on_offsale_date(seeded_db, seeded_client, headers):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.core.security import DEV_USERS
    from app.finance.rebates.rebate_create import create_rebate

    rebate_date, offsale_date = date(2026, 11, 1), date(2026, 12, 3)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=rebate_date, actor="pytest",
                         account_snapshot={"game_account": "offsale-profit-recognition"})
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="100",
                  collected_on=rebate_date, actor="pytest")
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=rebate_date,
                    actor="pytest", direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    assert order_profit_detail(seeded_db)["items"] == []
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=offsale_date, unlisted_at="2026-12-03T12:00")
    inventory_offsale(order.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.flush()

    assert order_profit_detail(seeded_db, from_date=rebate_date, to_date=date(2026, 11, 30))["items"] == []
    detail = order_profit_detail(seeded_db, from_date=offsale_date, to_date=offsale_date)
    assert [(row["order_id"], row["sale_date"], row["net_profit"]) for row in detail["items"]] == [
        (order.id, "2026-12-03", Decimal("80.00"))
    ]
    assert detail["total"]["income"] == Decimal("100.00")
    assert detail["total"]["cost"] == Decimal("20.00")
    assert detail["total"]["rebate"] == Decimal("100.00")
    assert business_pnl_report(seeded_db, from_date=offsale_date, to_date=offsale_date)["total"]["main_profit"] == Decimal("80.00")
    assert data_center_summary(seeded_db, from_date=offsale_date, to_date=offsale_date)["account_sale_profit"] == Decimal("80.00")
    month = monthly_pnl_report(seeded_db, from_date=offsale_date, to_date=offsale_date)
    assert [(item["month"], item["operating_profit"], item["rebate_income"]) for item in month["items"]] == [
        ("2026-12", Decimal("80.00"), Decimal("100.00"))
    ]
    assert month["total"]["net_profit"] == Decimal("80.00")
    daily = daily_pnl_report(seeded_db, from_date=offsale_date, to_date=offsale_date, user=None)["items"]
    assert (daily[0]["outbound_order_count"], daily[0]["outbound_profit"]) == (1, Decimal("80.00"))
    assert commission_reconciliation(seeded_db, from_date=offsale_date, to_date=offsale_date)["order_groups"] == []
    seeded_db.commit()
    ledger = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers)
    assert ledger.status_code == 200, ledger.text
    assert ledger.json()["items"][0]["consignment_profit_recognition_date"] == "2026-12-03"
    report = seeded_client.get("/api/reports/order-profit", params={"from": "2026-12-03", "to": "2026-12-03"}, headers=headers)
    assert report.status_code == 200, report.text
    assert report.json()["items"][0]["sale_date"] == "2026-12-03"
    exported = seeded_client.get("/api/reports/order-profit/export.csv", params={"from": "2026-12-03", "to": "2026-12-03"}, headers=headers)
    assert exported.status_code == 200, exported.text
    assert "核算日期" in exported.text and "2026-12-03" in exported.text


@pytest.mark.parametrize("bad_state", [
    "missing_date", "invalid_date", "invalid_time", "timezone_offset", "timezone_z",
    "wrong_scope", "in_stock", "active", "other_type",
])
def test_system_offsale_profit_requires_valid_retired_consignment(seeded_db, bad_state):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.core.security import DEV_USERS
    from app.domain.trade_models.account import Account

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
                         account_snapshot={"game_account": f"invalid-offsale-{bad_state}"})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=TODAY,
                    actor="pytest", direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="20")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=TODAY, unlisted_at="2026-10-17T12:00"),
                      seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    if bad_state == "missing_date":
        order.form_extra = {**order.form_extra, "platform_unlisted_at": None}
    elif bad_state == "invalid_date":
        order.form_extra = {**order.form_extra, "platform_unlisted_at": "2026-02-30T12:00"}
    elif bad_state == "invalid_time":
        order.form_extra = {**order.form_extra, "platform_unlisted_at": "2026-10-17T99:99"}
    elif bad_state == "timezone_offset":
        order.form_extra = {**order.form_extra, "platform_unlisted_at": "2026-10-17T12:00:00+08:00"}
    elif bad_state == "timezone_z":
        order.form_extra = {**order.form_extra, "platform_unlisted_at": "2026-10-17T12:00:00Z"}
    elif bad_state == "wrong_scope":
        order.form_extra = {**order.form_extra, "platform_unlist_scope": "PLATFORM"}
    elif bad_state == "in_stock":
        seeded_db.get(Account, order.account_id).status = "WAITING"
    elif bad_state == "active":
        order.status = "ACTIVE"
    else:
        order.order_type = "HS"
    seeded_db.flush()
    assert order_profit_detail(seeded_db)["items"] == []
    assert business_pnl_report(seeded_db)["total"]["main_profit"] == Decimal("0")
    assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == Decimal("0")
    assert data_center_summary(seeded_db)["account_sale_profit"] == Decimal("0")


@pytest.mark.parametrize("local_time", ["2026-10-17", "2026-10-17 12:00:00", "2026-10-17T12:00:30.123456"])
def test_system_offsale_profit_keeps_valid_historical_local_times(seeded_db, local_time):
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.core.security import DEV_USERS

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
                         account_snapshot={"game_account": f"local-offsale-{local_time}"})
    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=TODAY, actor="pytest",
                    direction="IN", category="OTHER", accounting_attribute="OTHER_INCOME", amount="20")
    inventory_offsale(order.id, InventoryOffsaleIn(reason="结束代挂", occurred_on=TODAY, unlisted_at="2026-10-17T12:00"),
                      seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    order.form_extra = {**order.form_extra, "platform_unlisted_at": local_time}
    seeded_db.flush()
    rows = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)["items"]
    assert [(row["order_id"], row["sale_date"], row["net_profit"]) for row in rows] == [(order.id, "2026-10-17", Decimal("20"))]


@pytest.mark.parametrize("inconsistent_state", ["returned", "stock_flag", "void_account"])
def test_consignment_sale_profit_requires_sold_inventory_state(seeded_db, seeded_client, headers, inconsistent_state):
    from app.domain.trade_models.account import Account
    from app.shared.orders.order_amounts import order_cashflow_profit

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
                         account_snapshot={"game_account": f"inconsistent-sale-{inconsistent_state}"})
    sale, _ = events.post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1600", occurred_on=TODAY, actor="pytest")
    seeded_db.commit()
    account = seeded_db.get(Account, order.account_id)
    if inconsistent_state == "returned":
        refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "CANCEL", "amount": "600", "occurred_on": "2026-10-17", "offset_event_id": sale.id,
                  "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
        assert refund.status_code == 201, refund.text
        seeded_db.refresh(order)
        seeded_db.refresh(account)
        assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
        order.status = "COMPLETED"  # 模拟历史订单状态未随回库同步。
    elif inconsistent_state == "stock_flag":
        account.status = "WAITING"
    elif inconsistent_state == "void_account":
        account.status = "VOID"
    seeded_db.flush()
    assert order_cashflow_profit(seeded_db, order.id) == (Decimal("1000") if inconsistent_state == "returned" else Decimal("1600"))
    assert order_profit_detail(seeded_db)["items"] == []
    assert business_pnl_report(seeded_db)["total"]["main_profit"] == Decimal("0")
    assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == Decimal("0")
    summary = data_center_summary(seeded_db)
    assert summary["account_sale_profit"] == Decimal("0")
    day = next(item for item in daily_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY, user=None)["items"] if item["date"] == TODAY.isoformat())
    assert day["outbound_profit"] == Decimal("0")
    if inconsistent_state in {"returned", "stock_flag", "void_account"}:
        assert day["outbound_order_count"] == 0
    if inconsistent_state == "returned":
        assert summary["in_transit_cost"] == Decimal("-1000")
    seeded_db.commit()
    ledger = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers)
    assert ledger.status_code == 200, ledger.text
    assert ledger.json()["items"][0]["consignment_profit_recognition_date"] is None


def test_historical_unbound_consignment_sale_keeps_profit_recognition(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
                         bind_inventory=False, imported_order_no="DG0997")
    assert order.account_id is None
    events.post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="300", occurred_on=TODAY,
                      actor="pytest", history=HistoricalEvent())

    detail = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)
    assert [(row["order_id"], row["net_profit"]) for row in detail["items"]] == [(order.id, Decimal("300"))]
    assert business_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)["total"]["main_profit"] == Decimal("300")
    assert monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)["total"]["operating_profit"] == Decimal("300")
    assert data_center_summary(seeded_db, from_date=TODAY, to_date=TODAY)["account_sale_profit"] == Decimal("300")
    seeded_db.commit()
    ledger = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers)
    assert ledger.status_code == 200, ledger.text
    assert ledger.json()["items"][0]["consignment_profit_recognition_date"] == TODAY.isoformat()


def test_installment_payment_after_sale_month_is_reported_in_sale_month(seeded_db, seeded_client, headers):
    buy_date, sale_date, payment_date = date(2026, 9, 20), date(2026, 10, 2), date(2026, 11, 2)
    account = create_account(seeded_db, game_account="cross-month-installment", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=buy_date, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=buy_date, actor="pytest")
    sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "160", "down_payment": "60", "periods": 1,
        "per_period": "100", "first_due_on": payment_date.isoformat(), "paid_on": sale_date.isoformat(),
        "pool_id": 1, "operator_user_ids": [1],
    })
    assert sale.status_code == 201, sale.text
    allocation_payload = {"items": [{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}]}
    pending = seeded_client.put(f"/api/orders/{order.id}/profit-allocations", headers=headers, json=allocation_payload)
    assert pending.status_code == 422, pending.text
    assert "分期结束后才能配置分润" in pending.text
    pending_order = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
    assert pending_order["profit_allocation_allowed"] is False
    assert order_profit_detail(seeded_db, from_date=sale_date, to_date=sale_date)["items"] == []
    assert business_pnl_report(seeded_db, from_date=sale_date, to_date=sale_date)["total"]["main_profit"] == 0
    assert data_center_summary(seeded_db, from_date=sale_date, to_date=sale_date)["account_sale_profit"] == 0
    assert monthly_pnl_report(seeded_db, from_date=sale_date, to_date=sale_date)["total"]["net_profit"] == 0
    payment = seeded_client.post(f"/api/installments/{sale.json()['id']}/payments", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "amount": "100", "paid_on": payment_date.isoformat(), "period_no": 1, "pool_id": 1,
    })
    assert payment.status_code == 200, payment.text
    settled_order = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
    assert settled_order["installment_status"] == "SETTLED"
    assert settled_order["profit_allocation_allowed"] is True
    allocated = seeded_client.put(f"/api/orders/{order.id}/profit-allocations", headers=headers, json=allocation_payload)
    assert allocated.status_code == 200, allocated.text
    assert commission_reconciliation(seeded_db, order_id=order.id)["total"]["profit_base"] == Decimal("60.00")
    from sqlalchemy import select
    from app.domain.notifications import Notification
    assert seeded_db.scalar(select(Notification.id).where(
        Notification.entity_id == order.order_no, Notification.notification_type == "PROFIT_ALLOCATED",
        Notification.recipient_user_id == 1,
    )) is not None
    october = monthly_pnl_report(seeded_db, from_date=sale_date, to_date=date(2026, 10, 31))
    assert october["total"]["sales_income"] == Decimal("160.00")
    assert october["total"]["cost"] == Decimal("100.00")
    assert october["total"]["operating_profit"] == Decimal("60.00")
    assert monthly_pnl_report(seeded_db, from_date=payment_date, to_date=payment_date)["items"] == []
    sale_month = seeded_client.get("/api/reports/data-center", params={"from": "2026-10-01", "to": "2026-10-31"}, headers=headers)
    payment_month = seeded_client.get("/api/reports/data-center", params={"from": "2026-11-01", "to": "2026-11-30"}, headers=headers)
    assert sale_month.status_code == 200, sale_month.text
    assert payment_month.status_code == 200, payment_month.text
    assert sale_month.json()["account_sale_profit"] == "60.00"
    assert payment_month.json()["account_sale_profit"] == "0.00"


def test_installment_profit_waits_for_finished_contract(seeded_db, seeded_client, headers):
    from app.domain.trade_models.installment import Installment

    account = create_account(seeded_db, game_account="installment-profit-states", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=TODAY, actor="pytest")
    sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "160", "down_payment": "60", "periods": 1,
        "per_period": "100", "first_due_on": "2026-11-17", "paid_on": TODAY.isoformat(),
        "pool_id": 1, "operator_user_ids": [1],
    })
    assert sale.status_code == 201, sale.text
    contract = seeded_db.get(Installment, sale.json()["id"])
    for status in ("PENDING", "ACTIVE", "OVERDUE", "DEFAULTED", "SETTLED", "DELIVERED", "CLOSED"):
        contract.status = status
        seeded_db.flush()
        finished = status in {"SETTLED", "DELIVERED", "CLOSED"}
        detail = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)
        assert len(detail["items"]) == int(finished), status
        summary = data_center_summary(seeded_db, from_date=TODAY, to_date=TODAY)
        assert summary["account_sale_profit"] == (Decimal("-40") if finished else 0), status
        assert summary["sold_cost"] == Decimal("100"), status
        assert monthly_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)["total"]["net_profit"] == (Decimal("-40") if finished else 0), status
        assert summary["recognized_income"] == (Decimal("60") if finished else 0), status
        assert summary["recognized_expense"] == (Decimal("100") if finished else 0), status
        day = daily_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY, user=None)["items"][0]
        assert day["recognized_order_count"] == int(finished), status
        assert day["outbound_order_count"] == 1, status
        assert day["outbound_profit"] == (Decimal("-40") if finished else 0), status
    contract.status = "CANCELLED"
    seeded_db.flush()
    assert order_profit_detail(seeded_db)["items"] == []
    order.status = "COMPLETED"  # 历史已取消分期不阻碍之后的全款售出。
    seeded_db.flush()
    assert order_profit_detail(seeded_db)["items"][0]["net_profit"] == Decimal("-40")


def test_recovered_installment_can_allocate_after_close(seeded_db, seeded_client, headers):
    from app.business.installments.dispositions.recovery import recover_account
    from app.domain.trade_models.installment import Installment

    account = create_account(seeded_db, game_account="closed-installment-profit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, account_id=account.id, actor="pytest")
    events.post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=TODAY, actor="pytest")
    sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "160", "down_payment": "60", "periods": 1,
        "per_period": "100", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
        "pool_id": 1, "operator_user_ids": [1],
    })
    assert sale.status_code == 201, sale.text
    recover_account(seeded_db, sale.json()["id"], occurred_on=date(2026, 11, 20), recovery_cost=Decimal("20"),
                    actor="pytest", note="逾期回收")
    assert seeded_db.get(Installment, sale.json()["id"]).status == "CLOSED"
    allocated = seeded_client.put(f"/api/orders/{order.id}/profit-allocations", headers=headers, json={
        "items": [{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    })
    assert allocated.status_code == 200, allocated.text
    assert commission_reconciliation(seeded_db, order_id=order.id)["order_groups"]


def test_business_pnl_and_order_profit_detail_agree_on_profit(seeded_db):
    # TH 售出单：先 BUY（成本）再 SELL（收入），无返点 / 坏账，口径干净。
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest",
    )
    events.post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest",
    )
    events.post_event(
        seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("300"),
        occurred_on=TODAY, actor="pytest",
    )

    detail = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)
    business_report = business_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)

    from app.operations.reports.export import report_for_export
    for report_name, field in (("monthly-pnl", "net_profit"), ("business-pnl", "main_profit"),
                               ("order-profit", "net_profit")):
        exported = report_for_export(seeded_db, report_name, from_date=TODAY, to_date=TODAY, user=None)
        assert exported["items"]
        assert exported["total"][field] == Decimal("200.00")

    # 订单利润明细自身口径
    assert detail["total"]["income"] == Decimal("300.00")
    assert detail["total"]["cost"] == Decimal("100.00")
    assert detail["total"]["net_profit"] == Decimal("200.00")

    # 交叉一致：业务损益 的 main_* 必须与订单利润明细的合计逐项相等
    assert business_report["total"]["main_income"] == detail["total"]["income"]
    assert business_report["total"]["cost"] == detail["total"]["cost"]
    assert business_report["total"]["main_profit"] == detail["total"]["net_profit"]
    assert business_report["total"]["order_count"] == 1
    assert next(row for row in business_report["items"] if row["order_type"] == "TH")["order_count"] == 1
    # 历史无流水区间不应显示现存订单的业务类型。
    assert business_pnl_report(seeded_db, from_date=date(2000, 1, 1), to_date=date(2000, 1, 31))["items"] == []
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=date(2026, 10, 18), direction="OUT",
        category="OTHER", amount=Decimal("10"), actor="pytest", order_id=order.id,
    )
    # 跨日支出仍归售出日，两张报表对同一订单使用相同的全部收支。
    detail = order_profit_detail(seeded_db, from_date=TODAY, to_date=TODAY)
    business_report = business_pnl_report(seeded_db, from_date=TODAY, to_date=TODAY)
    assert detail["total"]["net_profit"] == Decimal("190.00")
    assert business_report["total"]["main_profit"] == Decimal("190.00")
    next_day = business_pnl_report(seeded_db, from_date=date(2026, 10, 18), to_date=date(2026, 10, 18))
    assert next_day["total"]["main_profit"] == Decimal("0.00")


def test_profit_pages_and_batched_export_keep_all_totals(seeded_db, monkeypatch):
    """利润翻页与分批 CSV 复用全期合计，页外返点、空页和同日顺序均保留。"""
    from app.finance.rebates.rebate_create import create_rebate
    from app.operations.reports import export
    from app.operations.reports.profit import profit_export_batches
    from app.settings.lists.export import build_list_csv

    for i in range(3):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        for kind, amount in (("BUY", "100"), ("SELL", "160.01")):
            events.post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount),
                              occurred_on=TODAY, actor="pytest")
        if i == 0:
            create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL",
                          amount=Decimal("3.01"), collected_on=TODAY, actor="pytest")
    args = dict(from_date=TODAY, to_date=TODAY, user=None)
    full = export.report_for_export(seeded_db, "order-profit", sort_desc=True, **args)
    for code, expected_count in (("TH", 3), ("DG", 0)):
        filtered = order_profit_detail(seeded_db, order_type=code, **args)
        assert filtered["count"] == expected_count
        output, meta = export.profit_csv_file(seeded_db, order_type=code, sort_desc=True, **args)
        assert meta["row_count"] == expected_count
        with output:
            contents = output.read().decode("utf-8")
        for item in full["items"]:
            assert (item["order_no"] in contents) == bool(expected_count)
    assert full["total"]["net_profit"] == Decimal("183.04")
    for offset in range(4):
        page = order_profit_detail(seeded_db, limit=1, offset=offset, **args)
        assert page["count"] == 3
        assert page["items"] == full["items"][offset:offset + 1]
        assert page["total"] == full["total"]
    assert business_pnl_report(seeded_db, **args)["total"]["main_profit"] == full["total"]["net_profit"]
    expected, _ = build_list_csv(seeded_db, "RPT_ORDER_PROFIT",
        [{**item, "trade_date": item["sale_date"]} for item in full["items"]],
        total={**full["total"], "personnel_cost": Decimal("0"), "order_net_profit": Decimal("183.04")})
    monkeypatch.setattr(export, "profit_export_batches",
                        lambda db, **kw: profit_export_batches(db, batch_size=1, **kw))
    output, meta = export.profit_csv_file(seeded_db, sort_desc=True, **args)
    with output:
        assert output.read() == expected.encode("utf-8")
    assert meta["row_count"] == 3


def test_raw_flows_match_balances_profit_deposit_and_commission_after_backfill(seeded_db):
    """按原始流水独立核对同日补录前后的余额、押金、利润、分润及工资应付。"""
    from sqlalchemy import select
    from integration.shared.deposit_test_data import deposit_counterparty
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.deposits.reads import deposit_held_query
    from app.finance.deposits.writes import create_deposit
    from app.finance.overview.balances import account_totals_query
    from app.finance.payroll.reading import period_commissions
    from app.shared.orders.order_amounts import order_cashflow_profit

    db = seeded_db
    day = date(2026, 11, 16)
    oid = create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                       trade_date=day, actor="pytest").id
    for kind, amount in [("BUY", "100"), ("SELL", "150")]:
        events.post_event(db, oid, pool_id=1, event_type=kind, amount=Decimal(amount),
                          occurred_on=day, actor="pytest")
    set_allocations(db, oid, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    create_deposit(db, pool_id=1, amount="12", paid_on=day, actor="pytest", counterparty_id=deposit_counterparty(db))

    def signed(flow):
        assert flow.direction in ("IN", "OUT")
        return flow.amount if flow.direction == "IN" else -flow.amount

    for expected in (50, 60):
        if expected == 60:
            create_cashflow(db, pool_id=1, order_id=oid, occurred_on=day, direction="IN",
                            category="OTHER", amount=Decimal("10"), actor="pytest")
        db.flush()
        flows = list(db.scalars(select(Cashflow).where(Cashflow.pool_id == 1)))
        profit = sum(signed(f) for f in flows if f.order_id == oid)
        assert order_cashflow_profit(db, oid) == profit == expected
        assert db.scalar(deposit_held_query(1)) == -sum(signed(f) for f in flows if f.order_id is None) == 12
        row = db.execute(account_totals_query([1], as_of=day, period_start=day)).one()
        assert row.income - row.expense + row.adjustment == sum(map(signed, flows)) == profit - 12
        employee, = period_commissions(db, day.isoformat())["items"]
        report, = order_profit_detail(db, from_date=day, to_date=day)["items"]
        assert Decimal(employee["payable"]) == Decimal(employee["orders"][0]["amount"]) == profit * Decimal(".60")
        assert report["personnel_cost"] == Decimal(employee["payable"])
        assert report["order_net_profit"] == profit * Decimal(".40")
