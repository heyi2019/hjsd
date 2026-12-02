"""API-01 分期 HTTP API 契约：TestInstallmentsApi 拆出（12 tests）。"""

from __future__ import annotations

from _installment_service_data import _account, _order, _buy, _contract

from uuid import uuid4

from datetime import date
from decimal import Decimal
import pytest
from _execution_snapshot import event_original
from sqlalchemy import select
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    EventType,
    InstallmentContractType,
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.domain.foundation import Pool
from app.domain.parties import Customer, OrderCustomerRole
from app.core.database import get_db
from app.business.installments import recovery as inst_recovery
from app.business.installments import overdue as inst_overdue
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


def test_sale_installment_plan_preview(seeded_client, headers):
    response = seeded_client.post("/api/installments/plan", headers=headers, json={
        "sale_amount": "1000.00", "down_payment": "100.00", "service_fee": "10.00", "periods": 3,
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert Decimal(result["base_amount"]) == Decimal("900.00")
    assert Decimal(result["total_schedule_amount"]) == Decimal("910.00")
    assert Decimal(result["per_period"]) == Decimal("303.34")
    assert Decimal(result["last_period"]) == Decimal("303.32")






class TestInstallmentsApi:
    @pytest.mark.parametrize(("action", "scope", "dependency"), [
        ("payments", "INSTPAY", "amount"),
        ("settle-early", "INSTSETTLE", "paid_on"),
        ("cancel", "INSTCANCEL", "reason"),
        ("order-cancel", "INVCANCEL", "reason"),
        ("waive", "INSTWAIVE", "reason"),
        ("extend", "INSTEXTEND", "new_due_on"),
        ("default", "INSTDEFAULT", "reason"),
        ("recover", "INSTRECOVER", "note"),
        ("deliver", "INSTDELIVER", "delivered_on"),
    ])
    def test_installment_conditional_fields_follow_action_values(
        self, seeded_client, seeded_db, headers, action, scope, dependency,
    ):
        account = _account(seeded_db, f"conditional-installment-{action}")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        created = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
            "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": pool.id, "operator_user_ids": [1],
        })
        assert created.status_code == 201, created.text
        contract = seeded_db.get(Installment, created.json()["id"])
        base = f"/api/installments/{contract.id}"
        if action in {"default", "recover"}:
            contract.status = "OVERDUE"
        elif action == "deliver":
            settled = seeded_client.post(f"{base}/settle-early", headers=headers, json={"paid_on": TODAY.isoformat()})
            assert settled.status_code == 200, settled.text
        seeded_db.flush()

        if action == "payments":
            url, payload = f"{base}/payments", {"amount": "25", "paid_on": TODAY.isoformat(), "period_no": 1}
        elif action == "settle-early":
            url, payload = f"{base}/settle-early", {"paid_on": TODAY.isoformat()}
        elif action in {"cancel", "order-cancel"}:
            url, payload = f"{base}/{action}", {"cancelled_on": TODAY.isoformat(), "reason": "取消原因"}
        elif action == "waive":
            url, payload = f"{base}/schedules/1/waive", {"amount": "25", "waived_on": TODAY.isoformat(), "reason": "减免原因"}
        elif action == "extend":
            url, payload = f"{base}/schedules/1/extend", {"new_due_on": "2027-01-12", "reason": "展期原因"}
        elif action == "default":
            url, payload = f"{base}/default", {"reason": "违约原因"}
        elif action == "recover":
            url, payload = f"{base}/recover", {"occurred_on": TODAY.isoformat(), "note": "回收说明", "recovery_cost": "0"}
        else:
            url, payload = f"{base}/deliver", {"delivered_on": TODAY.isoformat(), "note": "换绑凭证", "operator_user_ids": [1]}

        core_field = seeded_db.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == scope, OrderFormField.field_key == dependency,
        ))
        if core_field is None:
            core_field = create_order_form_field(seeded_db, order_type_code=scope, field_key=dependency,
                                                 label="依赖字段", actor="pytest")
            core_field.is_custom = False
            seeded_db.flush()
        create_order_form_field(
            seeded_db, order_type_code=scope, field_key="receipt", label="条件凭据", actor="pytest",
            required_when={"field": dependency, "op": "filled"},
        )
        seeded_db.commit()
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "条件凭据" in missing.text
        spoofed = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {dependency: ""}})
        assert spoofed.status_code == 422, spoofed.text
        assert "条件凭据" in spoofed.text
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"receipt": "凭据A"}})
        assert saved.status_code == 200, saved.text
        seeded_db.refresh(contract)
        assert contract.form_extra["receipt"] == "凭据A"

    @pytest.mark.parametrize(("action", "scope", "other_scope"), [
        ("payments", "INSTPAY", "INSTSETTLE"),
        ("settle-early", "INSTSETTLE", "INSTPAY"),
        ("cancel", "INSTCANCEL", "INVCANCEL"),
        ("order-cancel", "INVCANCEL", "INSTCANCEL"),
    ])
    def test_installment_actions_use_their_own_fields(self, seeded_client, seeded_db, headers, action, scope, other_scope):
        account = _account(seeded_db, f"installment-fields-{action}")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        created = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
            "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": pool.id, "operator_user_ids": [1],
        })
        assert created.status_code == 201, created.text
        installment_id = created.json()["id"]
        for field_scope, key, label in [
            (scope, "receipt", "本操作凭据"), (other_scope, "other_receipt", "其他操作凭据"),
            ("FUNDFLOW", "flow_receipt", "资金明细凭据"),
            ("FUNDREVERSE", "reverse_receipt", "冲销凭据"),
        ]:
            if field_scope in {"FUNDFLOW", "FUNDREVERSE"}:
                seeded_db.add(OrderFormField(order_type_code=field_scope, field_key=key, label=label,
                                             field_type="TEXT", required=True, is_custom=True,
                                             created_by="pytest", updated_by="pytest"))
            else:
                create_order_form_field(seeded_db, order_type_code=field_scope, field_key=key,
                                        label=label, required=True, actor="pytest")
        seeded_db.commit()
        if action == "payments":
            payload = {"amount": "50", "paid_on": TODAY.isoformat(), "period_no": 1, "pool_id": pool.id}
        elif action == "settle-early":
            payload = {"paid_on": TODAY.isoformat(), "pool_id": pool.id}
        else:
            payload = {"cancelled_on": TODAY.isoformat(), "reason": "取消"}
        url = f"/api/installments/{installment_id}/{action}"
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "本操作凭据" in missing.text
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"receipt": "凭据A"}})
        assert saved.status_code == 200, saved.text
        installment = saved.json().get("installment", saved.json())
        assert installment["form_extra"]["receipt"] == "凭据A"

    def test_stock_sale_automatic_down_payment_ignores_other_forms(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "automatic-down-payment-fields")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        for scope, key in [("INSTPAY", "pay_receipt"), ("FUNDFLOW", "flow_receipt")]:
            if scope == "FUNDFLOW":
                seeded_db.add(OrderFormField(order_type_code=scope, field_key=key, label="其他表单凭据",
                                             field_type="TEXT", required=True, is_custom=True,
                                             created_by="pytest", updated_by="pytest"))
            else:
                create_order_form_field(seeded_db, order_type_code=scope, field_key=key,
                                        label="其他表单凭据", required=True, actor="pytest")
        seeded_db.commit()
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
            "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": pool.id, "operator_user_ids": [1],
        })
        assert response.status_code == 201, response.text
        assert Decimal(response.json()["paid_amount"]) == Decimal("50")

    @pytest.mark.parametrize(("order_type", "scope", "installment"), [
        ("HS", "SALEREC", False), ("TH", "SALETH", False), ("DG", "SALEDG", False),
        ("HS", "SALEREC", True), ("TH", "SALETH", True),
    ])
    def test_stock_sale_uses_its_own_custom_fields(self, seeded_client, seeded_db, headers, order_type, scope, installment):
        from app.business.inventory.account_create import create_account

        inventory_type = {"HS": "RECOVERY", "TH": "PICKUP", "DG": "CONSIGNMENT"}[order_type]
        account = create_account(
            seeded_db, game_account=f"sale-fields-{order_type}-{installment}",
            business_mode="SELF" if order_type == "HS" else "DISTRIBUTION",
            inventory_type=inventory_type, actor="pytest",
        )
        order = _order(seeded_db, order_type=order_type, account_id=account.id)
        if order_type != "DG":
            _buy(seeded_db, order.id, "100")
        for field_scope, key, label in [
            (scope, "sale_receipt", "售出凭据"),
            ("REFUND", "cashflow_receipt", "收支凭据"),
        ]:
            create_order_form_field(seeded_db, order_type_code=field_scope, field_key=key,
                                    label=label, required=True, section="DELIVER" if field_scope == scope else "EXTRA", actor="pytest")
        # 旧库可能留有停用前的配置，售出不能误用该字段的必填规则。
        seeded_db.add(OrderFormField(order_type_code="ORDEREDIT", field_key="edit_receipt", label="订单编辑凭据",
                                     field_type="TEXT", required=True, is_custom=True, is_active=True,
                                     created_by="pytest", updated_by="pytest"))
        seeded_db.commit()
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        if installment:
            url = "/api/installments/stock-sale"
            payload = {"order_id": order.id, "principal": "200", "down_payment": "50",
                       "periods": 1, "per_period": "150", "first_due_on": TODAY.isoformat(),
                       "paid_on": TODAY.isoformat(), "pool_id": pool.id, "operator_user_ids": [1]}
        else:
            url = f"/api/orders/{order.id}/stock-sale"
            payload = {"amount": "200", "occurred_on": TODAY.isoformat(),
                       "pool_id": pool.id, "operator_user_ids": [1]}
        payload["delivery_form_extra"] = {"delivery_responsible_ids": [1]}

        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "售出凭据" in missing.text

        created = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"sale_receipt": "凭据A"}})
        assert created.status_code == 201, created.text
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        assert event.form_extra["sale_receipt"] == "凭据A"
        assert seeded_db.get(Order, order.id).form_extra["sell_delivery_responsible_ids"] == [1]
        edited = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [{"id": event.id, "expected_amount": str(event.amount), "amount": str(event.amount),
                        "form_extra": {**event.form_extra, "sale_receipt": "凭据B"}, "expected": event_original(seeded_db, event.id, 'form_extra')}],
        })
        assert edited.status_code == 200, edited.text
        detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        shown = next(item for item in detail.json()["orders"][0]["events"] if item["id"] == event.id)
        assert shown["form_extra"]["sale_receipt"] == "凭据B"

    @pytest.mark.parametrize("installment", [False, True])
    def test_stock_sale_conditional_fields_use_actual_payment_method(self, seeded_client, seeded_db, headers, installment):
        account = _account(seeded_db, f"sale-payment-condition-{installment}")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        payment_method = create_order_form_field(
            seeded_db, order_type_code="SALEREC", field_key="payment_method",
            label="付款方式", actor="pytest",
        )
        payment_method.is_custom = False
        seeded_db.flush()
        for method, field_key, label in [
            ("FULL", "full_receipt", "全款凭据"),
            ("INSTALLMENT", "installment_receipt", "分期凭据"),
        ]:
            create_order_form_field(
                seeded_db, order_type_code="SALEREC", field_key=field_key, label=label,
                required_when={"field": "payment_method", "op": "eq", "values": [method]},
                actor="pytest",
            )
        seeded_db.commit()
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        if installment:
            url = "/api/installments/stock-sale"
            payload = {"order_id": order.id, "principal": "200", "down_payment": "50",
                       "periods": 1, "per_period": "150", "first_due_on": TODAY.isoformat(),
                       "paid_on": TODAY.isoformat(), "pool_id": pool.id, "operator_user_ids": [1]}
            field_key, expected_label, spoofed_method = "installment_receipt", "分期凭据", "FULL"
        else:
            url = f"/api/orders/{order.id}/stock-sale"
            payload = {"amount": "200", "occurred_on": TODAY.isoformat(),
                       "pool_id": pool.id, "operator_user_ids": [1]}
            field_key, expected_label, spoofed_method = "full_receipt", "全款凭据", "INSTALLMENT"

        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert expected_label in missing.text

        spoofed = seeded_client.post(
            url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"payment_method": spoofed_method}},
        )
        assert spoofed.status_code == 422, spoofed.text
        assert expected_label in spoofed.text

        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {field_key: "凭据A"}})
        assert saved.status_code == 201, saved.text
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        assert event.form_extra[field_key] == "凭据A"
        assert "payment_method" not in event.form_extra

    @pytest.mark.parametrize(("order_type", "installment", "dependency"), [
        ("HS", False, "amount"), ("TH", False, "pool_id"), ("DG", False, "sale_amount"),
        ("HS", False, "operator_user_ids"), ("HS", False, "customer_nickname"),
        ("TH", False, "intermediary_platform"), ("HS", False, "cashflow_note"),
        ("HS", True, "amount"), ("TH", True, "pool_id"), ("HS", True, "down_payment"),
        ("HS", True, "periods"), ("TH", True, "per_period"),
        ("HS", True, "customer_nickname"), ("TH", True, "intermediary_platform"),
    ])
    def test_stock_sale_conditions_use_actual_form_values(self, seeded_client, seeded_db, headers, order_type, installment, dependency):
        from app.business.inventory.account_create import create_account

        account = create_account(seeded_db, game_account=f"sale-condition-{order_type}-{installment}-{dependency}",
            business_mode="SELF" if order_type == "HS" else "DISTRIBUTION",
            inventory_type={"HS": "RECOVERY", "TH": "PICKUP", "DG": "CONSIGNMENT"}[order_type], actor="pytest")
        order = _order(seeded_db, order_type=order_type, account_id=account.id)
        if order_type != "DG":
            _buy(seeded_db, order.id, "100")
        scope = {"HS": "SALEREC", "TH": "SALETH", "DG": "SALEDG"}[order_type]
        core = seeded_db.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == scope, OrderFormField.field_key == dependency,
        ))
        if core is None:
            core = create_order_form_field(seeded_db, order_type_code=scope, field_key=dependency,
                                           label="依赖字段", actor="pytest")
            core.is_custom = False
            seeded_db.flush()
        create_order_form_field(seeded_db, order_type_code=scope, field_key="receipt", label="售出凭据",
                                required_when={"field": dependency, "op": "filled"}, actor="pytest")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        if installment:
            url = "/api/installments/stock-sale"
            payload = {"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 2,
                       "per_period": "75", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
                       "pool_id": pool.id, "operator_user_ids": [1]}
        else:
            url = f"/api/orders/{order.id}/stock-sale"
            payload = {"amount": "200", "sale_amount": "250", "occurred_on": TODAY.isoformat(),
                       "pool_id": pool.id, "operator_user_ids": [1], "note": "收款备注"}
        if dependency == "customer_nickname":
            payload["customer_input"] = {"display_name": "售出客户", "role": "CONSIGNOR" if order_type == "DG" else "BUYER"}
        check_other_platform = installment and dependency == "intermediary_platform"
        if dependency == "intermediary_platform":
            payload["delivery_form_extra"] = {"intermediary_platform": "测试平台"}
        if check_other_platform:
            payload["delivery_form_extra"] = {"intermediary_platform": "其他", "intermediary_platform_other": "分期平台"}
            other_field = create_order_form_field(seeded_db, order_type_code=scope, field_key="intermediary_platform_other",
                                                 label="其他平台", actor="pytest")
            other_field.is_custom = False
            seeded_db.flush()
            create_order_form_field(seeded_db, order_type_code=scope, field_key="receipt_other", label="其他平台凭据",
                                    required_when={"field": "intermediary_platform_other", "op": "filled"}, actor="pytest")
        seeded_db.commit()

        def transactional_db():
            try:
                yield seeded_db
                seeded_db.commit()
            except Exception:
                seeded_db.rollback()
                raise
        seeded_client.app.dependency_overrides[get_db] = transactional_db
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422 and "售出凭据" in missing.text
        spoofed = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {dependency: ""}})
        assert spoofed.status_code == 422 and "售出凭据" in spoofed.text
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL")) is None
        receipt = {"receipt": "凭据A"}
        if check_other_platform:
            missing_other = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {
                **receipt, "intermediary_platform_other": "",
            }})
            assert missing_other.status_code == 422 and "其他平台凭据" in missing_other.text
            receipt["receipt_other"] = "凭据B"
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": receipt})
        assert saved.status_code == 201, saved.text
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        assert event.form_extra["receipt"] == "凭据A"

    @pytest.mark.parametrize("installment", [False, True])
    def test_stock_sale_optional_customer_cannot_be_faked_by_extra(self, seeded_client, seeded_db, headers, installment):
        account = _account(seeded_db, f"sale-optional-customer-{installment}")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        core = seeded_db.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == "SALEREC", OrderFormField.field_key == "customer_nickname",
        ))
        if core is None:
            core = create_order_form_field(seeded_db, order_type_code="SALEREC", field_key="customer_nickname",
                                           label="客户昵称", actor="pytest")
            core.is_custom = False
            seeded_db.flush()
        create_order_form_field(seeded_db, order_type_code="SALEREC", field_key="receipt", label="售出凭据",
                                required_when={"field": "customer_nickname", "op": "filled"}, actor="pytest")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        if installment:
            url = "/api/installments/stock-sale"
            payload = {"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
                       "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(), "pool_id": pool.id}
        else:
            url = f"/api/orders/{order.id}/stock-sale"
            payload = {"amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": pool.id}
        payload["form_extra"] = {"customer_nickname": "伪造客户"}
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert saved.status_code == 201, saved.text
        assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "伪造客户")) is None

    def test_buy_does_not_require_unrelated_cashflow_fields(self, seeded_db):
        account = _account(seeded_db, "buy-with-cashflow-custom-field")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        create_order_form_field(seeded_db, order_type_code="REFUND", field_key="receipt",
                                label="收支凭据", required=True, actor="pytest")
        _buy(seeded_db, order.id, "100")
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "BUY"))

    def test_sale_customer_creation_keeps_customer_permission_check(self, seeded_db):
        from app.business.shared.operations.sale import apply_sale_details
        from app.business.orders.participant_schema import CustomerDraftInput
        from app.core.errors import PermissionDenied
        from app.core.security import PERM_ORDER_UPDATE
        order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "sale-customer-permission").id)
        user = CurrentUser(id=1, username="admin", permissions=frozenset({PERM_ORDER_UPDATE}), owner_scope="ALL")
        with pytest.raises(PermissionDenied):
            apply_sale_details(seeded_db, order.id,
                customer_input=CustomerDraftInput(display_name="无权限新建", role="BUYER"),
                delivery_form_extra=None, user=user)
        assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "无权限新建")) is None

    def test_full_stock_sale_saves_buyer_delivery_and_cashflow_together(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "atomic-full-sale")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        account.bound_phone = "13800000001"
        order.form_extra = {"intermediary_platform": "其他", "intermediary_platform_other": "旧平台", "bound_phone_owner": "买号绑定人", "delivery_responsible_ids": [2]}
        seeded_db.flush()
        _buy(seeded_db, order.id, "100")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        response = seeded_client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": pool.id,
            "operator_user_ids": [1], "customer_input": {"display_name": "完整售出买家", "role": "BUYER"},
            "delivery_form_extra": {"delivery_responsible_ids": [1], "intermediary_platform": "盼之", "intermediary_platform_other": None, "bound_phone": "13900000002", "bound_phone_owner": "卖号绑定人"},
        })
        assert response.status_code == 201, response.text
        customer = seeded_db.scalar(select(Customer).where(Customer.display_name == "完整售出买家"))
        assert customer is not None
        assert seeded_db.scalar(select(OrderCustomerRole.id).where(OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == customer.id, OrderCustomerRole.role == "BUYER"))
        seeded_db.refresh(order)
        assert order.form_extra["delivery_responsible_ids"] == [2]
        assert order.form_extra["intermediary_platform"] == "其他"
        assert order.form_extra["intermediary_platform_other"] == "旧平台"
        assert order.form_extra["bound_phone"] == "13800000001"
        assert order.form_extra["bound_phone_owner"] == "买号绑定人"
        assert order.form_extra["sell_delivery_responsible_ids"] == [1]
        assert order.form_extra["sell_intermediary_platform"] == "盼之"
        assert order.form_extra["sell_intermediary_platform_other"] is None
        assert order.form_extra["sell_bound_phone"] == "13900000002"
        assert order.form_extra["sell_bound_phone_owner"] == "卖号绑定人"
        seeded_db.refresh(account)
        assert account.bound_phone == "13900000002"
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id, Cashflow.category == "SELL"))

    @pytest.mark.parametrize("installment", [True, False])
    @pytest.mark.parametrize("with_qq", [True, False])
    def test_sale_links_correct_same_name_buyer(self, seeded_client, seeded_db, headers, with_qq, installment):
        from app.customers.profiles.customer_ops.writes import create_customer
        def request_transaction():
            with seeded_db.begin_nested():
                yield seeded_db
        seeded_client.app.dependency_overrides[get_db] = request_transaction
        keyed = {**headers, "Idempotency-Key": uuid4().hex}
        buyers = [create_customer(seeded_db, display_name="同名买家", qq=number, actor="pytest") for number in ("111", "222")]
        order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "sale-qq").id)
        _buy(seeded_db, order.id, "100")
        customer = {"display_name": "同名买家", "role": "BUYER"}
        payload = {"amount": "150", "occurred_on": TODAY.isoformat(), "pool_id": 1, "operator_user_ids": [1], "customer_input": customer}
        url = f"/api/orders/{order.id}/stock-sale"
        if installment:
            url = "/api/installments/stock-sale"
            payload = {"order_id": order.id, "principal": "150", "down_payment": "50", "periods": 1,
                       "per_period": "100", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
                       "pool_id": 1, "operator_user_ids": [1], "customer_input": customer}
        if with_qq:
            customer["qq"] = "222"
        else:
            customer["phone"] = "仅本次售出填写"
            conflict = seeded_client.post(url, headers=keyed, json=payload)
            assert conflict.status_code == 409, conflict.text
            assert [row["number"] for row in conflict.json()["details"]["candidates"]] == [item.customer_no for item in buyers]
            customer["resolution"] = {"action": "USE", "record_id": buyers[1].id}
        saved = seeded_client.post(url, headers=keyed, json=payload)
        assert saved.status_code == 201, saved.text
        seeded_db.refresh(buyers[1])
        assert buyers[1].phone is None
        assert seeded_db.scalar(select(OrderCustomerRole.customer_id).where(
            OrderCustomerRole.order_id == order.id, OrderCustomerRole.role == "BUYER")) == buyers[1].id

    def test_full_stock_sale_failure_rolls_back_buyer_and_delivery(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "atomic-full-failed")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        order_id, account_id = order.id, account.id
        seeded_db.commit()
        def transactional_db():
            try:
                yield seeded_db
                seeded_db.commit()
            except Exception:
                seeded_db.rollback()
                raise
        seeded_client.app.dependency_overrides[get_db] = transactional_db
        response = seeded_client.post(f"/api/orders/{order_id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": 999999999,
            "operator_user_ids": [1], "customer_input": {"display_name": "失败时不留买家", "role": "BUYER"},
            "delivery_form_extra": {"delivery_responsible_ids": [1]},
        })
        assert response.status_code in (400, 404, 409, 422), response.text
        seeded_db.expire_all()
        assert seeded_db.get(Account, account_id).status == "WAITING"
        assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "失败时不留买家")) is None
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL")) is None
        assert not (seeded_db.get(Order, order_id).form_extra or {}).get("sell_delivery_responsible_ids")

    def test_stock_sale_rejects_disabled_buyer_without_selling(self, seeded_client, seeded_db, headers):
        from app.customers.profiles.customer_ops.writes import create_customer
        customer = create_customer(seeded_db, display_name="已拉黑买家", actor="pytest")
        customer.status = "DISABLED"
        account = _account(seeded_db, "atomic-disabled-buyer")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        response = seeded_client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": pool.id,
            "operator_user_ids": [1], "customer_input": {"display_name": "已拉黑买家", "role": "BUYER"},
        })
        assert response.status_code in (400, 409, 422), response.text
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL")) is None

    def test_consignment_sale_reuses_existing_consignor_and_records_sale_amount(self, seeded_client, seeded_db, headers):
        from app.business.inventory.account_create import create_account
        from app.customers.profiles.customer_ops.writes import create_customer
        customer = create_customer(seeded_db, display_name="代挂委托人", phone="13800138001", actor="pytest")
        account = create_account(seeded_db, game_account="atomic-consignment-sale", business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
        order = _order(seeded_db, order_type="DG", account_id=account.id)
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        response = seeded_client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "amount": "20", "sale_amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": pool.id,
            "operator_user_ids": [1], "customer_input": {"display_name": "代挂委托人", "phone": "13800138001", "role": "CONSIGNOR"},
        })
        assert response.status_code == 201, response.text
        assert seeded_db.scalar(select(OrderCustomerRole.id).where(OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == customer.id, OrderCustomerRole.role == "CONSIGNOR"))
        assert len(seeded_db.scalars(select(Customer.id).where(Customer.display_name == "代挂委托人")).all()) == 1
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        assert event.amount == Decimal("20") and Decimal(event.form_extra["sale_amount"]) == Decimal("200")

    def test_stock_sale_commits_event_contract_and_down_payment_together(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "atomic-sale-success")
        account.bound_phone = "13700000001"
        seeded_db.flush()
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        order.form_extra = {"intermediary_platform": "买号平台", "bound_phone_owner": "买号绑定人"}
        seeded_db.flush()
        _buy(seeded_db, order.id, "100")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        seeded_db.commit()
        def transactional_db():
            try:
                yield seeded_db
                seeded_db.commit()
            except Exception:
                seeded_db.rollback()
                raise
        seeded_client.app.dependency_overrides[get_db] = transactional_db
        response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
            "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": pool.id, "operator_user_ids": [1],
            "customer_input": {"display_name": "分期售出买家", "role": "BUYER"},
            "delivery_form_extra": {"delivery_responsible_ids": [1], "intermediary_platform": "其他", "intermediary_platform_other": "分期平台", "bound_phone": "13900000002"},
        })
        assert response.status_code == 201, response.text
        contract = seeded_db.scalar(select(Installment).where(Installment.order_id == order.id))
        assert contract is not None and contract.paid_amount == Decimal("50")
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "INSTALLMENT_PAYMENT"))
        assert flow is not None and flow.amount == Decimal("50") and flow.pool_id == pool.id
        customer = seeded_db.scalar(select(Customer).where(Customer.display_name == "分期售出买家"))
        assert customer is not None
        assert seeded_db.scalar(select(OrderCustomerRole.id).where(OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == customer.id, OrderCustomerRole.role == "BUYER"))
        saved_extra = seeded_db.get(Order, order.id).form_extra
        assert saved_extra["sell_delivery_responsible_ids"] == [1]
        assert saved_extra["sell_intermediary_platform_other"] == "分期平台"
        assert saved_extra["bound_phone"] == "13700000001"
        assert saved_extra["sell_bound_phone"] == "13900000002"
        seeded_db.refresh(account)
        assert account.bound_phone == "13900000002"
        detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["orders"][0]["extra_values"]["sell_intermediary_platform_other"] == "分期平台"
        edited = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "orders": [{"order_id": order.id, "expected": {"form_extra": {
                key: detail.json()["orders"][0]["extra_values"].get(key) for key in (
                    "sell_intermediary_platform_other", "bound_phone_owner", "sell_bound_phone", "sell_bound_phone_owner",
                )
            }}, "form_extra": {
                "sell_intermediary_platform_other": "新平台", "bound_phone_owner": "新买号绑定人",
                "sell_bound_phone": "13900000004", "sell_bound_phone_owner": "新卖号绑定人",
            }}],
        })
        assert edited.status_code == 200, edited.text
        detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["orders"][0]["extra_values"]["sell_intermediary_platform_other"] == "新平台"
        assert detail.json()["orders"][0]["extra_values"]["bound_phone_owner"] == "新买号绑定人"
        installment_list = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers)
        assert installment_list.status_code == 200, installment_list.text
        installment_order = installment_list.json()["items"][0]["order"]
        assert installment_order["bound_phone"] == "13900000004"
        assert installment_order["bound_phone_owner"] == "新卖号绑定人"
        cleared = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "orders": [{"order_id": order.id, "expected": {"form_extra": {
                key: detail.json()["orders"][0]["extra_values"].get(key) for key in (
                    "sell_intermediary_platform", "sell_intermediary_platform_other", "sell_bound_phone", "sell_bound_phone_owner",
                )
            }}, "form_extra": {
                "sell_intermediary_platform": "盼之", "sell_intermediary_platform_other": None,
                "sell_bound_phone": None, "sell_bound_phone_owner": None,
            }}],
        })
        assert cleared.status_code == 200, cleared.text
        detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["orders"][0]["extra_values"]["sell_intermediary_platform_other"] is None
        assert detail.json()["orders"][0]["extra_values"]["intermediary_platform"] == "买号平台"
        assert detail.json()["orders"][0]["extra_values"]["bound_phone_owner"] == "新买号绑定人"
        installment_list = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers)
        assert installment_list.status_code == 200, installment_list.text
        installment_order = installment_list.json()["items"][0]["order"]
        assert installment_order["bound_phone"] is None
        assert installment_order["bound_phone_owner"] is None

        settled = seeded_client.post(f"/api/installments/{contract.id}/settle-early", headers=headers, json={"paid_on": TODAY.isoformat()})
        assert settled.status_code == 200, settled.text
        delivered = seeded_client.post(f"/api/installments/{contract.id}/deliver", headers=headers, json={
            "delivered_on": TODAY.isoformat(), "note": "分期结清后换绑",
            "bound_phone": "13900000003", "bound_phone_owner": "实际卖号绑定人",
        })
        assert delivered.status_code == 200, delivered.text
        detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        extra = detail.json()["orders"][0]["extra_values"]
        assert extra["bound_phone"] == "13700000001"
        assert extra["bound_phone_owner"] == "新买号绑定人"
        assert extra["sell_bound_phone"] == "13900000003"
        assert extra["sell_bound_phone_owner"] == "实际卖号绑定人"
        assert extra["sell_delivery_responsible_ids"] == [1]

    def test_stock_sale_rolls_back_when_down_payment_fails(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "atomic-sale-rollback")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        order_id, account_id = order.id, account.id
        seeded_db.commit()
        def transactional_db():
            try:
                yield seeded_db
                seeded_db.commit()
            except Exception:
                seeded_db.rollback()
                raise
        seeded_client.app.dependency_overrides[get_db] = transactional_db
        response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order_id, "principal": "200", "down_payment": "50", "periods": 1,
            "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": 999999999, "operator_user_ids": [1],
            "customer_input": {"display_name": "分期失败买家", "role": "BUYER"},
            "delivery_form_extra": {"delivery_responsible_ids": [1]},
        })
        assert response.status_code in (400, 404, 409, 422), response.text
        seeded_db.expire_all()
        assert seeded_db.get(Account, account_id).status == "WAITING"
        assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order_id)) is None
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL")) is None
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order_id, Cashflow.category == "INSTALLMENT_PAYMENT")) is None
        assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "分期失败买家")) is None
        assert not (seeded_db.get(Order, order_id).form_extra or {}).get("sell_delivery_responsible_ids")

    def test_stock_sale_rolls_back_when_contract_plan_is_invalid(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "atomic-sale-invalid-plan")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        order_id, account_id = order.id, account.id
        seeded_db.commit()
        def transactional_db():
            try:
                yield seeded_db
                seeded_db.commit()
            except Exception:
                seeded_db.rollback()
                raise
        seeded_client.app.dependency_overrides[get_db] = transactional_db
        response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order_id, "principal": "200", "down_payment": "250", "periods": 1,
            "per_period": "0", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "operator_user_ids": [1],
        })
        assert response.status_code in (400, 409, 422), response.text
        seeded_db.expire_all()
        assert seeded_db.get(Account, account_id).status == "WAITING"
        assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order_id)) is None
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL")) is None

    def test_stock_sale_with_zero_down_payment_creates_no_cashflow(self, seeded_client, seeded_db, headers):
        from app.business.inventory.account_create import create_account
        account = create_account(seeded_db, game_account="atomic-sale-zero-down", business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
        order = _order(seeded_db, order_type="TH", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order.id, "principal": "200", "down_payment": "0", "periods": 1,
            "per_period": "200", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "operator_user_ids": [1],
        })
        assert response.status_code == 201, response.text
        assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order.id))
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id, Cashflow.category == "INSTALLMENT_PAYMENT")) is None

    def test_scoped_user_cannot_read_or_pay_other_order_contract(
        self, seeded_client, seeded_db
    ):
        own_order = _order(seeded_db, owner_id=9)
        other_order = _order(seeded_db, owner_id=8)
        own_contract = _contract(seeded_db, own_order.id)
        other_contract = _contract(seeded_db, other_order.id)
        user = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        scoped_headers = {"Authorization": f"Bearer {build_access_token(user)}"}

        listing = seeded_client.get("/api/installments", headers=scoped_headers)
        assert listing.status_code == 200
        assert [row["id"] for row in listing.json()["items"]] == [own_contract.id]

        schedules = seeded_client.get(
            f"/api/installments/{other_contract.id}/schedules",
            headers=scoped_headers,
        )
        assert schedules.status_code == 404

        payment = seeded_client.post(
            f"/api/installments/{other_contract.id}/payments",
            json={"amount": "1.00", "paid_on": TODAY.isoformat()},
            headers={**scoped_headers, "Idempotency-Key": uuid4().hex},
        )
        assert payment.status_code == 404

    def test_list_endpoint(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, first_due_on=PAST, note="分期备注")
        response = seeded_client.get(
            "/api/installments", params={"status": "PENDING"}, headers=headers
        )
        assert response.status_code == 200, response.text
        assert [item["inst_no"] for item in response.json()["items"]] == [contract.inst_no]
        row = response.json()["items"][0]
        assert row["first_due_on"] == PAST.isoformat()
        assert row["note"] == "分期备注"

    def test_detail_can_update_action_operators(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id)

        response = seeded_client.put(
            f"/api/installments/{contract.id}/operation-operators/CREATE",
            json={"operator_user_ids": [1, 2]},
            headers=headers,
        )

        assert response.status_code == 200, response.text
        create_operator_row = next(
            row for row in response.json()["operation_operators"]
            if row["operation_key"] == "CREATE"
        )
        assert create_operator_row["operator_user_ids"] == [1, 2]

    def test_partial_payments_keep_individual_operators_and_match_cashflows(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
        for amount, operators in (("100", [1]), ("50", [2])):
            inst_pay(seeded_db, contract.id, amount=amount, paid_on=TODAY, period_no=1,
                     actor="pytest", operator_user_ids=operators)
        response = seeded_client.get("/api/installments", headers=headers)
        assert response.status_code == 200, response.text
        item = next(row for row in response.json()["items"] if row["id"] == contract.id)
        payments = [row for row in item["operation_operators"] if row["operation_key"].startswith("PAY:")]
        assert len(payments) == 2
        assert [row["period_no"] for row in payments] == [1, 1]
        assert [row["operator_user_ids"] for row in payments] == [[1], [2]]
        assert all(row["flow_no"] for row in payments)

        changed = seeded_client.put(
            f"/api/installments/{contract.id}/operation-operators/{payments[0]['operation_key']}",
            json={"operator_user_ids": [1, 2]}, headers=headers,
        )
        assert changed.status_code == 200, changed.text
        seeded_db.expire_all()
        flows = {row.flow_no: row for row in seeded_db.scalars(
            select(Cashflow).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)
        ).all()}
        assert flows[payments[0]["flow_no"]].operator_user_ids == [1, 2]
        assert flows[payments[1]["flow_no"]].operator_user_ids == [2]

    def test_legacy_payment_operator_shows_period_number_as_historical_summary(self, seeded_client, seeded_db, headers):
        from app.shared.operation_operators import upsert_operation_operators

        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
        schedule = seeded_db.scalar(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id == contract.id, InstallmentSchedule.period_no == 1,
        ))
        upsert_operation_operators(seeded_db, entity_type="installment", entity_id=contract.inst_no,
                                   operation_key=f"PAY:{schedule.id}", actor="pytest", operator_user_ids=[1])
        response = seeded_client.get("/api/installments", headers=headers)
        item = next(row for row in response.json()["items"] if row["id"] == contract.id)
        payment = next(row for row in item["operation_operators"] if row["operation_key"].startswith("PAY:"))
        assert payment["period_no"] == 1
        assert payment["flow_no"] is None
        assert payment["historical_summary"] is True
        update = seeded_client.put(
            f"/api/installments/{contract.id}/operation-operators/{payment['operation_key']}",
            json={"operator_user_ids": [2]}, headers=headers,
        )
        assert update.status_code == 422, update.text

    def test_payment_operator_edit_respects_cashflow_account_scope(self, seeded_client, seeded_db):
        order = _order(seeded_db, owner_id=9)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
        inst_pay(seeded_db, contract.id, amount="50", paid_on=TODAY, period_no=1,
                 actor="pytest", operator_user_ids=[1])
        from app.domain.foundation import BusinessOperationOperator
        operation = seeded_db.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_type == "installment",
            BusinessOperationOperator.entity_id == contract.inst_no,
            BusinessOperationOperator.operation_key.like("PAY:%"),
        ))
        scoped = CurrentUser.build(id=9, username="scoped-operator", roles=["OPERATOR"],
                                   owner_scope="SELF", pool_ids=frozenset())
        response = seeded_client.put(
            f"/api/installments/{contract.id}/operation-operators/{operation.operation_key}",
            json={"operator_user_ids": [2]},
            headers={"Authorization": f"Bearer {build_access_token(scoped)}"},
        )
        assert response.status_code == 404, response.text
        seeded_db.expire_all()
        assert seeded_db.get(BusinessOperationOperator, operation.id).operator_user_ids == [1]
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "INSTALLMENT",
                                                      Cashflow.source_id == contract.inst_no))
        assert flow.operator_user_ids == [1]

    def test_default_payment_operator_matches_cashflow(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
        inst_pay(seeded_db, contract.id, amount="50", paid_on=TODAY, period_no=1, actor="pytest")
        response = seeded_client.get("/api/installments", headers=headers)
        item = next(row for row in response.json()["items"] if row["id"] == contract.id)
        payment = next(row for row in item["operation_operators"] if row["operation_key"].startswith("PAY:"))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == payment["flow_no"]))
        assert payment["operator_user_ids"]
        assert flow.operator_user_ids == payment["operator_user_ids"]

    def test_list_endpoint_returns_order_context_from_database(
        self, seeded_client, seeded_db, headers
    ):
        order = _order(seeded_db, order_type="TH", trade_date=PAST)
        contract = _contract(seeded_db, order.id)

        response = seeded_client.get("/api/installments", headers=headers)

        assert response.status_code == 200, response.text
        row = next(item for item in response.json()["items"] if item["id"] == contract.id)
        assert {
            key: row["order"][key]
            for key in ("id", "order_no", "order_type", "trade_date")
        } == {
            "id": order.id,
            "order_no": order.order_no,
            "order_type": "TH",
            "trade_date": PAST.isoformat(),
        }

    def test_list_endpoint_returns_schedule_and_disposition_details(
        self, seeded_client, seeded_db, headers
    ):
        account = _account(seeded_db, "installment-list-details")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(
            seeded_db,
            order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
            principal="1000",
            down_payment="100",
            periods=1,
            per_period="900",
            first_due_on=PAST,
        )
        inst_overdue.mark_overdue(seeded_db, as_of=TODAY)
        inst_recovery.recover_account(
            seeded_db,
            contract.id,
            occurred_on=TODAY,
            note="逾期回收",
            actor="pytest", recovery_cost=0
        )

        response = seeded_client.get("/api/installments", headers=headers)

        assert response.status_code == 200, response.text
        row = next(item for item in response.json()["items"] if item["id"] == contract.id)
        assert row["schedules"][0]["installment_id"] == contract.id
        assert row["dispositions"][0]["action"] == "RECOVER"

    def test_deliver_endpoint(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="100", periods=1, per_period="500"
        )
        inst_pay(
            seeded_db, contract.id, amount=Decimal("100"), paid_on=TODAY,
            period_no=0, actor="pytest",
        )
        inst_pay(
            seeded_db, contract.id, amount=Decimal("500"), paid_on=TODAY,
            period_no=1, actor="pytest",
        )
        response = seeded_client.post(
            f"/api/installments/{contract.id}/deliver",
            json={
                "delivered_on": TODAY.isoformat(),
                "note": "平台操作换绑凭证",
                "bound_phone": "13800000000",
                "bound_phone_owner": "张三",
            },
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == InstallmentStatus.DELIVERED.value
        seeded_db.refresh(order)
        # 该测试订单没有账号快照；换绑字段仍以交付事件关联保存。
        assert order.account_snapshot is None
        event = seeded_db.scalar(
            select(OrderEvent).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.DELIVER.value,
            )
        )
        assert event is not None
        assert event.form_extra == {
            "bound_phone": "13800000000",
            "bound_phone_owner": "张三",
            "delivery_direction": "SELL",
        }

    def test_settle_early_and_default_endpoints(
        self, seeded_client, seeded_db, headers
    ):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db,
            order.id,
            down_payment="100",
            periods=1,
            per_period="300",
        )
        paid = seeded_client.post(
            f"/api/installments/{contract.id}/payments",
            json={
                "amount": "100",
                "paid_on": TODAY.isoformat(),
                "period_no": 0,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert paid.status_code == 200, paid.text

        early = seeded_client.post(
            f"/api/installments/{contract.id}/settle-early",
            json={"paid_on": TODAY.isoformat(), "note": "一次性结清"},
            headers=headers,
        )
        assert early.status_code == 200, early.text
        assert early.json()["status"] == InstallmentStatus.SETTLED.value

        overdue_order = _order(seeded_db)
        overdue_contract = _contract(
            seeded_db,
            overdue_order.id,
            down_payment="100",
            periods=1,
            per_period="300",
            first_due_on=PAST,
        )
        overdue_paid = seeded_client.post(
            f"/api/installments/{overdue_contract.id}/payments",
            json={
                "amount": "100",
                "paid_on": TODAY.isoformat(),
                "period_no": 0,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert overdue_paid.status_code == 200, overdue_paid.text
        marked = seeded_client.post(
            "/api/installments/mark-overdue",
            params={"as_of": TODAY.isoformat()},
            headers=headers,
        )
        assert marked.status_code == 200, marked.text
        defaulted = seeded_client.post(
            f"/api/installments/{overdue_contract.id}/default",
            json={"reason": "超过约定期限"},
            headers=headers,
        )
        assert defaulted.status_code == 200, defaulted.text
        assert defaulted.json()["status"] == InstallmentStatus.DEFAULTED.value

    def test_mark_overdue_endpoint(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        _contract(
            seeded_db, order.id, down_payment="0", periods=2, per_period="300",
            first_due_on=PAST,
        )
        response = seeded_client.post(
            "/api/installments/mark-overdue",
            params={"as_of": TODAY.isoformat()},
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["marked"] == 2

    def test_waive_and_extend_schedule_endpoints(
        self, seeded_client, seeded_db, headers
    ):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, periods=1, per_period="300", first_due_on=TODAY
        )
        extended = seeded_client.post(
            f"/api/installments/{contract.id}/schedules/1/extend",
            json={"new_due_on": "2026-12-31", "reason": "客户申请展期"},
            headers=headers,
        )
        assert extended.status_code == 200, extended.text
        assert extended.json()["due_on"] == "2026-12-31"

        waived = seeded_client.post(
            f"/api/installments/{contract.id}/schedules/1/waive",
            json={
                "amount": "300",
                "waived_on": TODAY.isoformat(),
                "reason": "审批减免",
            },
            headers=headers,
        )
        assert waived.status_code == 200, waived.text
        assert waived.json()["status"] == ScheduleStatus.WAIVED.value
        assert waived.json()["waived_amount"] == "300.00"

    def test_recover_endpoint_records_disposition(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "recover-endpoint-account")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(
            seeded_db, order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
            principal="1000", down_payment="100", periods=1,
            per_period="900", first_due_on=PAST,
        )
        seeded_client.post(
            "/api/installments/mark-overdue",
            params={"as_of": TODAY.isoformat()},
            headers=headers,
        )

        response = seeded_client.post(
            f"/api/installments/{contract.id}/recover",
            json={"occurred_on": TODAY.isoformat(), "note": "客户逾期回收", "recovery_cost": "0"},
            headers=headers,
        )

        assert response.status_code == 200, response.text
        assert response.json()["action"] == "RECOVER"

    def test_scoped_user_mark_overdue_only_updates_visible_orders(
        self, seeded_client, seeded_db
    ):
        own_order = _order(seeded_db, owner_id=9)
        foreign_order = _order(seeded_db, owner_id=8)
        own_contract = _contract(
            seeded_db, own_order.id, down_payment="0", periods=1, per_period="300",
            first_due_on=PAST,
        )
        foreign_contract = _contract(
            seeded_db, foreign_order.id, down_payment="0", periods=1, per_period="300",
            first_due_on=PAST,
        )
        user = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        scoped_headers = {"Authorization": f"Bearer {build_access_token(user)}"}

        response = seeded_client.post(
            "/api/installments/mark-overdue",
            params={"as_of": TODAY.isoformat()},
            headers=scoped_headers,
        )

        assert response.status_code == 200, response.text
        assert response.json()["marked"] == 1

        own_schedule = seeded_db.scalar(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == own_contract.id,
                InstallmentSchedule.period_no == 1,
            )
        )
        foreign_schedule = seeded_db.scalar(
            select(InstallmentSchedule).where(
                InstallmentSchedule.installment_id == foreign_contract.id,
                InstallmentSchedule.period_no == 1,
            )
        )
        assert own_schedule.status == ScheduleStatus.OVERDUE.value
        assert foreign_schedule.status == ScheduleStatus.PENDING.value

    def test_overdue_account_can_be_recovered_without_rewriting_contract(self, seeded_db):
        account = _account(seeded_db, "overdue-recovery-account")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(
            seeded_db, order.id,
            contract_type=InstallmentContractType.STOCK_SALE.value,
            principal="1000", down_payment="100", periods=1,
            per_period="900", first_due_on=PAST,
        )
        inst_overdue.mark_overdue(seeded_db, as_of=TODAY)
        recovered = inst_recovery.recover_account(
            seeded_db, contract.id, occurred_on=TODAY,
            actor="recovery-operator", note="客户逾期回收", recovery_cost=0
        )

        assert recovered.action == "RECOVER"
        assert recovered.installment_id == contract.id
        seeded_db.refresh(account)
        seeded_db.refresh(contract)
        assert account.status == "SOLD"
        assert contract.status == InstallmentStatus.CLOSED.value

    def test_recovery_with_manual_cost_creates_separate_non_cash_inventory(self, seeded_client, seeded_db, headers):
        from app.shared.order_amounts import order_cashflow_profit_by_order

        account = _account(seeded_db, "overdue-recovery-manual-cost")
        account.note = "原库存备注"
        order = _order(seeded_db, order_type="HS", account_id=account.id, owner_id=1)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(seeded_db, order.id, contract_type=InstallmentContractType.STOCK_SALE.value,
                             principal="1000", down_payment="100", periods=1, per_period="900", first_due_on=PAST)
        from app.domain.trade_models.cashflow import OrderProfitAllocation
        allocation = OrderProfitAllocation(order_id=order.id, user_id=1, role="OWNER", allocation_rate=Decimal("25"), allocation_amount=Decimal("123"))
        seeded_db.add(allocation)
        inst_overdue.mark_overdue(seeded_db, as_of=TODAY)
        seeded_db.flush()
        response = seeded_client.post(f"/api/installments/{contract.id}/recover", headers=headers, json={
            "occurred_on": TODAY.isoformat(), "note": "逾期回收", "recovery_cost": "200.00", "operator_user_ids": [1],
        })
        assert response.status_code == 200, response.text
        seeded_db.expire_all()
        recovered = seeded_db.get(Installment, contract.id)
        assert recovered.bad_debt_amount == Decimal("1000.00")
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("-600.00")
        original_detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert original_detail.status_code == 200, original_detail.text
        assert Decimal(original_detail.json()["finance_summary"]["net_amount"]) == Decimal("-600.00")
        assert Decimal(original_detail.json()["finance_summary"]["recovery_income"]) == Decimal("200.00")
        from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export
        from app.core.security import DEV_USERS
        batch = load_order_execution_details_for_export(seeded_db, [order.id], DEV_USERS["admin"])[0]
        assert batch.finance_summary.recovery_income == Decimal("200.00")
        assert batch.finance_summary.net_amount == Decimal("-600.00")
        seeded_db.refresh(allocation)
        assert allocation.allocation_rate == Decimal("25.00")
        assert allocation.allocation_amount == Decimal("123.00")
        ledger = seeded_client.get("/api/stocks/inventory/ledger", headers=headers)
        assert ledger.status_code == 200, ledger.text
        rows = [row for row in ledger.json()["items"] if row["account"]["game_account"] == account.game_account]
        assert len(rows) == 1
        new_order_id = rows[0]["order"]["id"]
        assert new_order_id != order.id
        recovered_order = seeded_db.get(Order, new_order_id)
        recovered_account = seeded_db.get(Account, recovered_order.account_id)
        assert contract.inst_no in recovered_order.note
        assert contract.inst_no in recovered_account.note
        assert "原库存备注" in recovered_account.note
        assert seeded_db.get(Account, account.id).note == "原库存备注"
        assert Decimal(rows[0]["account"]["cost_amount"]) == Decimal("200.00")
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == new_order_id)) is None
        from app.business.shared.cancellation_model import get_cancellation_offset
        from app.core.errors import Validation
        recovery_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == new_order_id, OrderEvent.source_type == "INSTALLMENT_RECOVERY"))
        with pytest.raises(Validation, match="不能按付款冲销"):
            get_cancellation_offset(seeded_db, recovery_event.id, order_id=new_order_id)
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[new_order_id])[new_order_id] == Decimal("-200.00")
        detail = seeded_client.get(f"/api/orders/{new_order_id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        assert Decimal(detail.json()["finance_summary"]["total_expense"]) == Decimal("200.00")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        sale = seeded_client.post(f"/api/orders/{new_order_id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "amount": "500", "occurred_on": TODAY.isoformat(), "pool_id": pool.id,
            "operator_user_ids": [1], "customer_input": {"display_name": "回收重售买家", "role": "BUYER"},
        })
        assert sale.status_code == 201, sale.text
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[new_order_id])[new_order_id] == Decimal("300.00")
        profits = order_cashflow_profit_by_order(seeded_db, order_ids=[order.id, new_order_id])
        assert profits[order.id] + profits[new_order_id] == Decimal("-300.00")  # 500 实收 − 800 原成本
        from app.operations.reports.profit import order_profit_detail
        report = order_profit_detail(seeded_db)
        report_rows = {row["order_id"]: row for row in report["items"]}
        assert report_rows[new_order_id]["net_profit"] == Decimal("300.00")
        seeded_db.refresh(recovered)
        assert recovered.bad_debt_amount == Decimal("1000.00")
        dispositions = seeded_client.get(f"/api/installments/{contract.id}/dispositions", headers=headers).json()
        assert any(row["action"] == "RESELL" and row["related_order_id"] == new_order_id for row in dispositions)



    def test_recovered_inventory_can_be_resold_on_new_installment(self, seeded_client, seeded_db, headers):
        from app.shared.order_amounts import order_cashflow_profit_by_order
        account = _account(seeded_db, "overdue-installment-resale")
        order = _order(seeded_db, order_type="HS", account_id=account.id, owner_id=1)
        _buy(seeded_db, order.id, amount="800")
        contract = _contract(seeded_db, order.id, contract_type=InstallmentContractType.STOCK_SALE.value,
                             principal="1000", down_payment="100", periods=1, per_period="900", first_due_on=PAST)
        inst_overdue.mark_overdue(seeded_db, as_of=TODAY)
        seeded_db.flush()
        response = seeded_client.post(f"/api/installments/{contract.id}/recover", headers=headers, json={
            "occurred_on": TODAY.isoformat(), "note": "逾期回收", "recovery_cost": "200.00", "operator_user_ids": [1],
        })
        assert response.status_code == 200, response.text
        new_order_id = response.json()["related_order_id"]
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        sale = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": new_order_id, "principal": "500", "down_payment": "100", "periods": 1,
            "per_period": "400", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": pool.id, "operator_user_ids": [1],
        })
        assert sale.status_code == 201, sale.text
        assert order_cashflow_profit_by_order(seeded_db, order_ids=[new_order_id])[new_order_id] == Decimal("-100.00")
        dispositions = seeded_client.get(f"/api/installments/{contract.id}/dispositions", headers=headers).json()
        assert sum(row["action"] == "RESELL" and row["related_order_id"] == new_order_id for row in dispositions) == 1


def test_stock_installment_retry_returns_same_contract(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "installment-retry")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
    seeded_db.commit()
    payload = {"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
               "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
               "pool_id": pool.id, "operator_user_ids": [1]}
    request_headers = {**headers, "Idempotency-Key": "installment-sale-retry"}
    missing = seeded_client.post("/api/installments/stock-sale", headers=headers, json=payload)
    assert missing.status_code == 422
    first = seeded_client.post("/api/installments/stock-sale", headers=request_headers, json=payload)
    second = seeded_client.post("/api/installments/stock-sale", headers=request_headers, json=payload)
    assert first.status_code == second.status_code == 201, (first.text, second.text)
    assert first.json()["id"] == second.json()["id"]
    assert len(seeded_db.scalars(select(Installment).where(Installment.order_id == order.id)).all()) == 1


@pytest.mark.parametrize("explicit_pool", [False, True])
def test_stock_installment_retry_rechecks_pool_access(seeded_client, seeded_db, headers, explicit_pool):
    from app.business.installments.creation.create_schema import StockSaleIn
    from app.business.installments.routers.contracts_router import create_stock_sale
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS

    account = _account(seeded_db, f"installment-replay-access-{explicit_pool}")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    admin = DEV_USERS["admin"]
    _buy(seeded_db, order.id, "100")
    order.owner_id = admin.id
    pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
    seeded_db.commit()
    payload = {"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
               "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(), "operator_user_ids": [1]}
    if explicit_pool:
        payload["pool_id"] = pool.id
    key = "installment-replay-access"
    response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": key}, json=payload)
    assert response.status_code == 201, response.text
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    with pytest.raises(NotFound, match="资金"):
        create_stock_sale(StockSaleIn(**payload), seeded_db, revoked, idempotency_key=key)
