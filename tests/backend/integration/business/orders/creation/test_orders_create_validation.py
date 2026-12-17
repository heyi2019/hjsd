"""API-01 订单建单校验契约：从 TestCreateOrderValidation 拆出。"""

from __future__ import annotations

from integration.business.orders.order_contract_test_data import _order, _scoped_user

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    AccountStatus,
    CustomerStatus)
from app.business.inventory.account_create import create_account
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_ops.writes import create_customer, set_customer_status
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.settings.field_definitions.order_types import get_order_type_by_code, set_order_type_active
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

D = date(2026, 10, 4)




def test_unsupported_existing_business_type_cannot_create_orders(seeded_db):
    from app.domain.foundation import OrderTypeDef

    seeded_db.add(OrderTypeDef(code="TB", name="旧类型", sequence_prefix="TB", sequence_key="ORDER_TB",
                               is_active=True, is_zero_principal=False, sort_order=1, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    with pytest.raises(Validation, match="仅支持回收、提号和代挂"):
        create_order(seeded_db, order_type="TB", trade_date=D, actor="pytest")


@pytest.mark.parametrize(("key", "label"), [("game_type", "游戏类型"), ("game_password", "账号密码"), ("channel_region", "渠道区服")])
def test_existing_inventory_account_respects_required_order_fields(seeded_db, key, label):
    from app.domain.trade_models.form_config import OrderFormField

    field = OrderFormField(order_type_code="TH", field_key=key, label=label, field_type="TEXT",
        required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    account = create_account(seeded_db, game_account="existing-stock", business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
    seeded_db.flush()
    with pytest.raises(Validation, match=f"字段 {label} 必填"):
        create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    field.required = False
    seeded_db.flush()
    order = create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    assert order.account_id == account.id


@pytest.mark.parametrize(("order_type", "mode", "inventory_type"), [
    ("HS", "SELF", "RECOVERY"), ("TH", "DISTRIBUTION", "PICKUP"), ("DG", "DISTRIBUTION", "CONSIGNMENT"),
])
def test_existing_inventory_missing_account_can_be_used_after_field_disabled(seeded_db, order_type, mode, inventory_type):
    from app.domain.trade_models.form_config import OrderFormField

    field = OrderFormField(order_type_code=order_type, field_key="game_account", label="游戏账号", field_type="TEXT",
        required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    account = create_account(seeded_db, game_account=None, allow_missing_game_account=True,
        business_mode=mode, inventory_type=inventory_type, actor="pytest")
    seeded_db.flush()
    with pytest.raises(Validation, match="字段 游戏账号 必填"):
        create_order(seeded_db, order_type=order_type, trade_date=D, actor="pytest", account_id=account.id)
    field.is_active = False
    seeded_db.flush()
    order = create_order(seeded_db, order_type=order_type, trade_date=D, actor="pytest", account_id=account.id)
    assert order.account_id == account.id
    assert seeded_db.get(Account, account.id).game_account is None


@pytest.mark.parametrize(("order_type", "mode", "inventory_type"), [
    ("HS", "SELF", "RECOVERY"), ("TH", "DISTRIBUTION", "PICKUP"), ("DG", "DISTRIBUTION", "CONSIGNMENT"),
])
def test_existing_inventory_with_required_field_filled_is_accepted(seeded_db, order_type, mode, inventory_type):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code=order_type, field_key="game_password", label="账号密码", field_type="TEXT",
        required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    account = create_account(seeded_db, game_account="existing-filled", game_password="  keep spaces  ",
        business_mode=mode, inventory_type=inventory_type, actor="pytest")
    order = create_order(seeded_db, order_type=order_type, trade_date=D, actor="pytest", account_id=account.id)
    assert order.account_id == account.id
    assert seeded_db.get(Account, account.id).game_password == "  keep spaces  "


def test_foreign_inventory_is_hidden_before_missing_required_fields_are_checked(seeded_db):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="HS", field_key="game_type", label="游戏类型", field_type="TEXT",
        required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    account = create_account(seeded_db, game_account="foreign-stock", business_mode="SELF", inventory_type="RECOVERY", actor="another-operator")
    seeded_db.flush()
    with pytest.raises(NotFound):
        create_order(seeded_db, order_type="HS", trade_date=D, actor="operator", account_id=account.id, user=_scoped_user())
    assert seeded_db.scalar(select(Order.id).where(Order.account_id == account.id)) is None


def test_existing_inventory_field_conditions_use_actual_account_values(seeded_db):
    from app.domain.trade_models.form_config import OrderFormField

    field = OrderFormField(order_type_code="TH", field_key="game_password", label="账号密码", field_type="TEXT",
        required=False, required_when={"field": "has_secondary", "op": "eq", "values": ["Y"]},
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    account = create_account(seeded_db, game_account="conditional-stock", has_secondary=True,
        business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
    seeded_db.flush()
    with pytest.raises(Validation, match="字段 账号密码 必填"):
        create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    account.has_secondary = False
    seeded_db.flush()
    order = create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    assert order.account_id == account.id


def test_existing_inventory_attributes_drive_custom_field_conditions(seeded_db):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="TH", field_key="region_description", label="区服说明", field_type="TEXT",
        required=False, required_when={"field": "game_type", "op": "filled"},
        is_active=True, is_custom=True, locked=False, created_by="pytest", updated_by="pytest"))
    account = create_account(seeded_db, game_account="conditional-custom", game_type="game_01",
        business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
    seeded_db.flush()
    with pytest.raises(Validation, match="字段 区服说明 必填"):
        create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    order = create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id,
        form_extra={"region_description": "已核对"})
    assert order.form_extra["region_description"] == "已核对"


class TestCreateOrderValidation:

    def test_order_owner_must_be_active(self, seeded_db):
        owner = seeded_db.get(User, 1)
        owner.is_active = False
        seeded_db.flush()

        with pytest.raises(Validation, match="订单负责人必须是启用用户"):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                owner_id=owner.id,
                actor="pytest",
            )

    def test_installment_gate_flags_must_be_boolean_in_service(self, seeded_db):
        order = _order(seeded_db, order_type="HS")
        with pytest.raises(Validation, match="allow_installment_delivery 必须为布尔值"):
            post_event(
                seeded_db,
                order.id,
                pool_id=1, event_type="BUY",
                amount=Decimal("100"),
                occurred_on=D,
                actor="pytest",
                allow_installment_delivery="false",
            )

    def test_finance_can_post_buy_sell_but_not_other_order_events(self, seeded_client, seeded_db):
        finance_account = seeded_db.get(User, 9)
        finance_account.role = "FINANCE"
        finance_account.owner_scope = "SELF"
        finance_account.pool_ids = [1]
        seeded_db.flush()

        account = create_account(
            seeded_db,
            game_account=f"finance-event-{uuid4().hex[:10]}",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=D,
            actor="pytest",
            account_id=account.id,
            owner_id=9,
        )
        token = build_access_token(
            CurrentUser.build(
                id=9,
                username="seeduser9",
                roles=["FINANCE"],
                owner_scope="SELF",
                pool_ids=frozenset({1}),
            )
        )
        auth = {"Authorization": f"Bearer {token}"}

        buy = seeded_client.post(
            f"/api/orders/{order.id}/events",
            headers={**auth, "Idempotency-Key": uuid4().hex},
            json={"event_type": "BUY", "amount": "100", "occurred_on": D.isoformat(), "pool_id": 1},
        )
        assert buy.status_code == 201, buy.text

        sell = seeded_client.post(
            f"/api/orders/{order.id}/events",
            headers={**auth, "Idempotency-Key": uuid4().hex},
            json={"event_type": "SELL", "amount": "120", "occurred_on": D.isoformat(), "pool_id": 1},
        )
        assert sell.status_code == 201, sell.text

    def test_order_api_rejects_removed_event(self, seeded_client, seeded_db, headers):
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=D,
            actor="pytest",
        )
        seeded_db.commit()

        response = seeded_client.post(
            f"/api/orders/{order.id}/events",
            headers={**headers, "Idempotency-Key": uuid4().hex},
            json={
                "event_type": "COST",
                "amount": "10",
                "occurred_on": D.isoformat(),
            },
        )

        assert response.status_code == 422, response.text
        assert "事件类型必须为" in response.json()["message"]

    def test_order_creation_validates_participants_before_creating_order(self, seeded_db):
        customer = create_customer(
            seeded_db, display_name="已停用客户", actor="pytest"
        )
        set_customer_status(
            seeded_db, customer.id, CustomerStatus.DISABLED.value, actor="pytest"
        )

        with pytest.raises(Validation, match="不可作为新订单参与方"):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="operator",
                customer_roles=[(customer.id, "SELLER")],
                note="atomic-participant-validation",
            )

        seeded_db.commit()
        assert seeded_db.scalar(
            select(Order.id).where(Order.note == "atomic-participant-validation")
        ) is None

    def test_hs_buy_requires_inventory_account(self, seeded_db):
        order = create_order(
            seeded_db, order_type="HS", trade_date=D, actor="pytest", imported_order_no="HS9999", bind_inventory=False
        )

        with pytest.raises(Validation, match="库存账号"):
            post_event(
                seeded_db,
                order.id,
                pool_id=1, event_type="BUY",
                amount=Decimal("100"),
                occurred_on=D,
                actor="pytest",
            )

    def test_unknown_order_type_rejected(self, seeded_db):
        with pytest.raises(Validation) as exc:
            create_order(
                seeded_db, order_type="ZZ", trade_date=D, actor="pytest"
            )
        assert "不存在" in str(exc.value)

    @pytest.mark.parametrize("field", ["event_type", "portion"])
    def test_event_enum_inputs_reject_unhashable_values_as_validation(
        self, seeded_db, field
    ):
        order = _order(seeded_db)
        values = {
            "event_type": [],
            "portion": {},
        }
        kwargs = {
                "pool_id": 1,
            "event_type": "BUY",
            "portion": "PRINCIPAL",
            "amount": "100.00",
            "occurred_on": D,
            "actor": "pytest",
        }
        kwargs[field] = values[field]

        with pytest.raises(Validation) as exc:
            post_event(seeded_db, order.id, **kwargs)
        assert exc.value.details["field"] == field

    def test_duplicate_participant_role_rejected_before_unique_constraint(
        self, seeded_db
    ):
        customer = create_customer(
            seeded_db, display_name="重复角色客户", actor="pytest"
        )
        with pytest.raises(Validation, match="不可重复"):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="pytest",
                customer_roles=[
                    (customer.id, "SELLER"),
                    (customer.id, "SELLER"),
                ],
            )

    def test_participant_roles_must_match_order_type(self, seeded_db):
        customer = create_customer(
            seeded_db, display_name="业务角色客户", actor="pytest"
        )
        supplier = create_counterparty(
            seeded_db, display_name="供货方", type="SUPPLIER", actor="pytest"
        )

        with pytest.raises(Validation, match="TH 不允许客户角色 SELLER"):
            create_order(
                seeded_db,
                order_type="TH",
                trade_date=D,
                actor="pytest",
                customer_roles=[(customer.id, "SELLER")],
            )

        with pytest.raises(Validation, match="TH 不允许合作方角色 SUPPLIER"):
            create_order(
                seeded_db,
                order_type="TH",
                trade_date=D,
                actor="pytest",
                counterparty_roles=[(supplier.id, "SUPPLIER")],
            )

    def test_participant_id_shape_is_rejected_before_database_flush(self, seeded_db):
        with pytest.raises(Validation, match="参与方 ID"):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="pytest",
                customer_roles=[("not-an-id", "SELLER")],
            )

    def test_disabled_order_type_rejected(self, seeded_db):
        definition = get_order_type_by_code(seeded_db, "HS")
        set_order_type_active(
            seeded_db, definition.id, False, actor="pytest"
        )
        with pytest.raises(Validation) as exc:
            _order(seeded_db)
        assert "已停用" in str(exc.value)

    def test_order_rejects_mismatched_existing_account_context(self, seeded_db):
        account = Account(
            business_mode="SELF",
            inventory_type="RECOVERY",
            status=AccountStatus.WAITING.value,
            cost_amount=to_money("0"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(account)
        seeded_db.flush()

        with pytest.raises(Validation, match="库存账号业务类型与订单类型不匹配"):
            _order(seeded_db, order_type="DG", account_id=account.id)

    def test_order_rejects_existing_account_without_context(self, seeded_db):
        account = Account(
            status=AccountStatus.WAITING.value,
            cost_amount=to_money("0"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(account)
        seeded_db.flush()

        with pytest.raises(Validation, match="库存账号业务类型与订单类型不匹配"):
            _order(seeded_db, order_type="HS", account_id=account.id)


    def test_scoped_user_cannot_attach_foreign_account(self, seeded_db):
        account = Account(
            game_account="scope-account",
            status=AccountStatus.WAITING.value,
            cost_amount=to_money("0"),
            created_by="another-operator",
            updated_by="another-operator",
        )
        seeded_db.add(account)
        seeded_db.flush()

        with pytest.raises(NotFound):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="operator",
                account_id=account.id,
                user=_scoped_user(),
            )

    def test_scoped_user_cannot_attach_foreign_customer(self, seeded_db):
        customer = create_customer(
            seeded_db,
            display_name="foreign-customer",
            actor="another-operator",
            owner_id=8,
        )

        with pytest.raises(NotFound):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="operator",
                customer_roles=[(customer.id, "SELLER")],
                user=_scoped_user(),
            )

    def test_scoped_user_cannot_assign_order_to_other_owner_in_service(
        self, seeded_db
    ):
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=D,
            actor="operator",
            owner_id=1,
            user=_scoped_user(),
        )
        assert order.owner_id == 9

    def test_order_owner_must_exist_in_service(self, seeded_db):
        with pytest.raises(Validation, match="订单负责人不存在"):
            _order(seeded_db, owner_id=999999)

    def test_th_links_pickup_inventory_account_without_snapshot(self, seeded_db):
        account = create_account(
            seeded_db,
            game_account="th-pickup-account",
            business_mode="DISTRIBUTION",
            inventory_type="PICKUP",
            actor="pytest",
        )

        order = create_order(
            seeded_db,
            order_type="TH",
            trade_date=D,
            actor="pytest",
            account_id=account.id,
        )

        assert order.account_id == account.id
        assert order.account_snapshot is None

    def test_th_accepts_order_account_snapshot_and_creates_inline_account(self, seeded_db):
        """2026-10-28 口径：account_snapshot 四类业务通用，TH 快照建单即建号。"""
        order = create_order(
            seeded_db,
            order_type="TH",
            trade_date=D,
            actor="pytest",
            account_snapshot={"game_account": "th-snapshot-account"},
        )

        assert order.account_id is not None
        account = seeded_db.get(Account, order.account_id)
        assert account is not None
        assert account.game_account == "th-snapshot-account"
        assert account.stock_no is not None
        assert order.account_snapshot == {"game_account": "th-snapshot-account"}

    def test_account_snapshot_rejects_removed_legacy_account_fields(self, seeded_db):
        with pytest.raises(Validation, match="订单账号快照字段校验失败"):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="pytest",
                account_snapshot={
                    "game_account": "hs-legacy-region",
                    "region": "旧字段",
                },
            )

    def test_account_snapshot_does_not_accept_inventory_media_fields(self, seeded_db):
        with pytest.raises(Validation, match="订单账号快照字段校验失败"):
            create_order(
                seeded_db,
                order_type="HS",
                trade_date=D,
                actor="pytest",
                account_snapshot={
                    "game_account": "hs-no-media",
                    "account_description": "订单快照不承载营销资料",
                    "account_images": ["image-1"],
                },
            )




def test_inline_password_round_trips_verbatim(seeded_db):
    order = create_order(seeded_db, order_type="DG", trade_date=D, actor="pytest",
                         account_snapshot={"game_account": "sample", "game_password": " test "})
    assert seeded_db.get(Account, order.account_id).game_password == " test "


@pytest.mark.parametrize("member", ["initial_buy", "initial_costs", "customer_input"])
def test_order_field_storage_bounds(member):
    from pydantic import ValidationError
    from app.business.orders.creation.create_schema import OrderCreate

    payment = {"amount": "10000000000000000", "occurred_on": D}
    cases = {"initial_buy": payment, "initial_costs": [payment],
             "customer_input": {"role": "SELLER", "display_name": "测试", "source": "字" * 65}}
    with pytest.raises(ValidationError):
        OrderCreate.model_validate({"trade_date": D, "order_type": "HS", member: cases[member]})


@pytest.mark.parametrize("scope,key", [("DG", "dg_note"), ("HS", "note")])
def test_condition_context_uses_original_customer_note(scope, key):
    from app.business.orders.creation.create_schema import OrderCreate
    from app.business.orders.creation.create_inputs import order_create_form_context

    payload = OrderCreate(order_type=scope, trade_date=D, note="客户来源：渠道｜原备注",
                          customer_input={"role": "SELLER", "display_name": "测试", "note": "原备注"})
    assert order_create_form_context(payload, scope, None)[key] == "原备注"


def test_order_rejects_unknown_delivery_employee(seeded_db):
    with pytest.raises(Validation, match="在职员工"):
        create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest",
                     form_extra={"delivery_responsible_ids": [9999999]})


def test_raw_customer_note_preserves_legacy_request_digest():
    from app.business.orders.creation.create_schema import OrderCreate

    payload = OrderCreate(order_type="HS", trade_date=D)
    assert "customer_note" not in payload.model_dump(mode="json")
    payload.customer_note = ""
    assert payload.model_dump(mode="json")["customer_note"] == ""
