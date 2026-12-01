"""REBATE-01 返点金额契约测试。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from app.finance.rebate.rebate_create import create_rebate
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event


D = date(2026, 10, 17)


def _order_with_buy(seeded_db) -> int:
    account = create_account(
        seeded_db,
        game_account="rebate-rule-account",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        owner_id=1,
        trade_date=D,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db,
        order.id,
        event_type="BUY",
        amount=Decimal("1000"),
        occurred_on=D,
        actor="pytest",
        pool_id=1,
    )
    return order.id


def test_rebate_amount_is_explicit(seeded_db):
    record = create_rebate(
        seeded_db,
        source_order_id=_order_with_buy(seeded_db),
        rebate_type="BUY",
        amount=Decimal("1000"),
        collected_on=D,
        actor="pytest",
    )

    assert record.amount == Decimal("1000.00")


def test_rebate_expected_arrival_route_removed(app):
    assert "/api/rebates/overdue" not in app.openapi()["paths"]


def test_rebate_legacy_action_routes_removed(app):
    paths = app.openapi()["paths"]
    assert "/api/rebates/{rebate_id}/void" not in paths
    assert "/api/rebates/{rebate_id}/settlements" not in paths
    assert "/api/rebates/{rebate_id}/settlements/{settlement_id}/reverse" not in paths
    # 2026-11-12 裁决废的是「作废（void）」与「物理删除」；返点登记即确认收入。
    # 但「误登记撤销」是保留路径：DELETE /rebates/{id} 保留原凭证并生成等额冲销流水
    # （finance/rebate/rebates.py::delete_rebate + REBATE_DELETE 审计），不是作废入口。
    detail = paths.get("/api/rebates/{rebate_id}", {})
    assert "delete" in detail  # 误登记撤销入口保留
    assert detail["delete"]["responses"].get("204") is not None  # 撤销成功无响应体
