"""订单流转测试共用的数据准备。"""
from datetime import date
from decimal import Decimal

from app.domain.enums import AccountStatus
from app.domain.trade_models.account import Account
from app.business.installments.creation import create as inst_create
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.customers.profiles.customer_ops.writes import create_customer

TODAY = date(2026, 10, 4)


def _new_account(seeded_db, *, game_account: str = "acc-001") -> Account:
    account = Account(
        game_account=game_account,
        business_mode="SELF" if game_account != "th-stock-acc" else "DISTRIBUTION",
        inventory_type="RECOVERY" if game_account != "th-stock-acc" else "PICKUP",
        status=AccountStatus.WAITING.value,
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(account)
    seeded_db.commit()
    return account

def _customer(seeded_db, name: str = "甲"):
    return create_customer(seeded_db, display_name=name, actor="pytest")

def _settled_hs_installment(seeded_db):
    account = _new_account(seeded_db, game_account="delivery-account")
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"),
        occurred_on=TODAY, actor="pytest",
    )
    contract = inst_create.create_installment(
        seeded_db,
        order_id=order.id,
        contract_type="STOCK_SALE",
        principal=Decimal("600"),
        down_payment=Decimal("100"),
        periods=1,
        per_period=Decimal("500"),
        first_due_on=TODAY,
        actor="pytest",
    )
    inst_pay(
        seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
        period_no=0, actor="pytest",
    )
    inst_pay(
        seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
        period_no=1, actor="pytest",
    )
    return order
