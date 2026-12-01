"""REVERSAL-01 现金流冲销契约测试（阶段5 高风险）。

覆盖 reverse_cashflow 的正向与拒绝分支：
- 已审核独立流水可冲销，生成反向流水（方向反转、性质反转、属性=REVERSAL）；
- 冲销必须填原因；
- 已冲销流水不可再冲销；
- 业务事件派生流水必须走业务事件冲销，不能用独立冲销入口。
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import Validation
from app.domain.enums import AccountingAttribute, CashflowSourceType, Direction
from app.domain.foundation import Pool
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow
from app.business.orders.event_processing import events
from app.business.orders.creation.create import create_order

TODAY = date(2026, 10, 17)


def _make_flow(session, *, direction,
               accounting_attribute="OPERATING_EXPENSE", category="OTHER", amount="10",
               note="memo", order_id=None, pool_id=1):
    return create_cashflow(
        session, pool_id=pool_id, occurred_on=TODAY, direction=direction, accounting_attribute=accounting_attribute,
        category=category, amount=Decimal(amount), actor="pytest", note=note, order_id=order_id,
    )


def _seed_recon(session):
    """在 pool_01 池上造两笔已审核流水，建立系统余额基线 50+20=70。"""
    pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None, "种子池 pool_01 缺失"
    for amount in (Decimal("50"), Decimal("20")):
        create_cashflow(
            session, pool_id=pool.id, occurred_on=TODAY, direction="IN",
            accounting_attribute="OPERATING_EXPENSE", category="OTHER",
            amount=amount, actor="pytest",
        )
    return pool


def test_reverse_out_flow_creates_in_reversal(seeded_db):
    flow = _make_flow(seeded_db, direction="OUT", amount="120")
    reversal = reverse_cashflow(
        seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="录错冲销",
    )
    assert reversal.id != flow.id
    assert reversal.direction == Direction.IN.value
    assert reversal.accounting_attribute == AccountingAttribute.REVERSAL.value
    assert reversal.source_type == CashflowSourceType.REVERSAL.value
    assert reversal.source_id == flow.flow_no
    assert reversal.amount == Decimal("120.00")
    # 正向流水金额不变，冲销另起一笔（冲销不修改原流水）。
    assert flow.amount == Decimal("120.00")


def test_reverse_in_flow_creates_out_reversal(seeded_db):
    flow = _make_flow(seeded_db, direction="IN", amount="80")
    reversal = reverse_cashflow(
        seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="退款冲销",
    )
    assert reversal.direction == Direction.OUT.value
    assert reversal.source_type == CashflowSourceType.REVERSAL.value
    assert reversal.source_id == flow.flow_no


def test_reverse_requires_reason(seeded_db):
    flow = _make_flow(seeded_db, direction="OUT", amount="10")
    with pytest.raises(Validation, match="冲销流水必须填写原因"):
        reverse_cashflow(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="   ")


def test_reverse_rejects_already_reversed(seeded_db):
    flow = _make_flow(seeded_db, direction="OUT", amount="10")
    reverse_cashflow(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="第一次")
    with pytest.raises(Validation, match="该流水已冲销"):
        reverse_cashflow(
            seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="第二次",
        )


def test_reverse_rejects_reversal_flow(seeded_db):
    flow = _make_flow(seeded_db, direction="OUT", amount="10")
    reversal = reverse_cashflow(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="录错")
    with pytest.raises(Validation, match="冲销流水不能再次冲销"):
        reverse_cashflow(seeded_db, reversal.id, reversed_on=TODAY, actor="pytest", reason="再次冲销")


def test_reverse_rejects_business_event_flow(seeded_db):
    """业务事件派生流水必须走业务事件冲销，不能用独立冲销入口。"""
    order = create_order(
        seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
    )
    _event, flow = events.post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest",
    )
    assert flow.source_type == CashflowSourceType.ORDER_EVENT.value
    with pytest.raises(Validation, match="业务事件现金流必须通过业务事件冲销"):
        reverse_cashflow(
            seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="x",
        )
