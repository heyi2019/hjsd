"""CALC-01 库存台账统计：金额、库龄和筛选口径。"""
from __future__ import annotations

from dataclasses import replace
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from integration.shared.deposit_test_data import deposit_counterparty
from integration.shared.historical_reversal import historical_reversal

from app.business.inventory.account_create import create_account
from app.business.inventory.reminders import dashboard_inventory_summary
from app.business.inventory.inventory import inventory_ledger
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.core.security import DEV_USERS
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.deposits.lifecycle import lose_deposit, return_deposit
from app.finance.deposits.writes import create_deposit
from app.finance.rebates.rebate_create import create_rebate


def _account(seeded_db, game_account: str, *, cost: str = "0", entry_days_ago: int | None = None):
    account = create_account(seeded_db, game_account=game_account, actor="pytest",
                             business_mode="SELF", inventory_type="RECOVERY")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date.today(), actor="pytest", account_id=account.id)
    if Decimal(cost):
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=cost, occurred_on=date.today(), actor="pytest")
    if entry_days_ago is not None:
        account.inventory_entry_at = datetime.combine(date.today() - timedelta(days=entry_days_ago), time.min)
    seeded_db.flush()
    return order


def test_ledger_stats_cover_all_filtered_rows_not_only_page(seeded_db):
    first = _account(seeded_db, "stats-decimal-1", cost="0.10", entry_days_ago=2)
    assert inventory_ledger(seeded_db, limit=1)["page_costs"] == {first.id: Decimal("0.10")}
    order = _account(seeded_db, "stats-decimal-2", cost="0.20")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, amount="0.45", collected_on=date.today(),
                  rebate_type="BUY", actor="pytest")
    _account(seeded_db, "stats-decimal-3", cost="0.00")
    last = _account(seeded_db, "other-account", cost="900.00")
    # 连续使用同一查询结构时，分页金额、空页和新流水仍按当前请求计算。
    assert inventory_ledger(seeded_db, limit=1)["page_costs"] == {last.id: Decimal("900.00")}
    assert inventory_ledger(seeded_db, limit=1, sort_desc=False)["page_costs"] == {first.id: Decimal("0.10")}
    empty = inventory_ledger(seeded_db, offset=4)
    assert empty["page_costs"] == {}
    assert empty["stats"]["in_transit_cost"] == Decimal("899.85")

    result = inventory_ledger(seeded_db, keyword="stats-decimal", limit=1)

    assert len(result["items"]) == 1
    assert result["total"] == 3
    assert result["stats"]["account_count"] == 3
    assert result["stats"]["in_transit_cost"] == Decimal("-0.15")

    stats = inventory_ledger(seeded_db, keyword="no-such-inventory")["stats"]
    assert stats == {
        "account_count": 0,
        "in_transit_cost": Decimal("0.00"),
        "over_7d_count": 0,
        "over_30d_count": 0,
    }


def test_filter_nonzero_transit_cost_preserves_keyword_and_age(seeded_db):
    positive = _account(seeded_db, "filter-cost-positive", cost="100", entry_days_ago=10)
    negative = _account(seeded_db, "filter-cost-negative", cost="10", entry_days_ago=10)
    create_rebate(seeded_db, pool_id=1, source_order_id=negative.id, amount="20", collected_on=date.today(), rebate_type="BUY", actor="pytest")
    _account(seeded_db, "filter-cost-zero", entry_days_ago=10)
    _account(seeded_db, "filter-cost-recent", cost="20", entry_days_ago=2)
    _account(seeded_db, "other-cost", cost="30", entry_days_ago=10)
    result = inventory_ledger(seeded_db, keyword="filter-cost", age_gt_days=7, nonzero_transit_cost=True)
    assert {order.id for _, order in result["items"]} == {positive.id, negative.id}
    assert result["total"] == 2
    assert result["stats"]["in_transit_cost"] == Decimal("90.00")


def test_in_transit_cost_and_nonzero_filter_exclude_linked_deposits(seeded_db):
    """买号和在押金额分列，押金的交付、退回和损失不改变在途成本。"""
    bought = _account(seeded_db, "stock-bought", cost="3000")
    deposit_only = _account(seeded_db, "stock-deposit-only")
    party_id = deposit_counterparty(seeded_db)
    today = date.today()
    create_deposit(seeded_db, pool_id=1, source_order_id=bought.id, counterparty_id=party_id,
                   amount="500", paid_on=today, actor="pytest")
    deposit = create_deposit(seeded_db, pool_id=1, source_order_id=deposit_only.id, counterparty_id=party_id,
                             amount="500", paid_on=today, actor="pytest")

    def check_stock():
        assert inventory_ledger(seeded_db)["stats"]["in_transit_cost"] == Decimal("3000")
        filtered = inventory_ledger(seeded_db, nonzero_transit_cost=True)
        assert [order.id for _, order in filtered["items"]] == [bought.id]
        assert filtered["stats"]["in_transit_cost"] == Decimal("3000")
        assert "cost_alert" not in dashboard_inventory_summary(seeded_db, reminder_days=None, cost_limit=Decimal("3000"))

    check_stock()
    return_deposit(seeded_db, deposit.id, amount="300", released_on=today, actor="pytest")
    lose_deposit(seeded_db, deposit.id, amount="200", lost_on=today, category="OTHER", reason="部分损失", actor="pytest")
    check_stock()


def test_in_transit_cost_excludes_reversed_deposit_but_offsets_regular_income(seeded_db):
    """旧手工流水的冲销按原流水属性判断，普通订单收入仍能冲平。"""
    order = _account(seeded_db, "stock-reversal", cost="3000")
    for attribute, amount, cost in (("DEPOSIT", "500", "3000"), ("OTHER_INCOME", "10", "2990")):
        original = create_cashflow(seeded_db, pool_id=1, order_id=order.id, occurred_on=date.today(),
                                   direction="IN", accounting_attribute=attribute, category="OTHER",
                                   amount=amount, actor="pytest")
        seeded_db.flush()
        assert inventory_ledger(seeded_db)["stats"]["in_transit_cost"] == Decimal(cost)
        historical_reversal(seeded_db, original.id, reversed_on=date.today(), actor="pytest", reason="历史冲销")
        assert inventory_ledger(seeded_db)["stats"]["in_transit_cost"] == Decimal("3000")


def test_nonzero_transit_cost_only_matches_visible_pool_payments(seeded_db):
    """不能从在途明细判断不可见账户是否有付款。"""
    order = _account(seeded_db, "stock-private", cost="100")
    viewer = replace(DEV_USERS["viewer"], owner_scope="ALL")
    assert inventory_ledger(seeded_db, user=viewer)["total"] == 1
    assert inventory_ledger(seeded_db, user=viewer, nonzero_transit_cost=True)["total"] == 0
    allowed = replace(viewer, pool_ids=frozenset({1}))
    result = inventory_ledger(seeded_db, user=allowed, nonzero_transit_cost=True)
    assert [item.id for _, item in result["items"]] == [order.id]
    assert result["stats"]["in_transit_cost"] == Decimal("100")


def test_ledger_stats_age_buckets_are_strictly_greater_than_7_and_30_days(seeded_db):
    _account(seeded_db, "stats-age-7", entry_days_ago=7)
    _account(seeded_db, "stats-age-8", entry_days_ago=8)
    _account(seeded_db, "stats-age-30", entry_days_ago=30)
    _account(seeded_db, "stats-age-31", entry_days_ago=31)

    stats = inventory_ledger(seeded_db, keyword="stats-age")["stats"]

    assert stats["over_7d_count"] == 3
    assert stats["over_30d_count"] == 1
