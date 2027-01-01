"""NUMBER-01 库存编号跨类型递增，未绑定库存的历史订单禁止补买入。"""
from __future__ import annotations

from datetime import date

import pytest
from sqlalchemy import select, text

from app.business.inventory.account_create import create_account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.business.orders.event_processing import events as order_events


def _make(db, game_account, inventory_type="RECOVERY", **kw):
    business_mode = kw.pop("business_mode", None) or (
        "DISTRIBUTION" if inventory_type in {"PICKUP", "CONSIGNMENT"} else "SELF"
    )
    return create_account(
        db,
        business_mode=business_mode,
        inventory_type=inventory_type,
        game_account=game_account,
        actor="pytest",
        **kw,
    )


class TestStockNoGeneration:
    def test_stock_number_sequence_across_inventory_types(self, seeded_db):
        sequence = text("SELECT current_value FROM document_sequences WHERE sequence_key='STOCK_NO'")
        assert seeded_db.scalar(sequence) == 0
        for index, kind in enumerate(("RECOVERY", "PICKUP", "CONSIGNMENT"), start=1):
            account = _make(seeded_db, f"acc-{kind}", inventory_type=kind)
            assert account.stock_no == f"KU_{index:05d}", kind
            assert seeded_db.scalar(sequence) == index, kind


class TestStockNoAtOrderCreation:
    """历史导入订单在登记买入前必须绑定库存。"""


    def test_hs_order_without_game_account_rejected_at_buy(self, seeded_db):
        """历史导入的未绑定订单登记 BUY 时仍须绑定库存，且不会发号。"""
        from decimal import Decimal

        from app.core.errors import Validation

        order = service_create_order(seeded_db, imported_order_no="HS9999", bind_inventory=False,
                                     form_extra={"business_responsible_ids": [1]})
        assert order.account_id is None
        with pytest.raises(Validation, match="回收订单建单时必须填写游戏账号并绑定库存账号"):
            order_events.post_event(
                seeded_db, order.id, pool_id=1, event_type="BUY",
                amount=Decimal("300"), occurred_on=order.trade_date, actor="pytest",
            )
        assert order.account_id is None
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id)) is None
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id)) is None


def service_create_order(db, **kw):
    from app.business.orders.creation.create import create_order

    return create_order(
        db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", **kw
    )
