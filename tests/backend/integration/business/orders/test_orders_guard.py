"""STATE-01 订单事件、取消与资金账户的状态和校验契约。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import NotFound, Validation
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.business.installments.creation import create as inst_create
from app.business.installments.dispositions import delivery as inst_delivery
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.event_processing import events_rules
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
        pending_order_type="HS",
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
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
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


@pytest.mark.parametrize(
    ("event_type", "message"),
    [("BUY", "游戏账号并绑定库存账号"), ("SELL", "回收账号售出必须关联已回收的库存账号")],
)
def test_unbound_recovery_import_rejects_purchase_and_sale(seeded_db, event_type, message):
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
        imported_order_no="HS9999", bind_inventory=False,
    )
    seeded_db.commit()
    with pytest.raises(Validation, match=message):
        post_event(
            seeded_db, order.id, pool_id=1, event_type=event_type, amount=Decimal("100"),
            occurred_on=TODAY, actor="pytest", portion="PROFIT" if event_type == "SELL" else "PRINCIPAL",
        )
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id)) is None


def test_hs_sell_requires_account_in_stock(seeded_db):
    account = _new_account(seeded_db)
    account.status = "SOLD"
    seeded_db.commit()
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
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
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest",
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    with pytest.raises(Validation, match="登记卖号交付前必须先登记售出"):
        post_event(
            seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY, actor="pytest",
            note="voucher",
        )


@pytest.mark.parametrize(
    "fields, message",
    [
        pytest.param({'event_type': 'DELIVER', 'note': 'voucher'}, '未结清', id="deliver-requires-settled-installment"),
        pytest.param(
            {'pool_id': 1, 'event_type': 'SELL', 'amount': Decimal('100'), 'portion': 'PROFIT'},
            '已建立分期合约',
            id="hs-sell-blocked-when-installment-exists",
        ),
    ],
)
def test_active_installment_blocks_direct_sale_and_delivery(seeded_db, fields, message):
    account = _new_account(seeded_db)
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id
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
    with pytest.raises(Validation, match=message):
        post_event(
            seeded_db,
            order.id,
            occurred_on=TODAY,
            actor='pytest',
            **fields,
        )


def test_assert_sellable_rejects_missing_account(seeded_db):
    order = Order(order_type="HS", account_id=999999)
    with pytest.raises(NotFound, match="不存在"):
        events_rules._assert_sellable_order(seeded_db, order)


@pytest.mark.parametrize(
    ("kind", "posted", "amount", "message"),
    [
        ("DELIVER", True, "0", "退款只能关联有金额的交易记录"),
        ("BUY", False, "100", "退款只能关联已登记的交易记录"),
    ],
)
def test_refund_requires_posted_financial_event(seeded_db, kind, posted, amount, message):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    original = OrderEvent(
        order_id=order.id, event_type=kind, event_no="EV-GUARD-03", is_posted=posted,
        amount=Decimal(amount), portion="PRINCIPAL", occurred_on=TODAY,
        created_by="pytest", updated_by="pytest",
    )
    seeded_db.add(original)
    seeded_db.flush()
    with pytest.raises(Validation, match=message):
        _get_offset_event(seeded_db, original.id, order_id=order.id)


def test_dg_sell_requires_default_pool_when_unselected(seeded_db):
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
        account_snapshot={"game_account": "no-default-pool", "game_type": "王者荣耀"},
    )
    assert seeded_db.scalar(select(Pool.id).where(Pool.is_default.is_(True)))
    with pytest.raises(Validation, match="请选择资金账户"):
        post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("100"), occurred_on=TODAY, actor="pytest")


# --------------------------------------------------------------------- service.py

def test_update_order_records_date_change(seeded_db):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest")
    seeded_db.commit()
    updated = update_order(
        seeded_db, order.id, actor="pytest", trade_date=TODAY2, note="x", user=None
    )
    assert updated.trade_date == TODAY2
    from app.domain.foundation import AuditLog

    audit = seeded_db.scalars(select(AuditLog).where(
        AuditLog.entity_type == "order", AuditLog.entity_id == order.order_no,
        AuditLog.action == "ORDER_UPDATE",
    )).one()
    assert audit.before_json["trade_date"] == TODAY.isoformat()
    assert audit.after_json["trade_date"] == TODAY2.isoformat()
    assert audit.after_json["note"] == "x"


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
                         form_extra={"business_responsible_ids": [1], "required_extra": "保留", "optional_extra": "原内容"})
    order.form_extra = {**order.form_extra, "legacy_number": "历史格式"}
    seeded_db.flush()
    update_order(seeded_db, order.id, actor="pytest", form_extra={"optional_extra": "新内容"})
    assert order.form_extra == {"business_responsible_ids": [1], "required_extra": "保留", "optional_extra": "新内容", "legacy_number": "历史格式"}
    with pytest.raises(Validation, match="必填内容.*必填"):
        update_order(seeded_db, order.id, actor="pytest", note="不应保存", form_extra={"required_extra": ""})
    assert order.form_extra["required_extra"] == "保留"
    assert order.note is None


@pytest.mark.parametrize(
    "counterparty_roles",
    [
        pytest.param(['PEER', 'PEER'], id="duplicate-counterparty"),
        pytest.param(['INVALID_ROLE'], id="invalid-counterparty-role"),
    ],
)
def test_pickup_order_rejects_invalid_counterparty_roles(seeded_db, counterparty_roles):
    peer = create_counterparty(
        seeded_db, display_name="p", type="PEER", actor="pytest"
    )
    seeded_db.commit()
    with pytest.raises(Validation):
        create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type='TH',
            trade_date=TODAY,
            actor='pytest',
            counterparty_roles=[(peer.id, role) for role in counterparty_roles],
        )


@pytest.mark.parametrize(
    "fields",
    [
        pytest.param({'order_type': 'HS', 'form_extra': {'business_responsible_ids': [-1]}, 'user': None}, id="invalid-owner-id"),
        pytest.param({'order_type': 'TH', 'counterparty_roles': [(-1, 'PEER')]}, id="non-positive-counterparty-id"),
    ],
)
def test_create_order_rejects_invalid_participant_ids(seeded_db, fields):
    with pytest.raises(Validation):
        create_order(
            seeded_db,
            trade_date=TODAY,
            actor='pytest',
            **fields,
        )


def test_order_owner_and_funding_pool_filters_intersect(seeded_db):
    """pool_id 必须落到 order_events 存在性子查询：只有在该资金账户发生过事件的单才命中。"""
    first_pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    second_pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    if first_pool is None or second_pool is None:
        pytest.fail("种子资金账户缺失")

    acc_hit = _new_account(seeded_db, game_account="guard-pool-hit")
    acc_miss = _new_account(seeded_db, game_account="guard-pool-miss")
    hit = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=acc_hit.id, form_extra={"business_responsible_ids": [1]},
    )
    miss = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=acc_miss.id, form_extra={"business_responsible_ids": [2]},
    )
    post_event(
        seeded_db, hit.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest", pool_id=first_pool.id,
    )
    post_event(
        seeded_db, miss.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=TODAY, actor="pytest", pool_id=second_pool.id,
    )

    def selected(**filters):
        return {row.id for row in list_orders(seeded_db, **filters).orders}

    assert selected(pool_id=first_pool.id) == {hit.id}
    assert selected(inventory_operator_ids=[2]) == {miss.id}
    assert selected(inventory_operator_ids=[1], pool_id=second_pool.id) == set()
