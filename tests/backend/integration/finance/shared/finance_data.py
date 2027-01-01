"""资金集成测试共用的账户、人员和业务数据。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.core.security import CurrentUser
from app.domain.enums import CashflowLedgerType
from app.domain.foundation import Pool
from app.finance.cashflow.writes.create import create_cashflow


def restricted_user() -> CurrentUser:
    return CurrentUser(
        id=999,
        username="restricted",
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset(),
        owner_scope="SELF",
    )


def finance_pool(seeded_db, code: str) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == code))
    assert pool is not None
    return pool


def create_active_order(seeded_db, on: date) -> int:
    account = create_account(
        seeded_db,
        game_account=f"finance-active-{uuid4().hex[:10]}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=on,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"),
        occurred_on=on, actor="pytest",
    )
    return order.id


def all_scope_user() -> CurrentUser:
    return CurrentUser(
        id=1,
        username="allscope",
        roles=(),
        owner_scope="ALL",
        pool_ids=frozenset(),
    )


def make_flow(
    seeded_db, on: date, *, direction, accounting_attribute="OPERATING_EXPENSE",
    category="OTHER", amount="10", note="memo", order_id=None,
    ledger_type=CashflowLedgerType.BUSINESS.value,
):
    return create_cashflow(
        seeded_db,
        pool_id=1,
        occurred_on=on,
        direction=direction,
        ledger_type=ledger_type,
        accounting_attribute=accounting_attribute,
        category=category,
        amount=Decimal(amount),
        actor="pytest",
        note=note,
        order_id=order_id,
    )


def make_studio_flow(seeded_db, on: date, *, direction="OUT", category="房租", amount="20"):
    return create_cashflow(
        seeded_db, pool_id=1, occurred_on=on,
        direction=direction,
        category=category, amount=Decimal(amount), actor="pytest",
        ledger_type=CashflowLedgerType.STUDIO.value,
    )
