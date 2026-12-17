"""STATE-01 订单事件、取消与资金账户的状态和校验契约。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.business.installments.creation import create as inst_create
from app.business.installments import delivery as inst_delivery
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.event_processing import events_rules
from app.business.orders.editing.mutations import _audit_value
from app.business.shared.cancellation.cancellation_model import get_cancellation_offset as _get_offset_event
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.orders.editing.mutations import update_order
from app.business.orders.querying.queries import list_orders
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_ops.writes import create_customer

TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)


def _new_account(seeded_db, *, game_account: str = "guard-acc") -> Account:
    account = Account(
        game_account=game_account,
        business_mode="SELF",
        inventory_type="RECOVERY",
        status="WAITING",
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(account)
    seeded_db.commit()
    return account


def _customer(seeded_db, name: str = "甲"):
    return create_customer(seeded_db, display_name=name, actor="pytest")


def _settled_hs_installment(seeded_db):
    account = _new_account(seeded_db, game_account="guard-delivery-account")
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"),
        occurred_on=TODAY, actor="pytest",
    )
    inst_create.create_installment(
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
    contract_id = seeded_db.scalar(
        select(Installment).where(Installment.order_id == order.id)
    ).id
    inst_pay(
        seeded_db, contract_id, pool_id=1, amount=Decimal("100"), paid_on=TODAY, period_no=0, actor="pytest"
    )
    inst_pay(
        seeded_db, contract_id, pool_id=1, amount=Decimal("500"), paid_on=TODAY, period_no=1, actor="pytest"
    )
    return order


def _delivered_hs_order(seeded_db):
    order = _settled_hs_installment(seeded_db)
    contract = seeded_db.scalar(select(Installment).where(Installment.order_id == order.id))
    inst_delivery.deliver(
        seeded_db, contract.id,
        delivered_on=TODAY, note="换绑凭证", actor="pytest",
    )
    seeded_db.commit()
    return order


# --------------------------------------------------------------------- events.py

def test_refund_is_not_an_order_event(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest")
    with pytest.raises(Validation, match="事件类型必须为"):
        post_event(
            seeded_db, order.id, event_type="REFUND", amount=Decimal("10"),
            occurred_on=TODAY, actor="pytest",
        )


def test_post_event_rejects_pool_out_of_user_scope(seeded_db):
    order = create_order(
        seeded_db, order_type="TH", trade_date=TODAY, actor="pytest", owner_id=9
    )
    seeded_db.commit()
    restricted = CurrentUser.build(
        id=9, username="guard", roles=["OPERATOR"],
        pool_ids=frozenset(), owner_scope="SELF",
    )
    with pytest.raises(NotFound):
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("10"),
            occurred_on=TODAY, actor="pytest", user=restricted,
        )


def test_hs_sell_blocked_when_installment_exists(seeded_db):
    account = _new_account(seeded_db)
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    seeded_db.commit()
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest",
    )
    inst_create.create_installment(
        seeded_db, order_id=order.id, contract_type="STOCK_SALE",
        principal=Decimal("100"), down_payment=Decimal("0"), periods=1,
        per_period=Decimal("100"), first_due_on=TODAY, actor="pytest",
    )
    seeded_db.commit()
    with pytest.raises(Validation, match="已建立分期合约"):
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("100"),
            occurred_on=TODAY, actor="pytest", portion="PROFIT",
        )


def test_hs_sell_requires_recovered_account(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", imported_order_no="HS9999", bind_inventory=False)
    seeded_db.commit()
    with pytest.raises(Validation, match="回收账号售出必须关联已回收的库存账号"):
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("100"),
            occurred_on=TODAY, actor="pytest", portion="PROFIT",
        )


def test_hs_sell_requires_account_in_stock(seeded_db):
    account = _new_account(seeded_db)
    account.status = "SOLD"
    seeded_db.commit()
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    seeded_db.commit()
    with pytest.raises(Validation, match="账号必须先完成回收并进入库存"):
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("100"),
            occurred_on=TODAY, actor="pytest", portion="PROFIT",
        )



def test_th_sell_blocked_when_installment_exists(seeded_db):
    peer = create_counterparty(
        seeded_db, display_name="peer", type="PEER", actor="pytest"
    )
    buyer = _customer(seeded_db)
    seeded_db.commit()
    order = create_order(
        seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
        customer_roles=[(buyer.id, "BUYER")], counterparty_roles=[(peer.id, "PEER")],
    )
    seeded_db.commit()
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest",
    )
    seeded_db.commit()
    # TH 订单仅允许 PICKUP_SALE（STOCK_SALE 仅限 HS），建成分期后应拦 SELL
    inst_create.create_installment(
        seeded_db, order_id=order.id, contract_type="PICKUP_SALE",
        principal=Decimal("100"), down_payment=Decimal("0"), periods=1,
        per_period=Decimal("100"), first_due_on=TODAY, actor="pytest",
    )
    seeded_db.commit()
    with pytest.raises(Validation, match="已建立分期合约，只能通过分期收款"):
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("100"),
            occurred_on=TODAY, actor="pytest", portion="PROFIT",
        )


def test_deliver_requires_prior_business_event(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    with pytest.raises(Validation, match="登记卖号交付前必须先登记售出"):
        post_event(
            seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY, actor="pytest",
            note="voucher",
        )


def test_deliver_requires_settled_installment(seeded_db):
    account = _new_account(seeded_db)
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
    )
    seeded_db.commit()
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest",
    )
    inst_create.create_installment(
        seeded_db, order_id=order.id, contract_type="STOCK_SALE",
        principal=Decimal("100"), down_payment=Decimal("0"), periods=1,
        per_period=Decimal("100"), first_due_on=TODAY, actor="pytest",
    )
    seeded_db.commit()
    with pytest.raises(Validation, match="未结清"):
        post_event(
            seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY, actor="pytest",
            note="voucher",
        )


def test_assert_sellable_rejects_missing_account(seeded_db):
    order = Order(order_type="HS", account_id=999999)
    with pytest.raises(NotFound, match="不存在"):
        events_rules._assert_sellable_order(seeded_db, order)


def test_assert_event_allowed_rejects_buy_without_account_snapshot(seeded_db):
    order = Order(order_type="HS", account_id=None, account_snapshot={})
    with pytest.raises(Validation, match="游戏账号"):
        events_rules._assert_event_allowed(seeded_db, order, "BUY")


def test_get_offset_event_rejects_unposted(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    unposted = OrderEvent(
        order_id=order.id, event_type="BUY", event_no="EV-GUARD-02", is_posted=False,
        amount=Decimal("0"), portion="PRINCIPAL", occurred_on=TODAY,
        created_by="pytest", updated_by="pytest",
    )
    seeded_db.add(unposted)
    seeded_db.flush()
    with pytest.raises(Validation, match="退款只能关联已登记的交易记录"):
        _get_offset_event(seeded_db, unposted.id, order_id=order.id)


def test_get_offset_event_rejects_non_money_event(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    deliver_ev = OrderEvent(
        order_id=order.id, event_type="DELIVER", event_no="EV-GUARD-03", is_posted=True,
        amount=Decimal("0"), portion="PRINCIPAL", occurred_on=TODAY,
        created_by="pytest", updated_by="pytest",
    )
    seeded_db.add(deliver_ev)
    seeded_db.flush()
    with pytest.raises(Validation, match="退款只能关联有金额的交易记录"):
        _get_offset_event(seeded_db, deliver_ev.id, order_id=order.id)


def test_dg_sell_requires_default_pool_when_unselected(seeded_db):
    order = create_order(
        seeded_db, order_type="DG", trade_date=TODAY, actor="pytest",
        account_snapshot={"game_account": "no-default-pool", "game_type": "王者荣耀"},
    )
    assert seeded_db.scalar(select(Pool.id).where(Pool.is_default.is_(True)))
    with pytest.raises(Validation, match="请选择资金账户"):
        post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("100"), occurred_on=TODAY, actor="pytest")


# --------------------------------------------------------------------- service.py
def test_audit_value_serializes_list(seeded_db):
    assert _audit_value([Decimal("1.00"), TODAY]) == ["1.00", TODAY.isoformat()]


def test_update_order_records_date_change(seeded_db):
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    updated = update_order(
        seeded_db, order.id, actor="pytest", trade_date=TODAY2, note="x", user=None
    )
    assert updated.trade_date == TODAY2


def test_update_order_checks_required_fields_against_merged_values(seeded_db):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add_all([
        OrderFormField(order_type_code="TH", field_key="required_extra", label="必填内容", field_type="TEXT",
                       required=True, is_custom=True, is_active=True),
        OrderFormField(order_type_code="TH", field_key="optional_extra", label="补充内容", field_type="TEXT",
                       required=False, is_custom=True, is_active=True),
        OrderFormField(order_type_code="TH", field_key="legacy_number", label="历史数字", field_type="NUMBER",
                       required=False, is_custom=True, is_active=True),
    ])
    seeded_db.flush()
    order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
                         form_extra={"required_extra": "保留", "optional_extra": "原内容"})
    order.form_extra = {**order.form_extra, "legacy_number": "历史格式"}
    seeded_db.flush()
    update_order(seeded_db, order.id, actor="pytest", form_extra={"optional_extra": "新内容"})
    assert order.form_extra == {"required_extra": "保留", "optional_extra": "新内容", "legacy_number": "历史格式"}
    with pytest.raises(Validation, match="必填内容.*必填"):
        update_order(seeded_db, order.id, actor="pytest", note="不应保存", form_extra={"required_extra": ""})
    assert order.form_extra["required_extra"] == "保留"
    assert order.note is None


def test_create_order_rejects_invalid_counterparty_role(seeded_db):
    peer = create_counterparty(
        seeded_db, display_name="p", type="PEER", actor="pytest"
    )
    seeded_db.commit()
    with pytest.raises(Validation):
        create_order(
            seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
            counterparty_roles=[(peer.id, "INVALID_ROLE")],
        )


def test_create_order_rejects_non_positive_counterparty_id(seeded_db):
    with pytest.raises(Validation):
        create_order(
            seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
            counterparty_roles=[(-1, "PEER")],
        )


def test_create_order_rejects_duplicate_counterparty(seeded_db):
    peer = create_counterparty(
        seeded_db, display_name="p", type="PEER", actor="pytest"
    )
    seeded_db.commit()
    with pytest.raises(Validation):
        create_order(
            seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
            counterparty_roles=[(peer.id, "PEER"), (peer.id, "PEER")],
        )


def test_create_order_rejects_invalid_owner_id(seeded_db):
    with pytest.raises(Validation):
        create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
            owner_id=-1, user=None,
        )


def test_list_orders_filters_by_owner(seeded_db):
    """owner_id 必须真落到 SQL：只返回该负责人的单，别人的单与空值单都不得混入。"""
    mine = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", owner_id=1
    )
    other = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", owner_id=2
    )
    seeded_db.commit()

    rows = list_orders(seeded_db, owner_id=1).orders

    ids = {row.id for row in rows}
    assert mine.id in ids
    assert other.id not in ids
    assert {row.owner_id for row in rows} == {1}


def test_list_orders_filters_by_pool(seeded_db):
    """pool_id 必须落到 order_events 存在性子查询：只有在该资金账户发生过事件的单才命中。"""
    invest = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    profit = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    if invest is None or profit is None:
        pytest.fail("种子资金账户缺失")

    acc_hit = _new_account(seeded_db, game_account="guard-pool-hit")
    acc_miss = _new_account(seeded_db, game_account="guard-pool-miss")
    hit = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=acc_hit.id,
    )
    miss = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=acc_miss.id,
    )
    post_event(
        seeded_db, hit.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest", pool_id=invest.id,
    )
    post_event(
        seeded_db, miss.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest", pool_id=profit.id,
    )

    rows = list_orders(seeded_db, pool_id=invest.id).orders

    ids = {row.id for row in rows}
    assert hit.id in ids
    assert miss.id not in ids
