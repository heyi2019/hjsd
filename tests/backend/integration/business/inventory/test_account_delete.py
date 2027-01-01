"""INVENTORY-03 订单和库存凭证保留：历史删除接口不得清理业务数据。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.inventory.account_create import create_account
from app.finance.rebates.rebate_create import create_rebate

D = date(2026, 10, 20)


def test_order_and_stock_delete_routes_are_not_exposed(app):
    paths = app.openapi()["paths"]
    assert "delete" not in paths["/api/orders/{order_id}"]
    assert "delete" not in paths.get("/api/stocks/{account_id}", {})


def _account_with_order(seeded_db, name: str = "delete-target") -> tuple[int, int]:
    account = create_account(
        seeded_db,
        game_account=name,
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest", account_id=account.id
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
        occurred_on=D, actor="pytest",
    )
    seeded_db.commit()
    return account.id, order.id


@pytest.mark.parametrize("entry", ["order", "inventory"])
def test_disabled_delete_preserves_order_stock_and_receipts(seeded_client, seeded_db, headers, entry):
    account_id, order_id = _account_with_order(seeded_db)
    stock_no = seeded_db.get(Account, account_id).stock_no
    rebate = create_rebate(
        seeded_db, pool_id=1, source_order_id=order_id, amount=Decimal("5"),
        collected_on=D, actor="pytest", rebate_type="BUY",
    )
    rebate_id = rebate.id
    seeded_db.commit()
    endpoint = f"/api/orders/{order_id}" if entry == "order" else f"/api/stocks/{account_id}"
    receipts = select(Cashflow.id, Cashflow.amount, Cashflow.direction).where(Cashflow.order_id == order_id)
    before = set(seeded_db.execute(receipts).all())
    assert {(amount, direction) for _, amount, direction in before} == {(100, "OUT"), (5, "IN")}
    response = seeded_client.request("DELETE", endpoint, headers=headers, json={"reason": "重复录入，需清理"})
    assert response.status_code in (404, 405), response.text
    seeded_db.expire_all()

    assert seeded_db.get(Account, account_id) is not None
    assert seeded_db.get(Order, order_id) is not None
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id)) is not None
    assert set(seeded_db.execute(receipts).all()) == before
    assert seeded_db.get(RebateRecord, rebate_id) is not None

    audit = seeded_db.scalar(
        select(AuditLog).where(
            AuditLog.action == AuditAction.ACCOUNT_DELETE,
            AuditLog.entity_id == stock_no,
        )
    )
    assert audit is None
