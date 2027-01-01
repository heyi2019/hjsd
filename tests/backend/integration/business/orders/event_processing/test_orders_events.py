"""ORDER-01 tests/backend/test_orders：订单、事件、现金流派生（A01 / A02 / A03）。"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from integration.business.orders.order_flow_test_data import _new_account, _customer, _settled_hs_installment
from integration.shared.execution_snapshot import event_original

from app.business.inventory.account_create import create_account
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.domain.enums import EventType
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.business.installments.dispositions import delivery as inst_delivery
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.event_scenarios import HistoricalEvent
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)


class TestEventRules:
    @pytest.mark.parametrize(("delivery", "message"), [
        ({"intermediary_platform": "removed"}, "已失效"),
        ({"intermediary_type": "cover"}, "包赔类型"),
    ])
    def test_sell_checks_actual_delivery_before_writing_snapshot(self, seeded_db, delivery, message):
        from app.domain.options import OptionSet

        seeded_db.add_all([
            OptionSet(code="INTERMEDIARY_PLATFORM", label="交易平台", group="BUSINESS", options=[]),
            OptionSet(code="INTERMEDIARY_TYPE", label="中介类型", group="BUSINESS",
                      options=[{"value": "cover", "label": "保障", "behavior": "COMPENSATION"}]),
        ])
        account = _new_account(seeded_db, game_account="sell-stale-delivery")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
                   occurred_on=TODAY, actor="pytest")
        with pytest.raises(Validation, match=message):
            post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"),
                       occurred_on=TODAY, actor="pytest", form_extra_context=delivery)
        assert not any(key.startswith("sell_") for key in order.form_extra or {})
        assert seeded_db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL",
        )) is None

    def test_sale_rejects_explicit_empty_mode_without_posting(self, seeded_db):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        with pytest.raises(Validation, match="sale_mode 必须为"):
            post_event(seeded_db, order.id, pool_id=1, event_type="SELL", sale_mode="", amount="100",
                       occurred_on=TODAY, actor="pytest")
        assert seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all() == []
        assert seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all() == []

    @pytest.mark.parametrize("event_type,operation_type,rebate_type", [
        ("OPERATE", "IMAGE", "BUY"),
        ("REBATE", "IMAGE", "BUY"),
    ])
    def test_event_rejects_attributes_from_another_action(self, seeded_db, event_type, operation_type, rebate_type):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        with pytest.raises(Validation, match="运营、返点属性只能用于对应"):
            post_event(seeded_db, order.id, event_type=event_type, operation_type=operation_type,
                       rebate_type=rebate_type, occurred_on=TODAY, actor="pytest")
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id)) is None

    def test_pickup_buy_normalizes_amount_and_links_cashflow(self, seeded_db):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        event, flow = post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount=0.1 + 0.2,
            occurred_on=TODAY, actor="pytest",
        )
        assert str(event.amount) == "0.30"
        assert event.order_id == order.id
        assert event.event_type == "BUY"
        assert flow is not None
        assert flow.source_type == "ORDER_EVENT"
        assert flow.source_id == event.event_no
        assert flow.amount == event.amount

    def test_negative_event_amount_is_rejected(self, seeded_db):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        with pytest.raises(Validation):
            post_event(
                seeded_db, order.id, pool_id=1, event_type="BUY", amount="-100.00",
                occurred_on=TODAY, actor="pytest",
            )

    def test_zero_buy_amount_is_allowed(self, seeded_db):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        event, _ = post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="0",
            occurred_on=TODAY, actor="pytest",
        )
        assert event.amount == 0

    def test_cancelled_order_rejects_new_event(self, seeded_db):
        from app.business.shared.cancellation.cancellation_model import cancel_order

        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        cancel_order(seeded_db, order.id, actor="pytest", reason="撤销空订单")
        with pytest.raises(Conflict):
            post_event(
                seeded_db, order.id, pool_id=1, event_type="BUY", amount="100",
                occurred_on=TODAY, actor="pytest",
            )

    def test_pickup_sale_requires_prior_purchase(self, seeded_db):
        account = create_account(
            seeded_db, game_account="pickup-sale-before-buy",
            business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest",
        )
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest", account_id=account.id,
        )
        with pytest.raises(Validation, match="BUY"):
            post_event(
                seeded_db, order.id, event_type="SELL", amount="1200",
                occurred_on=TODAY, actor="pytest", pool_id=1,
            )

    def test_disabled_pool_rejects_new_order_event(self, seeded_db):
        from app.settings.field_definitions.pools import set_pool_status

        set_pool_status(seeded_db, 1, "DISABLED", actor="pytest")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
        with pytest.raises(Validation):
            post_event(
                seeded_db, order.id, event_type="BUY", amount="100",
                occurred_on=TODAY, actor="pytest", pool_id=1,
            )

    @pytest.mark.parametrize(("order_type", "inventory_type"), [("HS", "RECOVERY"), ("TH", "PICKUP")])
    def test_inline_purchase_creates_inventory(self, seeded_db, order_type, inventory_type):
        """2026-10-28 口径：建单成功即内联建库存账号（编号已发放），BUY 只累计成本。"""
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type=order_type,
            trade_date=TODAY,
            actor="pytest",
            account_snapshot={"game_account": "inline-recovery-account"},
        )

        assert order.account_id is not None
        account = seeded_db.get(Account, order.account_id)
        assert account is not None
        assert account.game_account == "inline-recovery-account"
        assert account.inventory_type == inventory_type
        assert account.status == "WAITING"
        assert account.cost_amount == Decimal("0.00")

        event, _ = post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount=Decimal("100"),
            occurred_on=TODAY,
            actor="pytest",
        )

        assert event.event_type == "BUY"
        assert account.cost_amount == Decimal("100.00")
        assert account.buy_date == TODAY
        assert account.status == "WAITING"

    def test_inline_consignment_creates_zero_cost_stock_and_rejects_purchase(self, seeded_db):
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest",
            account_snapshot={"game_account": "inline-consignment-account"},
        )
        account = seeded_db.get(Account, order.account_id)
        assert account is not None
        assert account.inventory_type == "CONSIGNMENT"
        assert account.status == "WAITING"
        assert account.cost_amount == Decimal("0.00")

        for options in ({}, {"portion": "PRINCIPAL"}):
            with pytest.raises(Validation, match="代挂业务不允许 BUY") as exc:
                post_event(
                    seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
                    occurred_on=TODAY, actor="pytest", **options,
                )
            assert exc.value.code == ErrorCode.VALIDATION_ERROR
        assert account.cost_amount == 0
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id)) is None
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id)) is None


    def test_th_order_accepts_only_one_sell_event(self, seeded_db):
        account = _new_account(seeded_db, game_account="th-stock-acc")
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest", account_id=account.id
        )
        buy, _ = post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount=Decimal("100"),
            occurred_on=TODAY,
            actor="pytest",
        )
        post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="SELL",
            amount=Decimal("120"),
            occurred_on=TODAY,
            actor="pytest",
        )

        with pytest.raises(Validation, match="只能登记一次 SELL"):
            post_event(
                seeded_db,
                order.id,
                pool_id=1, event_type="SELL",
                amount=Decimal("10"),
                occurred_on=TODAY,
                actor="pytest",
                offset_event_id=buy.id,
            )

    def test_unknown_account_is_rejected_before_database_flush(self, seeded_db):
        with pytest.raises(NotFound) as exc:
            create_order(
                seeded_db,
                form_extra={"business_responsible_ids": [1]}, order_type="HS",
                trade_date=TODAY,
                actor="pytest",
                account_id=999999,
            )

        assert exc.value.details == {"account_id": 999999}

    def test_invalid_participant_roles_are_rejected_before_database_flush(self, seeded_db):
        customer = _customer(seeded_db)
        with pytest.raises(Validation) as exc:
            create_order(
                seeded_db,
                form_extra={"business_responsible_ids": [1]}, order_type="HS",
                trade_date=TODAY,
                actor="pytest",
                customer_roles=[(customer.id, "INVALID")],
            )

        assert exc.value.code == ErrorCode.PARTICIPANT_ROLE_INVALID

    def test_settled_installment_requires_service_delivery_without_cashflow(self, seeded_db):
        order = _settled_hs_installment(seeded_db)
        contract = seeded_db.scalar(
            select(Installment).where(Installment.order_id == order.id)
        )
        assert contract is not None
        with pytest.raises(Validation, match="分期交付流程"):
            post_event(
                seeded_db,
                order.id,
                event_type=EventType.DELIVER.value,
                occurred_on=TODAY,
                actor="pytest",
                note="客户自行换绑凭证",
            )
        assert seeded_db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == EventType.DELIVER.value,
        )) is None
        inst_delivery.deliver(
            seeded_db,
            contract.id,
            delivered_on=TODAY,
            note="客户自行换绑凭证",
            actor="pytest",
        )
        event = seeded_db.scalar(
            select(OrderEvent)
            .where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.DELIVER.value,
            )
            .order_by(OrderEvent.id.desc())
        )
        assert event is not None
        seeded_db.commit()
        assert event.amount == Decimal("0.00")
        assert seeded_db.scalar(
            select(Cashflow).where(
                Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
            )
        ) is None
        assert order.status == "COMPLETED"
        with pytest.raises(Conflict) as exc:
            post_event(
                seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("100"),
                occurred_on=TODAY, actor="pytest",
            )
        assert exc.value.code == ErrorCode.ORDER_STATUS_CONFLICT


    def test_full_sale_can_record_sell_delivery_without_cashflow(self, seeded_db):
        account = _new_account(seeded_db, game_account="full-sale-delivery")
        order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id,
            form_extra={"business_responsible_ids": [1], "bound_phone": "13700000000", "bound_phone_owner": "原买号绑定人", "intermediary_platform": "买号平台"},
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"),
            occurred_on=TODAY, actor="pytest",
        )
        post_event(
            seeded_db, order.id, event_type="DELIVER", delivery_direction="BUY",
            occurred_on=TODAY, actor="pytest", note="买号换绑凭证",
            bound_phone=" 13700000001 ", bound_phone_owner=" 买号绑定人 ",
        )
        assert order.form_extra["bound_phone"] == "13700000001"
        assert order.form_extra["bound_phone_owner"] == "买号绑定人"
        assert order.form_extra["intermediary_platform"] == "买号平台"
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"),
            occurred_on=TODAY, actor="pytest", portion="PROFIT",
            bound_phone="13900000001", bound_phone_owner="原卖号绑定人",
            form_extra_context={"intermediary_platform": "卖号平台", "delivery_responsible_ids": [1]},
        )
        event, flow = post_event(
            seeded_db,
            order.id,
            event_type="DELIVER",
            delivery_direction="SELL",
            occurred_on=TODAY,
            actor="pytest",
            note="客户自行换绑凭证",
            bound_phone=" 13900000002 ",
            bound_phone_owner=" 卖号绑定人 ",
        )
        assert event.event_type == EventType.DELIVER.value
        assert event.form_extra["delivery_direction"] == "SELL"
        assert order.form_extra["bound_phone"] == "13700000001"
        assert order.form_extra["bound_phone_owner"] == "买号绑定人"
        assert order.form_extra["sell_bound_phone"] == "13900000002"
        assert order.form_extra["sell_bound_phone_owner"] == "卖号绑定人"
        assert order.form_extra["sell_intermediary_platform"] == "卖号平台"
        assert order.form_extra["sell_delivery_responsible_ids"] == [1]
        assert account.bound_phone == "13900000002"
        assert flow is None
        assert seeded_db.scalar(
            select(Cashflow).where(
                Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
            )
        ) is None

    def test_dg_sale_can_record_sell_delivery_without_buy(self, seeded_db):
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=TODAY, actor="pytest"
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"),
            occurred_on=TODAY, actor="pytest", portion="GROSS", bound_phone="13900000001",
        )
        event, flow = post_event(
            seeded_db,
            order.id,
            event_type="DELIVER",
            delivery_direction="SELL",
            occurred_on=TODAY,
            actor="pytest",
            note="代挂订单交付凭证",
            bound_phone_owner="代挂卖号绑定人",
        )
        assert event.form_extra["delivery_direction"] == "SELL"
        assert order.form_extra["sell_bound_phone"] == "13900000001"
        assert order.form_extra["sell_bound_phone_owner"] == "代挂卖号绑定人"
        assert flow is None

    @pytest.mark.parametrize("note", [None, 123, " "])
    def test_delivery_requires_voucher_note(self, seeded_db, note):
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest"
        )
        seeded_db.commit()
        with pytest.raises(Validation, match="凭证") as exc:
            post_event(
                seeded_db, order.id, event_type="DELIVER", note=note, occurred_on=TODAY, actor="pytest"
            )
        assert exc.value.code == ErrorCode.DELIVERY_CONDITION_UNMET
        assert exc.value.details["field"] == "note"


def _delivery_trade(db, direction):
    account = _new_account(db, game_account="delivery-cycle")
    order = create_order(db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
    trade, _ = post_event(db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=TODAY, actor="pytest")
    if direction == "SELL":
        trade, _ = post_event(db, order.id, pool_id=1, event_type="SELL", amount="150", occurred_on=TODAY2, actor="pytest")
    return order, trade


@pytest.mark.parametrize("direction", ["BUY", "SELL"])
def test_delivery_registration_keeps_operator_and_rejects_earlier_date(seeded_db, seeded_client, headers, direction):
    """买卖交付允许与本次交易同日，禁止倒挂，成功后响应及事件保留所选操作人。"""
    order, trade = _delivery_trade(seeded_db, direction)
    seeded_db.commit()

    def record(day):
        return seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"event_type": "DELIVER", "delivery_direction": direction,
                                        "occurred_on": day.isoformat(), "operator_user_ids": [1], "note": "完成换绑"})

    invalid = record(trade.occurred_on - timedelta(days=1))
    assert invalid.status_code == 422 and "交付日期不能早于" in invalid.text, invalid.text
    assert not seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "DELIVER"))
    response = record(trade.occurred_on)
    assert response.status_code == 201, response.text
    event = response.json()["event"]
    assert event["operator_user_ids"] == [1]
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event["id"]).operator_user_ids == [1]


def test_reopened_buy_allows_one_new_delivery_per_purchase(seeded_db):
    """重新买入后，可为本轮交易交付一次，旧交付不应影响本轮。"""
    order, _ = _delivery_trade(seeded_db, "BUY")

    def deliver(day):
        return post_event(seeded_db, order.id, event_type="DELIVER", delivery_direction="BUY",
                          occurred_on=day, actor="pytest", note="买入换绑")[0]

    first = deliver(TODAY)
    post_event(seeded_db, order.id, event_type="SELL", amount="150", pool_id=1, occurred_on=TODAY, actor="pytest")
    post_event(seeded_db, order.id, event_type="BUY", amount="130", pool_id=1, occurred_on=TODAY2, actor="pytest")
    with pytest.raises(Validation, match="交付日期不能早于"):
        deliver(TODAY)
    second = deliver(TODAY2)
    assert first.id != second.id
    with pytest.raises(Validation, match="已经登记"):
        deliver(TODAY2)


@pytest.mark.parametrize("extra", [{}, {"delivery_direction": None}, {"delivery_direction": "BUY"}])
def test_delivery_direction_cannot_be_erased_or_changed_to_bypass_duplicate_check(seeded_db, seeded_client, headers, extra):
    """执行明细改动不能清除或更换交付方向，拒绝后依然阻断重复交付。"""
    order, _ = _delivery_trade(seeded_db, "SELL")
    event, _ = post_event(seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY2, actor="pytest", note="售出换绑")
    seeded_db.commit()
    result = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": event.id, "expected_amount": "0", "amount": "0", "form_extra": extra,
        "expected": event_original(seeded_db, event.id, "form_extra"),
    }]})
    assert result.status_code == 422 and "交付方向" in result.text, result.text
    seeded_db.rollback()
    assert event.form_extra["delivery_direction"] == "SELL"
    with pytest.raises(Validation, match="已经登记"):
        post_event(seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY2, actor="pytest", note="售出换绑")


@pytest.mark.parametrize("direction", ["BUY", "SELL"])
@pytest.mark.parametrize("move_trade", [True, False])
def test_edit_delivery_and_trade_dates_are_validated_together(seeded_db, seeded_client, headers, direction, move_trade):
    """改交易或交付均不能导致日期倒挂，同次一起后移则按最终日期核对。"""
    order, trade = _delivery_trade(seeded_db, direction)
    day = trade.occurred_on
    delivery, _ = post_event(seeded_db, order.id, event_type="DELIVER", delivery_direction=direction,
                             occurred_on=day, actor="pytest", note="换绑")
    seeded_db.commit()

    def move(event, delta):
        return {"id": event.id, "expected_amount": str(event.amount), "amount": str(event.amount),
                "expected": event_original(seeded_db, event.id, "occurred_at"),
                "occurred_at": f"{day + timedelta(days=delta)}T14:00:00"}

    path = f"/api/orders/{order.id}/execution-edit"
    invalid = move(trade, 1) if move_trade else move(delivery, -1)
    result = seeded_client.patch(path, headers=headers, json={"events": [invalid]})
    assert result.status_code == 422 and "交付日期不能早于" in result.text, result.text
    seeded_db.rollback()
    assert trade.occurred_on == delivery.occurred_on == day
    result = seeded_client.patch(path, headers=headers, json={"events": [move(trade, 1), move(delivery, 1)]})
    assert result.status_code == 200, result.text
    seeded_db.expire_all()
    assert trade.occurred_on == delivery.occurred_on == day + timedelta(days=1)


def test_reopened_recovered_stock_replaces_current_resale_and_keeps_history(seeded_db):
    """分期回收子单重新买入后清除当前转售，下一次售出换用新日期并保留历史审计。"""
    from app.business.installments.creation.create import create_installment
    from app.business.installments.dispositions.recovery import recover_account
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.installment import InstallmentDisposition

    order, _ = _delivery_trade(seeded_db, "BUY")
    contract = create_installment(seeded_db, order_id=order.id, contract_type="STOCK_SALE", principal="200",
                                  down_payment="0", periods=1, per_period="200", first_due_on=TODAY, actor="pytest")
    recovery = recover_account(seeded_db, contract.id, occurred_on=TODAY2, actor="pytest", note="逾期回收", recovery_cost="50")
    resale = select(InstallmentDisposition).where(
        InstallmentDisposition.installment_id == contract.id, InstallmentDisposition.action == "RESELL",
    )

    def post(kind, offset):
        post_event(seeded_db, recovery.related_order_id, event_type=kind, amount="90", pool_id=1,
                   occurred_on=TODAY2 + timedelta(days=offset), actor="pytest")

    post("SELL", 1)
    assert seeded_db.scalar(resale).occurred_on == TODAY2 + timedelta(days=1)
    post("BUY", 2)
    assert seeded_db.scalar(resale) is None
    assert seeded_db.scalar(select(AuditLog.id).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == contract.inst_no,
        AuditLog.action == "INSTALLMENT_RESELL", AuditLog.after_json["action"].as_string() == "RESALE_RETURN",
    )) is not None
    post("SELL", 3)
    assert seeded_db.scalars(resale).one().occurred_on == TODAY2 + timedelta(days=3)


@pytest.mark.parametrize("historical", [False, True])
def test_repurchase_obeys_previous_sale_and_refreshes_inventory(seeded_db, seeded_client, headers, historical):
    """同单重新买入不得回填到前次售出之前，导入和直接登记均按本次买入更新库龄。"""
    order, sale = _delivery_trade(seeded_db, "SELL")
    seeded_db.commit()

    def buy(day):
        return post_event(seeded_db, order.id, event_type="BUY", pool_id=1, amount="80", actor="pytest",
                          occurred_on=day, history=HistoricalEvent() if historical else None)[0]

    with pytest.raises(Validation, match="上次售出"):
        buy(TODAY)
    seeded_db.rollback()
    assert order.status == "COMPLETED"
    purchase = buy(TODAY2)
    seeded_db.commit()
    account = seeded_db.get(Account, order.account_id)
    assert account.buy_date == account.inventory_entry_at.date() == TODAY2
    assert account.status == "WAITING"
    assert account.cost_amount == Decimal("180")

    def change(event, day):
        return {"id": event.id, "expected_amount": str(event.amount), "amount": str(event.amount),
                "expected": event_original(seeded_db, event.id, "occurred_at"), "occurred_at": f"{day}T13:00:00"}

    url = f"/api/orders/{order.id}/execution-edit"
    for event, day in ((purchase, TODAY), (sale, TODAY2 + timedelta(days=1))):
        r = seeded_client.patch(url, headers=headers, json={"events": [change(event, day)]})
        assert r.status_code == 422 and "上次售出" in r.text, r.text
        seeded_db.rollback()
        assert sale.occurred_on == purchase.occurred_on == TODAY2


@pytest.mark.parametrize("direction", ["BUY", "SELL"])
def test_delivery_edit_preserves_voucher(seeded_db, seeded_client, headers, direction):
    """交付凭证说明在登记和更正时都必填，禁止空值覆盖原备注。"""
    order, trade = _delivery_trade(seeded_db, direction)
    event, _ = post_event(seeded_db, order.id, event_type="DELIVER", occurred_on=trade.occurred_on,
                          delivery_direction=direction, actor="pytest", note="原始凭证")
    seeded_db.commit()

    def edit(note):
        return seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
            "id": event.id, "expected_amount": "0", "amount": "0", "note": note,
            "expected": event_original(seeded_db, event.id, "note"),
        }]})

    for value in ("", "   ", None):
        result = edit(value)
        assert result.status_code == 422 and "凭证" in result.text, result.text
        seeded_db.rollback()
        assert event.note == "原始凭证"
    assert edit("已核实换绑").status_code == 200
    seeded_db.refresh(event)
    assert event.note == "已核实换绑"
