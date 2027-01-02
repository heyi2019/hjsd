"""POOL-01 资金账户批量余额与汇总（FIN-01）。

背景：资金页 / 数据中心原先按池逐个调 `/pools/{id}/balance`（N+1），再用浮点把
卡片相加算「总余额 / 可用 / 押金」。合计属财务事实，改由服务端一次算清，
本文件锁住：

1. 批量接口每池的余额与单池端点完全一致（口径不能分叉）；
2. `totals` 与 items 的 Decimal 累加一致（不是前端那套浮点）；
3. 无池授权的账号拿到空 items 与零合计，而不是 403 或越权数据。
"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import event, select

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.overview.balances import account_totals_query, pool_balance_summary, pool_balances
from app.finance.cashflow.writes.create import create_cashflow

from integration.shared.query_counts import count_selects

TODAY = date(2026, 10, 4)


def test_period_calibrations_share_one_cashflow_scan(seeded_db):
    """期初、期末校准共用一次流水扫描，同日追加收入不被实盘覆盖。"""
    prior = TODAY - timedelta(days=1)
    _flow(seeded_db, 1, direction="IN", amount="10.00", note="实盘后追加")
    counted = _flow(seeded_db, 1, direction="OUT", amount="2.35", note="实盘已覆盖")
    for day, balance in [(prior, 50), (TODAY, 70)]:
        seeded_db.add(Reconciliation(
            pool_id=1, reconciled_on=day, account_label="测试", adjust_balance=True,
            statement_balance=balance, system_balance=0, difference=balance,
            calibration_flow_ids=[counted.id] if day == TODAY else None, status="RESOLVED", created_by="pytest", updated_by="pytest",
        ))
    seeded_db.flush()
    query = account_totals_query([1], as_of=TODAY, period_start=TODAY)
    row = seeded_db.execute(query).one()
    assert (row.opening_adjustment, row.period_adjustment, row.income - row.expense + row.adjustment) == (
        50, Decimal("22.35"), 80,
    )
    connection = seeded_db.connection()
    sql = query.compile(connection, compile_kwargs={"literal_binds": True})
    plan = connection.exec_driver_sql(f"EXPLAIN (FORMAT JSON) {sql}").scalar_one()
    nodes = [plan[0]["Plan"]]
    scans = 0
    while nodes:
        node = nodes.pop()
        scans += node.get("Relation Name") == "cashflow"
        nodes.extend(node.get("Plans", []))
    assert scans == 1

    # 全账户按日汇总后仅回查部分覆盖的实盘日，保持同日追加和两期实盘口径。
    overview = account_totals_query(None, as_of=TODAY, period_start=TODAY, include_details=True)
    opening = account_totals_query(None, as_of=TODAY, trend_opening=True)
    opening_row = next(item for item in seeded_db.execute(opening) if item.pool_id == 1)
    assert opening_row.income - opening_row.expense + opening_row.adjustment == 80
    overview_row = next(item for item in seeded_db.execute(overview) if item.pool_id == 1)
    assert (overview_row.opening_adjustment, overview_row.period_adjustment,
            overview_row.income - overview_row.expense + overview_row.adjustment) == (50, Decimal("22.35"), 80)


def test_balance_trend_batches_calibrations_and_matches_daily_balances(seeded_db, monkeypatch):
    """多日实盘共用本期流水，最新更正、同日补录和零实盘逐日与账户余额一致。"""
    from dataclasses import replace
    from app.core.security import DEV_USERS
    from app.domain.trade_models.cashflow import CalibrationCorrection
    from app.finance.overview import balance_trend

    class FixedDate(date):
        @classmethod
        def today(cls):
            return date(2026, 11, 20)

    monkeypatch.setattr(balance_trend, "date", FixedDate)
    user = replace(DEV_USERS["viewer"], pool_ids=frozenset({1}))

    def flow(day, direction, amount, **fields):
        entry = Cashflow(flow_no=f"trend-{day}-{amount}", pool_id=1, occurred_on=date(2026, 11, day),
                         direction=direction, amount=Decimal(amount), created_by="pytest", updated_by="pytest", **fields)
        seeded_db.add(entry)
        seeded_db.flush()
        return entry.id

    def calibrate(day, amount, ids=None, pool=1):
        entry = Reconciliation(
            pool_id=pool, reconciled_on=date(2026, 11, day), account_label=f"实盘{amount}",
            statement_balance=amount, system_balance=0, difference=amount, calibration_flow_ids=ids,
            adjust_balance=True, status="RESOLVED", created_by="pytest", updated_by="pytest",
        )
        seeded_db.add(entry)
        seeded_db.flush()
        return entry.id

    flow(15, "IN", "40")
    calibrate(15, 100)
    flow(16, "IN", "10")
    covered = flow(17, "OUT", "5")
    flow(17, "IN", "7", source_type="TRANSFER", source_id="1", entry_source="TRANSFER_REPAIR_COUNTED")
    flow(17, "OUT", "3")
    flow(19, "IN", "12")
    flow(20, "OUT", "1.01")
    flow(20, "OUT", "9", accounting_attribute="DEPOSIT", category="DEPOSIT_LOSS")
    with count_selects(seeded_db) as before:
        uncalibrated = balance_trend.balance_trend(seeded_db, user=user)["days"]
    assert uncalibrated[-1]["balance"] == Decimal("119.99")

    calibrate(17, 300)
    latest = calibrate(17, 110, [covered])
    for amount in (130, 120):
        seeded_db.add(CalibrationCorrection(reconciliation_id=latest, statement_balance=amount,
                                            reason="更正", created_by="pytest", updated_by="pytest"))
    calibrate(18, 0, [])
    calibrate(19, 80)
    calibrate(19, 500, pool=2)
    with count_selects(seeded_db) as after:
        days = balance_trend.balance_trend(seeded_db, user=user)["days"]
    assert [day["balance"] for day in days] == [110, 117, 0, 80, Decimal("78.99")]
    for day in days:
        row = seeded_db.execute(account_totals_query([1], as_of=day["day"])).one()
        assert day["accounts"] == [{
            "pool_id": 1, "balance": row.income - row.expense + row.adjustment,
            "adjustment": row.adjustment, "calibrated": day["day"].day in {17, 18, 19},
        }]
    assert after.total() == before.total() <= 3


def test_balance_trend_skips_cashflows_without_visible_pools(seeded_db):
    """无账户授权时只读业务周期，保留逐日零余额且不查询流水和校准。"""
    from app.core.security import DEV_USERS
    from app.finance.overview.balance_trend import balance_trend
    from app.shared.business_period import business_period, period_start_day

    start, _ = business_period(date.today(), period_start_day(seeded_db))
    with count_selects(seeded_db) as queries:
        days = balance_trend(seeded_db, user=DEV_USERS["viewer"])["days"]
    assert days[0]["day"] == start and days[-1]["day"] == date.today()
    assert all(day["accounts"] == [] and day["balance"] == Decimal("0.00") for day in days)
    assert queries.total() == 1


def test_balance_summary_reads_accounts_and_amounts_once(seeded_db):
    """一次查询返回有流水和零余额账户，按账户编号排序。"""
    ids = list(seeded_db.scalars(select(Pool.id).order_by(Pool.id)))
    _flow(seeded_db, ids[0], direction="IN", amount="12.34", note="余额汇总")
    with count_selects(seeded_db) as queries:
        items, totals = pool_balance_summary(seeded_db)
    assert [item["pool_id"] for item in items] == ids
    assert totals["available"] == Decimal("12.34")
    assert queries.total() == 1


def test_balance_aggregates_attributes_before_returning_rows(seeded_db):
    """同方向同来源的不同属性应合并，减少聚合结果且保持金额。"""
    for number, attribute, amount in [(1, "SELF_REVENUE", "10.10"), (2, "OTHER_INCOME", "20.20")]:
        seeded_db.add(Cashflow(
            flow_no=f"TEST-AGG-{number}", pool_id=1, occurred_on=TODAY,
            direction="IN", source_type="MANUAL", accounting_attribute=attribute,
            category="OTHER", amount=Decimal(amount), created_by="pytest", updated_by="pytest",
        ))
    seeded_db.flush()
    row_counts = []

    def record_rows(_conn, cursor, statement, _params, _context, _many):
        sql = statement.lower()
        if "join cashflow" in sql and "group by" in sql:
            row_counts.append(cursor.rowcount)

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_rows)
    try:
        balance = pool_balances(seeded_db, [1])[1]
    finally:
        event.remove(connection, "after_cursor_execute", record_rows)
    assert balance["income"] == Decimal("30.30")
    assert balance["available"] == Decimal("30.30")
    assert row_counts == [1]


def _flow(seeded_db, pool_id: int, *, direction: str, amount: str, note: str):
    return create_cashflow(
        seeded_db,
        pool_id=pool_id,
        occurred_on=TODAY,
        direction=direction,
        category="OPERATING",
        amount=Decimal(amount),
        note=note,
        actor="pytest",
    )


def test_batch_items_match_single_pool_and_totals_are_decimal_sums(
    seeded_client, seeded_db, headers
):
    profit_pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    assert profit_pool is not None
    _flow(seeded_db, profit_pool.id, direction="IN", amount="1200.10", note="批量入")
    _flow(seeded_db, profit_pool.id, direction="OUT", amount="200.05", note="批量出")
    # 历史押金只留存主表金额，没有对应的资金流水。
    seeded_db.add(Deposit(
        pool_id=profit_pool.id, ledger_type="STUDIO", status="PARTIALLY_LOST",
        paid_on=TODAY, paid_amount=Decimal("100"), released_on=TODAY, returned_amount=Decimal("12.50"),
        lost_on=TODAY, lost_amount=Decimal("3.75"), created_by="pytest", updated_by="pytest",
    ))
    today = date.today()
    tomorrow = today + timedelta(days=1)
    other_pool_id = seeded_db.scalar(select(Pool.id).where(Pool.code == "pool_01"))
    for paid, returned, released_on, lost, lost_on in [
        ("50", "10", tomorrow, "4", today),
        ("30", "6", today, "2", tomorrow),
    ]:
        seeded_db.add(Deposit(
            pool_id=other_pool_id, ledger_type="STUDIO", status="PARTIALLY_LOST",
            paid_on=today, paid_amount=Decimal(paid), released_on=released_on, returned_amount=Decimal(returned),
            lost_on=lost_on, lost_amount=Decimal(lost), created_by="pytest", updated_by="pytest",
        ))
    seeded_db.commit()

    batch = seeded_client.get("/api/pools/balances", headers=headers)
    assert batch.status_code == 200, batch.text
    body = batch.json()

    items_by_code = {item["pool_code"]: item for item in body["items"]}
    assert items_by_code["pool_01"]["available"] == "0.00"
    assert items_by_code["pool_01"]["deposit_held"] == "70.00"  # (50 − 4) + (30 − 6)
    assert items_by_code["pool_02"]["available"] == "1000.05"
    assert items_by_code["pool_02"]["deposit_held"] == "83.75"
    for item in body["items"]:
        single = seeded_client.get(
            f"/api/pools/{item['pool_id']}/balance", headers=headers
        )
        assert single.status_code == 200, single.text
        balance = single.json()
        assert item["pool_code"] == balance["pool_code"]
        assert "cash_balance" not in item and "cash_balance" not in balance
        assert item["available"] == balance["available"]
        assert item["deposit_held"] == balance["deposit_held"]

    totals = body["totals"]
    assert "pool_count" not in totals and "cash_balance" not in totals
    assert Decimal(totals["available"]) == sum(
        (Decimal(item["available"]) for item in body["items"]), Decimal("0")
    )
    assert Decimal(totals["deposit_held"]) == sum(
        (Decimal(item["deposit_held"]) for item in body["items"]), Decimal("0")
    )


def test_account_without_pool_scope_gets_empty_batch(seeded_client, viewer_headers):
    response = seeded_client.get("/api/pools/balances", headers=viewer_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["items"] == []
    assert Decimal(body["totals"]["available"]) == Decimal("0")


def test_finance_overview_respects_pool_and_inventory_scope(seeded_client, seeded_db, headers, viewer_headers):
    from app.business.inventory.account_create import create_account

    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    _flow(seeded_db, pool.id, direction="IN", amount="1200.10", note="不可见账户")
    visible = create_account(seeded_db, game_account="visible-overview", actor="viewer", business_mode="SELF", inventory_type="RECOVERY")
    hidden = create_account(seeded_db, game_account="hidden-overview", actor="admin", business_mode="SELF", inventory_type="RECOVERY")
    for stock, amount in ((visible, "50.25"), (hidden, "90.75")):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, account_id=stock.id, actor="admin")
        post_event(seeded_db, order.id, event_type="BUY", amount=amount, pool_id=pool.id, occurred_on=TODAY, actor="admin")
    seeded_db.commit()

    response = seeded_client.get("/api/finance/overview", headers=viewer_headers)
    assert response.status_code == 200, response.text
    assert Decimal(response.json()["available"]) == Decimal("0")
    assert Decimal(response.json()["in_transit_cost"]) == Decimal("0")
    assert Decimal(response.json()["total_funds"]) == Decimal("0")

    from dataclasses import replace
    from app.core.security import DEV_USERS
    from app.finance.overview.finance_overview import finance_overview_summary

    authorized = replace(DEV_USERS["viewer"], pool_ids=frozenset({pool.id}))
    assert finance_overview_summary(seeded_db, user=authorized)["in_transit_cost"] == Decimal("50.25")
    admin = seeded_client.get("/api/finance/overview", headers=headers)
    assert Decimal(admin.json()["in_transit_cost"]) == Decimal("141.00")
    path = "/api/finance/overview/occupied-orders?kind=transit"
    details = seeded_client.get(path, headers=headers).json()
    assert [r["amount"] for r in details["items"]] == ["90.75", "50.25"]
    assert details["total_amount"] == admin.json()["in_transit_cost"]
    assert seeded_client.get(path, headers=viewer_headers).json() == {"items": [], "total_amount": "0.00"}
    from app.finance.overview.occupied_orders import occupied_orders
    visible_orders = occupied_orders(seeded_db, "transit", user=authorized)
    assert [r.amount for r in visible_orders["items"]] == [Decimal("50.25")]
    assert seeded_client.get("/api/finance/overview", headers={"X-Dev-User": "employee"}).status_code == 403


def test_finance_overview_tracks_deposit_and_inventory_lifecycle(seeded_client, seeded_db, headers):
    from integration.shared.deposit_test_data import deposit_counterparty
    from app.business.inventory.account_create import create_account
    from app.finance.deposits.lifecycle import lose_deposit, return_deposit
    from app.finance.deposits.writes import create_deposit

    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    _flow(seeded_db, pool.id, direction="IN", amount="1000.00", note="初始资金")
    deposit = create_deposit(seeded_db, pool_id=pool.id, ledger_type="STUDIO", amount="200.00", paid_on=TODAY, actor="pytest", counterparty_id=deposit_counterparty(seeded_db))
    stock = create_account(seeded_db, game_account="overview-stock", actor="pytest", business_mode="SELF", inventory_type="RECOVERY")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", account_id=stock.id, trade_date=TODAY, actor="pytest")
    post_event(seeded_db, order.id, event_type="BUY", amount="300", occurred_on=TODAY, actor="pytest", pool_id=pool.id)
    seeded_db.commit()

    def amounts():
        response = seeded_client.get("/api/finance/overview", headers=headers)
        assert response.status_code == 200, response.text
        data = response.json()
        assert not {"deposit_overlap", "inventory_occupied"}.intersection(data)
        components = ("available", "deposit_held", "in_transit_cost", "installment_occupied")
        assert Decimal(data["total_funds"]) == sum(Decimal(data[key]) for key in components)
        old = seeded_client.get("/api/pools/balances", headers=headers)
        assert old.status_code == 200, old.text
        old_rows = {item["pool_id"]: item for item in old.json()["items"]}
        for item in data["items"]:
            for key in ("income", "expense", "transfer_in", "transfer_out", "available", "deposit_held"):
                assert item[key] == old_rows[item["pool_id"]][key]
        return tuple(Decimal(data[key]) for key in ("available", "deposit_held", "in_transit_cost", "total_funds"))

    assert amounts() == (Decimal("500.00"), Decimal("200.00"), Decimal("300.00"), Decimal("1000.00"))
    linked = create_deposit(seeded_db, source_order_id=order.id, counterparty_id=deposit_counterparty(seeded_db),
                            pool_id=pool.id, amount="40", paid_on=TODAY, actor="pytest")
    assert amounts() == (Decimal("460"), Decimal("240"), Decimal("300"), Decimal("1000"))
    return_deposit(seeded_db, linked.id, amount="40", released_on=TODAY, actor="pytest")
    return_deposit(seeded_db, deposit.id, amount="50.00", released_on=TODAY, actor="pytest")
    lose_deposit(seeded_db, deposit.id, amount="30.00", lost_on=TODAY, category="OTHER", reason="损失", actor="pytest")
    post_event(seeded_db, order.id, event_type="SELL", amount="300", occurred_on=TODAY, actor="pytest", pool_id=pool.id)
    seeded_db.commit()
    assert amounts() == (Decimal("850.00"), Decimal("120.00"), Decimal("0.00"), Decimal("970.00"))


def test_in_transit_cost_excludes_order_deposits_and_losses(seeded_client, seeded_db, headers):
    """买号 3000，另交押金 500。退还、损失只影响现金和押金，售出利润仍包含押金净收支。"""
    from app.business.inventory.account_create import create_account
    from app.finance.deposits.lifecycle import lose_deposit, return_deposit
    from app.finance.deposits.writes import create_deposit
    from app.shared.orders.order_amounts import order_cashflow_profit
    from integration.shared.deposit_test_data import deposit_counterparty

    pool_id = seeded_db.scalar(select(Pool.id).where(Pool.code == "pool_02"))
    _flow(seeded_db, pool_id, direction="IN", amount="5000", note="初始资金")
    stock = create_account(seeded_db, game_account="deposit-independent", actor="pytest",
                           business_mode="SELF", inventory_type="RECOVERY")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", account_id=stock.id, trade_date=TODAY, actor="pytest")
    post_event(seeded_db, order.id, event_type="BUY", amount="3000", pool_id=pool_id, occurred_on=TODAY, actor="pytest")
    deposit = create_deposit(seeded_db, source_order_id=order.id, pool_id=pool_id, amount="500", paid_on=TODAY,
                             counterparty_id=deposit_counterparty(seeded_db), actor="pytest")

    def check(available, held, cost, total):
        seeded_db.flush()
        response = seeded_client.get("/api/finance/overview", headers=headers)
        assert response.status_code == 200, response.text
        body = response.json()
        assert (body["available"], body["deposit_held"], body["in_transit_cost"], body["total_funds"]) == (
            available, held, cost, total,
        )

    check("1500.00", "500.00", "3000.00", "5000.00")
    return_deposit(seeded_db, deposit.id, amount="200", released_on=TODAY, actor="pytest")
    check("1700.00", "300.00", "3000.00", "5000.00")
    lose_deposit(seeded_db, deposit.id, amount="50", lost_on=TODAY, category="服务费", reason="扣费", actor="pytest")
    check("1700.00", "250.00", "3000.00", "4950.00")
    return_deposit(seeded_db, deposit.id, amount="250", released_on=TODAY, actor="pytest")
    check("1950.00", "0.00", "3000.00", "4950.00")
    post_event(seeded_db, order.id, event_type="SELL", amount="3200", pool_id=pool_id, occurred_on=TODAY, actor="pytest")
    check("5150.00", "0.00", "0.00", "5150.00")
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("150.00")


def test_deposit_held_uses_today_cutoff_for_accounts_and_overview(seeded_client, seeded_db, headers):
    from integration.shared.deposit_test_data import deposit_counterparty
    from app.business.inventory.account_create import create_account
    from app.finance.deposits.lifecycle import lose_deposit, return_deposit
    from integration.shared.historical_reversal import historical_deposit_cancel
    from app.finance.deposits.writes import create_deposit

    today = date.today()
    tomorrow = today + timedelta(days=1)
    pool_id = seeded_db.scalar(select(Pool.id).where(Pool.code == "pool_02"))
    create_cashflow(seeded_db, pool_id=pool_id, occurred_on=today, direction="IN",
                    amount="1000", category="OTHER", actor="pytest")
    stock = create_account(seeded_db, game_account="deposit-cutoff", actor="pytest",
                           business_mode="SELF", inventory_type="RECOVERY")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", account_id=stock.id, trade_date=today, actor="pytest")
    post_event(seeded_db, order.id, event_type="BUY", amount="300", pool_id=pool_id, occurred_on=today, actor="pytest")
    linked = create_deposit(seeded_db, pool_id=pool_id, amount="40", paid_on=today, actor="pytest",
                            source_order_id=order.id, counterparty_id=deposit_counterparty(seeded_db))
    lose_deposit(seeded_db, linked.id, amount="10", lost_on=tomorrow, category="服务费", reason="扣费", actor="pytest")

    def studio_deposit(amount, paid_on):
        return create_deposit(seeded_db, pool_id=pool_id, amount=amount, paid_on=paid_on,
                              ledger_type="STUDIO", actor="pytest", counterparty_id=deposit_counterparty(seeded_db))

    studio = studio_deposit("200", today)
    return_deposit(seeded_db, studio.id, amount="50", released_on=today, actor="pytest")
    lose_deposit(seeded_db, studio.id, amount="20", lost_on=today, category="服务费", reason="扣费", actor="pytest")
    return_deposit(seeded_db, studio.id, amount="30", released_on=tomorrow, actor="pytest")
    lose_deposit(seeded_db, studio.id, amount="5", lost_on=tomorrow, category="服务费", reason="扣费", actor="pytest")
    cancelled = studio_deposit("70", today)
    historical_deposit_cancel(seeded_db, cancelled, cancelled_on=tomorrow, actor="pytest")
    studio_deposit("80", tomorrow)
    seeded_db.flush()

    def get(path, **params):
        response = seeded_client.get(path, headers=headers, params=params)
        assert response.status_code == 200, response.text
        return response.json()

    balances = get("/api/pools/balances")
    overview = get("/api/finance/overview")
    yesterday = (today - timedelta(days=1)).isoformat()
    data_center = get("/api/reports/data-center", **{"from": yesterday, "to": yesterday})
    assert data_center["deposit_held"] == "240.00"
    # 今日在押：在库订单 40 + 工作室 (200 − 50 − 20) + 待取消 70。
    for summary in (balances, overview):
        account = next(item for item in summary["items"] if item["pool_id"] == pool_id)
        assert (account["deposit_held"], account["available"]) == ("240.00", "440.00")
    assert balances["totals"]["deposit_held"] == overview["deposit_held"] == "240.00"
    # 资金总额直接相加，440 可用 + 240 在押 + 300 在途。
    assert (overview["in_transit_cost"], overview["total_funds"]) == ("300.00", "980.00")

    return_deposit(seeded_db, linked.id, amount="30", released_on=tomorrow, actor="pytest")
    after = get("/api/finance/overview")
    assert (after["available"], after["deposit_held"]) == ("440.00", "240.00")
    # 提前登记明日退回不改变今天的在押余额，也不改变在途成本。
    assert (after["in_transit_cost"], after["total_funds"]) == ("300.00", "980.00")


def test_finance_overview_tracks_real_purchase_and_sale(seeded_client, seeded_db, headers):
    from app.business.inventory.account_create import create_account

    stock = create_account(seeded_db, game_account="overview-sale", actor="pytest", business_mode="SELF", inventory_type="RECOVERY")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, account_id=stock.id, actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("70.00"), occurred_on=TODAY, actor="pytest")
    seeded_db.commit()
    before = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert (before["available"], before["in_transit_cost"], before["total_funds"]) == ("-70.00", "70.00", "0.00")
    assert seeded_client.get("/api/reports/data-center", headers=headers).json()["in_transit_cost"] == "70.00"
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("160.00"), occurred_on=TODAY, actor="pytest")
    seeded_db.commit()
    after = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert (after["available"], after["in_transit_cost"], after["total_funds"]) == ("90.00", "0.00", "90.00")
    assert seeded_client.get("/api/reports/data-center", headers=headers).json()["in_transit_cost"] == "0.00"


def test_refund_and_resale_use_net_order_cashflows_while_in_stock(seeded_db, seeded_client, headers):
    from app.business.inventory.account_create import create_account
    from app.finance.rebates.rebate_create import create_rebate

    stock = create_account(seeded_db, game_account="pickup-refund", business_mode="DISTRIBUTION",
                           inventory_type="PICKUP", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", account_id=stock.id, trade_date=TODAY, actor="pytest")
    def event(kind, amount, **kwargs):
        return post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=amount,
                          occurred_on=TODAY, actor="pytest", **kwargs)[0]

    def check(in_transit, funds, profit):
        seeded_db.flush()
        overview = seeded_client.get("/api/finance/overview", headers=headers).json()
        report = seeded_client.get("/api/reports/data-center", headers=headers).json()
        assert Decimal(overview["in_transit_cost"]) == Decimal(report["in_transit_cost"]) == Decimal(in_transit)
        assert Decimal(overview["total_funds"]) == Decimal(funds)
        assert Decimal(report["profit"]) == Decimal(profit)

    event("BUY", "9500")
    sale = event("SELL", "9999")
    create_rebate(seeded_db, source_order_id=order.id, amount="499.95", collected_on=TODAY,
                  rebate_type="SELL", actor="pytest", pool_id=sale.pool_id)
    event("CANCEL", "9999", offset_event_id=sale.id, reason="原路退款")
    check("9000.05", "0", "0")
    create_cashflow(seeded_db, order_id=order.id, pool_id=sale.pool_id, occurred_on=TODAY, actor="pytest",
                    direction="OUT", amount="200", accounting_attribute="TH_DIRECT_COST", category="OTHER")
    check("9200.05", "0", "0")
    event("SELL", "10000")
    check("0", "799.95", "799.95")


def test_finance_overview_preserves_pool_metadata(seeded_client, seeded_db, headers):
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    pool.name = "测试账户"
    pool.status = "DISABLED"
    pool.note = "停用账户仍需展示历史余额"
    seeded_db.commit()

    response = seeded_client.get("/api/finance/overview", headers=headers)
    assert response.status_code == 200, response.text
    item = next(row for row in response.json()["items"] if row["pool_id"] == pool.id)
    assert {key: item[key] for key in ("pool_code", "pool_name", "status", "is_default", "note")} == {
        "pool_code": pool.code,
        "pool_name": "测试账户",
        "status": "DISABLED",
        "is_default": pool.is_default,
        "note": "停用账户仍需展示历史余额",
    }


def test_finance_overview_transfer_matches_balances_and_visible_scope(seeded_client, seeded_db, headers):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.finance.transfers.transfer_create import create_transfer

    source = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    target = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    _flow(seeded_db, source.id, direction="IN", amount="1000.00", note="划转前余额")
    create_transfer(seeded_db, source_pool_id=source.id, target_pool_id=target.id,
                    amount="125.00", occurred_on=TODAY, actor="pytest")
    seeded_db.commit()

    response = seeded_client.get("/api/finance/overview", headers=headers)
    assert response.status_code == 200, response.text
    data = response.json()
    rows = {item["pool_id"]: item for item in data["items"]}
    assert (rows[source.id]["available"], rows[source.id]["transfer_out"]) == ("875.00", "125.00")
    assert (rows[target.id]["available"], rows[target.id]["transfer_in"]) == ("125.00", "125.00")
    assert data["available"] == data["total_funds"] == "1000.00"
    legacy = seeded_client.get("/api/pools/balances", headers=headers).json()
    legacy_rows = {item["pool_id"]: item for item in legacy["items"]}
    for pool_id in (source.id, target.id):
        for key in ("income", "expense", "transfer_in", "transfer_out", "available"):
            assert rows[pool_id][key] == legacy_rows[pool_id][key]

    limited = CurrentUser.build(id=99999, username="restricted-overview", roles=["VIEWER"], pool_ids=frozenset({source.id}))
    limited_response = seeded_client.get("/api/finance/overview", headers={"Authorization": f"Bearer {build_access_token(limited)}"})
    assert limited_response.status_code == 200, limited_response.text
    visible = limited_response.json()
    assert [item["pool_id"] for item in visible["items"]] == [source.id]
    assert visible["available"] == visible["total_funds"] == "875.00"


def test_overview_configured_period_and_open_differences(seeded_client, seeded_db, headers, monkeypatch):
    """自定义跨月当期只统计截至今天的流水，内部划转单列，未核销差异不抵消。"""
    from app.domain.options import OptionSet
    from app.domain.trade_models.cashflow import Reconciliation
    from app.finance.transfers.transfer_create import create_transfer
    from app.finance.overview import finance_overview

    class FixedDate(date):
        @classmethod
        def today(cls):
            return date(2026, 12, 15)

    monkeypatch.setattr(finance_overview, "date", FixedDate)
    config = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_PERIOD"))
    if config is None:
        config = OptionSet(code="BUSINESS_PERIOD", label="当期设置", group="BUSINESS", editable=False,
                           created_by="pytest", updated_by="pytest")
        seeded_db.add(config)
    config.options = [{"value": "start_day", "label": "21"}]
    source, target = seeded_db.scalars(select(Pool).order_by(Pool.id).limit(2))
    for day, direction, amount in [
        (date(2026, 11, 20), "IN", "500"), (date(2026, 11, 21), "IN", "120.10"),
        (date(2026, 12, 15), "OUT", "30"), (date(2026, 12, 16), "IN", "90"),
    ]:
        create_cashflow(seeded_db, pool_id=source.id, occurred_on=day, direction=direction,
                        category="OPERATING", amount=Decimal(amount), actor="pytest")
    create_cashflow(seeded_db, pool_id=target.id, occurred_on=date(2026, 11, 21), direction="IN",
                    category="OPERATING", amount=Decimal("0.25"), actor="pytest")
    create_transfer(seeded_db, source_pool_id=source.id, target_pool_id=target.id,
                    amount="45", occurred_on=date(2026, 12, 1), actor="pytest")
    for day, difference, status in [(1, 10, "OPEN"), (2, -6, "OPEN"), (3, 2, "RESOLVED"), (16, 3, "OPEN")]:
        seeded_db.add(Reconciliation(pool_id=source.id, reconciled_on=date(2026, 12, day),
                                     account_label=source.name, status=status, system_balance=Decimal(100),
                                     statement_balance=Decimal(100 + difference), difference=Decimal(difference),
                                     created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    data = seeded_client.get("/api/finance/overview", headers=headers).json()
    period = data["period"]
    assert {key: value for key, value in period.items() if key != "daily"} == {
        "start": "2026-11-21", "end": "2026-12-20", "as_of": "2026-12-15",
        "opening": "500.00", "inflow": "120.35", "outflow": "30.00", "net": "90.35",
        "transfer_in": "45.00", "transfer_out": "45.00", "adjustment": "0.00",
    }
    assert period["daily"][0]["inflow"] == "120.35"
    assert sum((Decimal(row["inflow"]) for row in period["daily"]), Decimal("0")) == Decimal(period["inflow"])
    assert sum((Decimal(row["outflow"]) for row in period["daily"]), Decimal("0")) == Decimal(period["outflow"])
    assert (data["available"], data["open_count"], data["open_difference"]) == ("590.35", 2, "16.00")


def test_installment_occupied_tracks_cash_invested_per_order(seeded_client, seeded_db, headers, viewer_headers, monkeypatch):
    """分期逐单核算未回本投入，排除押金及冲销、在库、已结束、未来回款和其他订单的超额回款。"""
    from integration.shared.historical_reversal import historical_reversal
    from app.business.installments.creation.create import create_installment
    from app.business.installments.repayments.pay import pay
    from app.domain.trade_models.account import Account

    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))

    def contract(key, cost):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
                             account_snapshot={"game_account": key, "game_type": "王者荣耀"})
        post_event(seeded_db, order.id, event_type="BUY", amount=cost,
                   occurred_on=TODAY, actor="pytest", pool_id=pool.id)
        inst = create_installment(seeded_db, order_id=order.id, contract_type="STOCK_SALE",
                                  principal="1320", down_payment="350", periods=2, per_period="485",
                                  first_due_on=TODAY, actor="pytest")
        return order, inst

    def summary():
        seeded_db.commit()
        overview = seeded_client.get("/api/finance/overview", headers=headers).json()
        details = seeded_client.get("/api/finance/overview/occupied-orders?kind=installment", headers=headers).json()
        assert details["total_amount"] == overview["installment_occupied"]
        assert sum(Decimal(r["amount"]) for r in details["items"]) == Decimal(details["total_amount"])
        assert all(r["order_no"] and Decimal(r["amount"]) > 0 for r in details["items"])
        return overview

    order, first = contract("occupied-first", "1150")
    stock = seeded_db.get(Account, order.account_id)
    stock.status = "SOLD"
    assert summary()["installment_occupied"] == "1150.00"
    pay(seeded_db, first.id, amount="350", paid_on=TODAY, actor="pytest", pool_id=pool.id, period_no=0)
    data = summary()
    assert (data["available"], data["installment_occupied"], data["total_funds"]) == ("-800.00", "800.00", "0.00")
    # 押金来源、押金属性任一命中即排除原流水及其冲销。普通收入和冲销按实际方向计入。
    for source, attribute, expected in (
        ("DEPOSIT", "OTHER_INCOME", "800.00"),
        ("MANUAL", "DEPOSIT", "800.00"),
        ("MANUAL", "OTHER_INCOME", "700.00"),
    ):
        flow = create_cashflow(seeded_db, pool_id=pool.id, order_id=order.id, occurred_on=TODAY, direction="IN",
                               accounting_attribute=attribute, category="OTHER", amount="100", actor="pytest")
        flow.source_type = source
        assert summary()["installment_occupied"] == expected
        historical_reversal(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="历史冲销")
        assert summary()["installment_occupied"] == "800.00"
    assert seeded_client.get("/api/finance/overview", headers=viewer_headers).json()["installment_occupied"] == "0.00"
    other, second = contract("occupied-second", "100")
    seeded_db.get(Account, other.account_id).status = "SOLD"
    pay(seeded_db, second.id, amount="350", paid_on=TODAY, actor="pytest", pool_id=pool.id, period_no=0)
    import pytest
    from app.core.errors import Validation
    from app.business.installments.repayments import pay as payments

    tomorrow = payments.now_second() + timedelta(days=1)
    with pytest.raises(Validation, match="收款日期不能晚于今天"):
        pay(seeded_db, first.id, amount="485", paid_on=tomorrow.date(), actor="pytest", pool_id=pool.id, period_no=1)
    # 模拟次日实际收款，恢复今天的时钟后核对资金截止日。
    with monkeypatch.context() as clock:
        clock.setattr(payments, "now_second", lambda: tomorrow)
        pay(seeded_db, first.id, amount="485", paid_on=tomorrow.date(), actor="pytest", pool_id=pool.id, period_no=1)
    assert summary()["installment_occupied"] == "800.00"
    for status in ("OVERDUE", "DEFAULTED", "SETTLED", "DELIVERED", "CLOSED", "CANCELLED"):
        first.status = status
        assert summary()["installment_occupied"] == ("800.00" if status in ("OVERDUE", "DEFAULTED") else "0.00")
    first.status = "ACTIVE"
    stock.status = "WAITING"
    assert summary()["installment_occupied"] == "0.00"


def test_daily_parts_follow_corrections_rollback_and_rebuild(seeded_db):
    """待合并、分批合并、回滚及重建均与原流水相同，未部署时回退。"""
    from app.domain.trade_models.account_daily import rebuild_daily
    from app.finance.overview.daily_rollup import daily_settings, merge_daily_parts

    connection = seeded_db.connection()

    def compare():
        seeded_db.flush()
        assert daily_settings(seeded_db)[1]
        raw, daily = [
            seeded_db.execute(account_totals_query(
                [1, 2], as_of=TODAY, period_start=TODAY, use_daily=enabled,
            )).all() for enabled in (False, True)
        ]
        assert raw == daily

    flow = _flow(seeded_db, 1, direction="IN", amount="31.21", note="汇总回归")
    compare()
    with connection.begin_nested() as transaction:
        assert merge_daily_parts(connection, 1) == 1
        compare()
        transaction.rollback()
    assert merge_daily_parts(connection) > 0
    flow.amount = Decimal("3.27")
    compare()
    flow.occurred_on -= timedelta(days=1)
    flow.pool_id = 2
    compare()
    while merge_daily_parts(connection, 1):
        compare()
    seeded_db.delete(flow)
    compare()
    connection.exec_driver_sql("ALTER TABLE cashflow DISABLE TRIGGER daily_delete")
    assert not daily_settings(seeded_db)[1]
    rebuild_daily(connection)
    compare()


def test_daily_worker_logs_failure_backs_off_and_resumes(monkeypatch, caplog):
    """归并异常必须可追踪，退避后继续消费，停机信号不再触发下一批。"""
    import asyncio
    from types import SimpleNamespace

    from app.finance.overview import daily_rollup

    stop = asyncio.Event()
    attempts = []
    delays = []
    engine = object()

    def batch(target):
        attempts.append(target)
        if len(attempts) == 1:
            raise RuntimeError("模拟归并中断")
        stop.set()
        return 0

    async def wait_for(signal, timeout):
        delays.append(timeout)
        if not stop.is_set():
            signal.close()
            raise TimeoutError
        await signal

    monkeypatch.setattr(daily_rollup, "_run_batch", batch)
    monkeypatch.setattr(daily_rollup, "asyncio", SimpleNamespace(to_thread=asyncio.to_thread, wait_for=wait_for))
    asyncio.run(daily_rollup.daily_worker(engine, stop))
    assert attempts == [engine, engine]
    assert delays == [30, 10]
    failures = [record for record in caplog.records if "账户日额合并失败" in record.getMessage()]
    assert len(failures) == 1
    assert "RuntimeError" in failures[0].getMessage()
    assert not failures[0].exc_info and "模拟归并中断" not in caplog.text
