"""API-01 订单建单校验契约：从 TestCreateOrderValidation 拆出。"""

from __future__ import annotations

from integration.business.orders.order_contract_test_data import _order, _scoped_user

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select
from app.core.errors import ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    AccountStatus,
    CustomerStatus)
from app.business.inventory.account_create import create_account
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_merge import merge_customers
from app.customers.profiles.customer_ops.status import set_customer_status
from app.customers.profiles.customer_ops.writes import create_customer
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.settings.field_definitions.order_types import get_order_type_by_code, set_order_type_active
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

D = date(2026, 10, 4)


@pytest.mark.parametrize("kind", ["customer", "counterparty"])
@pytest.mark.parametrize("selection", ["role", "match", "use", "new"])
def test_order_existing_party_requires_its_read_grant_but_new_draft_remains_available(
    seeded_client, seeded_db, kind, selection,
):
    from app.settings.auth.session import get_current_user
    from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole

    if kind == "customer":
        party = create_customer(seeded_db, display_name="既有委托人", actor="pytest")
        order_type, role, model, other_read = "DG", "CONSIGNOR", OrderCustomerRole, "counterparty.read"
    else:
        party = create_counterparty(seeded_db, display_name="既有供货方", type="PEER", actor="pytest")
        order_type, role, model, other_read = "TH", "PEER", OrderCounterpartyRole, "customer.read"
    seeded_db.commit()
    user = CurrentUser(id=9, username="operator", owner_scope="ALL", legacy_grants=False,
                       permissions=frozenset({"order.create", other_read}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    payload = {"form_extra": {"business_responsible_ids": [1]}, "order_type": order_type, "trade_date": D.isoformat(), "account_snapshot": {"game_account": "档案权限"}}
    if selection == "role":
        payload[f"{kind}_roles"] = [{f"{kind}_id": party.id, "role": role}]
    else:
        draft = {"display_name": "全新档案" if selection == "new" else party.display_name, "role": role}
        if kind == "counterparty":
            draft["type"] = "PEER"
        if selection == "use":
            draft["resolution"] = {"action": "USE", "record_id": party.id}
        payload[f"{kind}_input"] = draft
    result = seeded_client.post("/api/orders", json=payload, headers={"Idempotency-Key": uuid4().hex})
    if selection == "new":
        assert result.status_code == 201, result.text
        linked = seeded_db.scalars(select(model).where(model.order_id == result.json()["id"])).one()
        assert getattr(linked, f"{kind}_id") != party.id
    else:
        assert result.status_code == 403, result.text
        assert seeded_db.scalar(select(Order.id)) is None


@pytest.mark.parametrize(("grant", "allowed"), [("counterparty.manage", False), ("counterparty.update", True)])
def test_order_supplier_contact_correction_uses_edit_not_status_grant(seeded_client, seeded_db, grant, allowed):
    from app.settings.auth.session import get_current_user

    party = create_counterparty(seeded_db, display_name="供货方", type="PEER", phone="旧电话", actor="pytest")
    seeded_db.commit()
    user = CurrentUser(id=9, username="operator", owner_scope="ALL", legacy_grants=False,
                       permissions=frozenset({"order.create", "counterparty.read", grant}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    draft = {"display_name": party.display_name, "type": "PEER", "role": "PEER", "phone": "新电话"}
    payload = {"form_extra": {"business_responsible_ids": [1]}, "order_type": "TH", "trade_date": D.isoformat(), "counterparty_input": draft}
    conflict = seeded_client.post("/api/orders", json=payload, headers={"Idempotency-Key": uuid4().hex})
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["details"]["allow_update"] is allowed
    draft["resolution"] = {"action": "UPDATE", "record_id": party.id, "expected_contacts": {"phone": "旧电话"}}
    saved = seeded_client.post("/api/orders", json=payload, headers={"Idempotency-Key": uuid4().hex})
    assert saved.status_code == (201 if allowed else 403), saved.text
    seeded_db.refresh(party)
    assert party.phone == ("新电话" if allowed else "旧电话")


def test_unsupported_existing_business_type_cannot_create_orders(seeded_db):
    from app.domain.foundation import OrderTypeDef

    seeded_db.add(OrderTypeDef(code="TB", name="旧类型", sequence_prefix="TB", sequence_key="ORDER_TB",
                               is_active=True, is_zero_principal=False, sort_order=1, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    with pytest.raises(Validation, match="仅支持回收、提号和代挂"):
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TB", trade_date=D, actor="pytest")


@pytest.mark.parametrize(("key", "label"), [("game_type", "游戏类型"), ("game_password", "账号密码"), ("channel_region", "渠道区服")])
def test_existing_inventory_account_respects_required_order_fields(seeded_db, key, label):
    from app.domain.trade_models.form_config import OrderFormField

    field = OrderFormField(order_type_code="TH", field_key=key, label=label, field_type="TEXT",
        required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    account = create_account(seeded_db, game_account="existing-stock", business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
    seeded_db.flush()
    with pytest.raises(Validation, match=f"字段 {label} 必填"):
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    field.required = False
    seeded_db.flush()
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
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
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest", account_id=account.id)
    field.is_active = False
    seeded_db.flush()
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest", account_id=account.id)
    assert order.account_id == account.id
    assert seeded_db.get(Account, account.id).game_password == "  keep spaces  "


@pytest.mark.parametrize("legacy", [False, True], ids=["missing-required-field", "missing-context"])
def test_foreign_inventory_is_hidden_before_account_validation(seeded_db, legacy):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="HS", field_key="game_type", label="游戏类型", field_type="TEXT",
        required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    if legacy:
        account = Account(
            game_account="scope-account",
            status=AccountStatus.WAITING.value,
            cost_amount=to_money("0"),
            created_by="another-operator",
            updated_by="another-operator",
        )
        seeded_db.add(account)
    else:
        account = create_account(
            seeded_db, game_account="foreign-stock", business_mode="SELF",
            inventory_type="RECOVERY", actor="another-operator",
        )
    seeded_db.flush()
    with pytest.raises(NotFound):
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="operator", account_id=account.id, user=_scoped_user())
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
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    account.has_secondary = False
    seeded_db.flush()
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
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
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=D, actor="pytest", account_id=account.id)
    order = create_order(seeded_db, order_type="TH", trade_date=D, actor="pytest", account_id=account.id,
        form_extra={"business_responsible_ids": [1], "region_description": "已核对"})
    assert order.form_extra["region_description"] == "已核对"


class TestCreateOrderValidation:

    def test_owner_must_access_actual_team_and_order_module(self, seeded_db):
        """入库操作人须能进入订单所在工作室，且所有所属团队的授权交集允许查看订单。"""
        from app.domain.users import Team
        from app.shared.team_scope import bind_team
        from app.settings.auth.order_ownership import require_order_operator

        first, second = Team(code="own_a", name="甲"), Team(code="own_b", name="乙")
        seeded_db.add_all([first, second])
        seeded_db.flush()
        member = seeded_db.get(User, 2)
        member.role = "OPERATOR"
        member.team_ids = [second.id, first.id]
        seeded_db.flush()
        bind_team(seeded_db, second.id)
        with pytest.raises(Validation, match="入库操作人"):
            require_order_operator(seeded_db, 2)
        bind_team(seeded_db, first.id)
        require_order_operator(seeded_db, 2)
        bind_team(seeded_db, first.id, organization=True)
        seeded_db.get(Team, second.id).enabled_modules = ["customers"]
        seeded_db.flush()
        bind_team(seeded_db, first.id)
        with pytest.raises(Validation, match="入库操作人"):
            require_order_operator(seeded_db, 2)

    @pytest.mark.parametrize(
        ("owner_id", "message"), [(1, "必须选择在职员工"), (999999, "必须选择在职员工")],
    )
    def test_order_owner_must_exist_and_be_active(self, seeded_db, owner_id, message):
        if owner_id == 1:
            seeded_db.get(User, owner_id).is_active = False
            seeded_db.flush()
        with pytest.raises(Validation, match=message):
            create_order(seeded_db, order_type="HS", trade_date=D, form_extra={"business_responsible_ids": [owner_id or 1]}, actor="pytest")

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
            form_extra={"business_responsible_ids": [9]},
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

        denied = seeded_client.post(
            f"/api/orders/{order.id}/events",
            headers={**auth, "Idempotency-Key": uuid4().hex},
            json={"event_type": "OPERATE", "operation_type": "IMAGE", "occurred_on": D.isoformat()},
        )
        assert denied.status_code == 403, denied.text

    @pytest.mark.parametrize("event_type", ["PAYMENT", "COST", "REFUND"])
    def test_order_api_rejects_removed_event(self, seeded_client, seeded_db, headers, event_type):
        order = create_order(
            seeded_db,
            form_extra={"business_responsible_ids": [1]}, order_type="HS",
            trade_date=D,
            actor="pytest",
        )
        seeded_db.commit()

        response = seeded_client.post(
            f"/api/orders/{order.id}/events",
            headers={**headers, "Idempotency-Key": uuid4().hex},
            json={
                "event_type": event_type,
                "amount": "10",
                "occurred_on": D.isoformat(),
            },
        )

        assert response.status_code == 422, response.text
        assert "事件类型必须为" in response.json()["message"]

    @pytest.mark.parametrize("status", [CustomerStatus.DISABLED.value, CustomerStatus.MERGED.value])
    def test_order_creation_validates_participants_before_creating_order(self, seeded_db, status):
        customer = create_customer(seeded_db, display_name="原客户", actor="pytest")
        if status == CustomerStatus.MERGED.value:
            target = create_customer(seeded_db, display_name="目标客户", actor="pytest")
            seeded_db.commit()
            merge_customers(
                seeded_db, source_customer_id=customer.id, target_customer_id=target.id,
                reason="同一微信", actor="admin",
            )
        else:
            set_customer_status(seeded_db, customer.id, status, actor="pytest")
        seeded_db.commit()
        assert customer.status == status

        with pytest.raises(Validation, match="不可作为新订单参与方") as exc:
            create_order(
                seeded_db,
                form_extra={"business_responsible_ids": [1]}, order_type="HS",
                trade_date=D,
                actor="operator",
                customer_roles=[(customer.id, "SELLER")],
                note="atomic-participant-validation",
            )

        assert exc.value.code == ErrorCode.CUSTOMER_DISABLED
        seeded_db.commit()
        assert seeded_db.scalar(
            select(Order.id).where(Order.note == "atomic-participant-validation")
        ) is None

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
                form_extra={"business_responsible_ids": [1]}, order_type="HS",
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
                form_extra={"business_responsible_ids": [1]}, order_type="TH",
                trade_date=D,
                actor="pytest",
                customer_roles=[(customer.id, "SELLER")],
            )

        with pytest.raises(Validation, match="TH 不允许合作方角色 SUPPLIER"):
            create_order(
                seeded_db,
                form_extra={"business_responsible_ids": [1]}, order_type="TH",
                trade_date=D,
                actor="pytest",
                counterparty_roles=[(supplier.id, "SUPPLIER")],
            )

    def test_participant_id_shape_is_rejected_before_database_flush(self, seeded_db):
        with pytest.raises(Validation, match="参与方 ID"):
            create_order(
                seeded_db,
                form_extra={"business_responsible_ids": [1]}, order_type="HS",
                trade_date=D,
                actor="pytest",
                customer_roles=[("not-an-id", "SELLER")],
            )

    @pytest.mark.parametrize(("code", "message"), [("HS", "已停用"), ("ZZ", "不存在")])
    def test_order_type_must_exist_and_be_active(self, seeded_db, code, message):
        if code == "HS":
            definition = get_order_type_by_code(seeded_db, code)
            set_order_type_active(seeded_db, definition.id, False, actor="pytest")
        with pytest.raises(Validation, match=message):
            create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=code, trade_date=D, actor="pytest")

    @pytest.mark.parametrize(
        ("order_type", "context"),
        [("HS", {}), ("DG", {"business_mode": "SELF", "inventory_type": "RECOVERY"})],
    )
    def test_order_rejects_mismatched_existing_account_context(self, seeded_db, order_type, context):
        account = Account(
            **context,
            status=AccountStatus.WAITING.value,
            cost_amount=to_money("0"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(account)
        seeded_db.flush()

        with pytest.raises(Validation, match="库存账号业务类型与订单类型不匹配"):
            _order(seeded_db, order_type=order_type, account_id=account.id)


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
                form_extra={"business_responsible_ids": [1]}, order_type="HS",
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
            form_extra={"business_responsible_ids": [1]},
            user=_scoped_user(),
        )
        assert order.business_operator_ids == [1]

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
            form_extra={"business_responsible_ids": [1]}, order_type="TH",
            trade_date=D,
            actor="pytest",
            account_id=account.id,
        )

        seeded_db.flush()
        seeded_db.refresh(order)
        assert order.account_id == account.id
        assert order.account_snapshot is None

    @pytest.mark.parametrize(
        "account_snapshot",
        [
            pytest.param(
                {'game_account': 'hs-no-media',
                 'account_description': '订单快照不承载营销资料',
                 'account_images': ['image-1']},
                id="account-snapshot-does-not-accept-inventory-media-fields",
            ),
            pytest.param(
                {'game_account': 'hs-legacy-region', 'region': '旧字段'},
                id="account-snapshot-rejects-removed-legacy-account-fields",
            ),
        ],
    )
    def test_order_snapshot_rejects_non_account_fields(self, seeded_db, account_snapshot):
        with pytest.raises(Validation, match='订单账号快照字段校验失败'):
            create_order(
                seeded_db,
                form_extra={"business_responsible_ids": [1]}, order_type='HS',
                trade_date=D,
                actor='pytest',
                account_snapshot=account_snapshot,
            )


def test_inline_password_round_trips_verbatim(seeded_db):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest",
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
                     form_extra={"business_responsible_ids": [1], "delivery_responsible_ids": [9999999]})


def test_raw_customer_note_preserves_legacy_request_digest():
    from app.business.orders.creation.create_schema import OrderCreate

    payload = OrderCreate(order_type="HS", trade_date=D)
    assert "customer_note" not in payload.model_dump(mode="json")
    payload.customer_note = ""
    assert payload.model_dump(mode="json")["customer_note"] == ""


@pytest.mark.parametrize("kind", ["customer", "counterparty"])
@pytest.mark.parametrize("later", [False, True])
def test_order_party_requires_integer_id(seeded_client, seeded_db, headers, kind, later):
    """建单及补关联拒绝错误客户和供货方编号，不能误挂到首条档案。"""
    from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole

    if kind == "customer":
        party = create_customer(seeded_db, display_name="卖号客户", actor="pytest")
        order_type, role, model = "HS", "SELLER", OrderCustomerRole
    else:
        party = create_counterparty(seeded_db, display_name="提号供货方", type="PEER", actor="pytest")
        order_type, role, model = "TH", "PEER", OrderCounterpartyRole
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest") if later else None
    seeded_db.commit()
    path = f"/api/orders/{order.id}/{kind}-roles" if later else "/api/orders"
    auth = {**headers, "Idempotency-Key": uuid4().hex}

    def submit(value):
        link = {f"{kind}_id": value, "role": role}
        body = link if later else {"form_extra": {"business_responsible_ids": [1]}, "order_type": order_type, "trade_date": D.isoformat(), f"{kind}_roles": [link]}
        return seeded_client.post(path, json=body, headers=auth)

    for invalid in (True, str(party.id), float(party.id), 2147483648):
        rejected = submit(invalid)
        assert rejected.status_code == 422, rejected.text
    assert seeded_db.scalar(select(model.id)) is None
    if not later:
        assert seeded_db.scalar(select(Order.id)) is None
    saved = submit(party.id)
    assert saved.status_code == (200 if later else 201), saved.text
    assert seeded_db.scalars(select(getattr(model, f"{kind}_id"))).all() == [party.id]


@pytest.mark.parametrize("field", ["account_id", "pool_id"])
def test_order_creation_requires_integer_inventory_owner_and_pool_ids(seeded_client, seeded_db, headers, field):
    """库存账号、负责人和付款账户编号无效时，不建单也不扣款，修正后可用原请求键提交。"""
    from app.domain.trade_models.cashflow import Cashflow

    account = create_account(seeded_db, game_account="建单关联检查", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    seeded_db.commit()
    payload = {"order_type": "HS", "trade_date": D.isoformat(), "account_id": account.id, "form_extra": {"business_responsible_ids": [1]},
               "initial_buy": {"pool_id": 1, "amount": "100.00", "occurred_on": D.isoformat()}}
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    target = payload["initial_buy"] if field == "pool_id" else payload
    valid = target[field]
    for invalid in (True, str(valid), float(valid), 2147483648):
        target[field] = invalid
        rejected = seeded_client.post("/api/orders", json=payload, headers=auth)
        assert rejected.status_code == 422, rejected.text
    assert seeded_db.scalar(select(Order.id)) is None
    assert seeded_db.scalar(select(Cashflow.id)) is None
    target[field] = valid
    for _ in range(2):
        saved = seeded_client.post("/api/orders", json=payload, headers=auth)
        assert saved.status_code == 201, saved.text
    assert seeded_db.execute(select(Order.account_id, Order.form_extra)).all() == [(account.id, {"business_responsible_ids": [1]})]
    assert seeded_db.scalars(select(Cashflow.pool_id)).all() == [1]


def test_order_customer_contact_write_requires_independent_permission(seeded_db):
    from dataclasses import replace
    from app.business.orders.participant_schema import CustomerDraftInput
    from app.business.orders.participants import resolve_customer_role
    from app.core.errors import PermissionDenied
    from app.domain.parties import Customer

    actor = CurrentUser.build(id=1, username="operator", roles=["OPERATOR"], owner_scope="ALL")
    draft = CustomerDraftInput(display_name="建单联系人", role="SELLER", phone="13800007890")
    for missing in ("customer.contact.read", "customer.contact.write"):
        restricted = replace(actor, permissions=actor.permissions - {missing})
        with pytest.raises(PermissionDenied):
            resolve_customer_role(seeded_db, draft, restricted)
    assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == draft.display_name)) is None
    customer_id, _ = resolve_customer_role(seeded_db, draft, actor)
    assert seeded_db.get(Customer, customer_id).phone == draft.phone


@pytest.mark.parametrize("kind", ["HS", "TH", "DG"])
def test_order_visibility_uses_all_inventory_operators_once(seeded_db, kind):
    """同团队多人入库仅记一单，登记人没有额外权限，归属修改即时生效。"""
    from app.shared.orders.order_access import get_order
    from app.business.orders.querying.queries import list_orders

    def member(uid):
        return CurrentUser.build(id=uid, username=f"employee{uid}", roles=["OPERATOR"], owner_scope="SELF")

    with pytest.raises(Validation, match="必填"):
        create_order(seeded_db, order_type=kind, trade_date=D, actor="admin")
    order = create_order(seeded_db, order_type=kind, trade_date=D, actor="admin",
                         form_extra={"business_responsible_ids": [2, 3]})
    assert seeded_db.scalars(select(Order.id).where(Order.has_any_operator([2, 3]))).all() == [order.id]
    for uid in (2, 3):
        assert get_order(seeded_db, order.id, member(uid)) is order
        assert list_orders(seeded_db, user=member(uid)).total == 1
    with pytest.raises(NotFound):
        get_order(seeded_db, order.id, member(1))
    order.form_extra = {"business_responsible_ids": [3]}
    seeded_db.flush()
    assert list_orders(seeded_db, user=member(2)).total == 0
