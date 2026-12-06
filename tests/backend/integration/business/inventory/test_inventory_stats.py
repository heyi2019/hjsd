"""CALC-01 库存台账统计：金额、库龄和筛选口径。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from decimal import Decimal

from app.business.inventory.inventory import inventory_ledger
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.finance.rebate.rebate_create import create_rebate


def _account(seeded_db, game_account: str, *, cost: str = "0", entry_days_ago: int | None = None):
    account = create_account(seeded_db, game_account=game_account, actor="pytest",
                             business_mode="SELF", inventory_type="RECOVERY")
    order = create_order(seeded_db, order_type="HS", trade_date=date.today(), actor="pytest", account_id=account.id)
    if Decimal(cost):
        post_event(seeded_db, order.id, event_type="BUY", amount=cost, occurred_on=date.today(), actor="pytest")
    if entry_days_ago is not None:
        account.inventory_entry_at = datetime.combine(date.today() - timedelta(days=entry_days_ago), time.min)
    seeded_db.flush()
    return order


def test_ledger_stats_cover_all_filtered_rows_not_only_page(seeded_db):
    _account(seeded_db, "stats-decimal-1", cost="0.10")
    order = _account(seeded_db, "stats-decimal-2", cost="0.20")
    create_rebate(seeded_db, source_order_id=order.id, amount="0.45", collected_on=date.today(),
                  rebate_type="BUY", actor="pytest")
    _account(seeded_db, "stats-decimal-3", cost="0.00")
    _account(seeded_db, "other-account", cost="900.00")

    result = inventory_ledger(seeded_db, keyword="stats-decimal", limit=1)

    assert len(result["items"]) == 1
    assert result["total"] == 3
    assert result["stats"]["account_count"] == 3
    assert result["stats"]["in_transit_cost"] == Decimal("-0.15")


def test_filter_nonzero_transit_cost_preserves_keyword_and_age(seeded_db):
    positive = _account(seeded_db, "filter-cost-positive", cost="100", entry_days_ago=10)
    negative = _account(seeded_db, "filter-cost-negative", cost="10", entry_days_ago=10)
    create_rebate(seeded_db, source_order_id=negative.id, amount="20", collected_on=date.today(), rebate_type="BUY", actor="pytest")
    _account(seeded_db, "filter-cost-zero", entry_days_ago=10)
    _account(seeded_db, "filter-cost-recent", cost="20", entry_days_ago=2)
    _account(seeded_db, "other-cost", cost="30", entry_days_ago=10)
    result = inventory_ledger(seeded_db, keyword="filter-cost", age_gt_days=7, nonzero_transit_cost=True)
    assert {order.id for _, order in result["items"]} == {positive.id, negative.id}
    assert result["total"] == 2
    assert result["stats"]["in_transit_cost"] == Decimal("90.00")


def test_ledger_stats_age_buckets_are_strictly_greater_than_7_and_30_days(seeded_db):
    _account(seeded_db, "stats-age-7", entry_days_ago=7)
    _account(seeded_db, "stats-age-8", entry_days_ago=8)
    _account(seeded_db, "stats-age-31", entry_days_ago=31)

    stats = inventory_ledger(seeded_db, keyword="stats-age")["stats"]

    assert stats["over_7d_count"] == 2
    assert stats["over_30d_count"] == 1


def test_ledger_stats_are_zero_for_no_matching_rows(seeded_db):
    _account(seeded_db, "stats-visible", cost="20.00")
    stats = inventory_ledger(seeded_db, keyword="no-such-inventory")["stats"]
    assert stats == {
        "account_count": 0,
        "in_transit_cost": Decimal("0.00"),
        "over_7d_count": 0,
        "over_30d_count": 0,
    }


def test_legacy_inventory_stats_endpoint_is_removed(seeded_client, headers):
    response = seeded_client.post("/api/stocks/inventory/stats", json={"account_ids": []}, headers=headers)
    assert response.status_code == 404
