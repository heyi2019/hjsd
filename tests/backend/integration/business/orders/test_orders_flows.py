"""ORDER-01 tests/backend/test_orders：订单、事件、现金流派生（A01 / A02 / A03）。"""
from __future__ import annotations

from integration.business.orders.order_flow_test_data import _new_account, _customer

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select
from app.core.errors import Validation
from app.domain.foundation import Pool
from app.settings.field_definitions.order_types import get_order_type_by_code
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)


def _pool(seeded_db, code: str) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == code))
    assert pool is not None
    return pool

def _flows(seeded_db, pool_id: int) -> list[Cashflow]:
    return list(
        seeded_db.scalars(
            select(Cashflow).where(Cashflow.pool_id == pool_id).order_by(Cashflow.id)
        ).all()
    )


class TestA01HsStock:
    def test_sell_requires_recovered_account(self, seeded_db):
        account = _new_account(seeded_db, game_account="pending-only")
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
        )
        with pytest.raises(Validation, match="采购入库"):
            post_event(
                seeded_db,
                order.id,
                pool_id=1, event_type="SELL",
                amount=Decimal("100"),
                occurred_on=TODAY,
                actor="pytest",
                portion="PROFIT",
            )


class TestA02ThStock:
    def test_th_order_keeps_inventory_link_without_snapshot(self, seeded_db):
        account = _new_account(seeded_db, game_account="th-stock-acc")
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="TH",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
        )
        post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount=Decimal("1000"),
            occurred_on=TODAY,
            actor="pytest",
        )
        seeded_db.commit()

        assert seeded_db.get(Order, order.id).account_id == account.id
        assert seeded_db.get(Order, order.id).account_snapshot is None


class TestA03DgZeroCapital:
    def test_consignment_income_goes_only_to_selected_pool(self, seeded_db):
        consignor = _customer(seeded_db, "委托方")
        seeded_db.commit()
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="DG",
            trade_date=TODAY,
            actor="pytest",
            customer_roles=[(consignor.id, "CONSIGNOR")],
        )
        seeded_db.commit()
        definition = get_order_type_by_code(seeded_db, "DG")
        assert definition is not None and definition.is_zero_principal is True
        post_event(
            seeded_db, order.id, pool_id=2, event_type="SELL", amount=Decimal("200"),
            occurred_on=TODAY, actor="pytest", portion="GROSS",
        )
        seeded_db.commit()
        assert not _flows(seeded_db, _pool(seeded_db, "pool_01").id)
        flows = _flows(seeded_db, _pool(seeded_db, "pool_02").id)
        assert len(flows) == 1
        assert (flows[0].amount, flows[0].direction, flows[0].order_id) == (200, "IN", order.id)
