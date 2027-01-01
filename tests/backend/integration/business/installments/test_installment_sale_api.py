"""API-01 库存全款与分期售出的事务、客户及表单规则。"""

from __future__ import annotations

from integration.shared.installment_service_data import _account, _order, _buy

from uuid import uuid4

from datetime import date, timedelta
from decimal import Decimal
import pytest
from integration.shared.execution_snapshot import event_original
from sqlalchemy import select
from app.core.security import CurrentUser
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.domain.foundation import Pool
from app.domain.parties import Customer, OrderCustomerRole
from app.core.database import get_db
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


def _use_sale_transaction(client, db):
    def transactional_db():
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise

    client.app.dependency_overrides[get_db] = transactional_db


class TestInstallmentsApi:

    @pytest.mark.parametrize("order_type, contract_type", [("HS", "STOCK_SALE"), ("TH", "PICKUP_SALE")])
    def test_direct_contract_cannot_skip_sale_event(self, seeded_client, seeded_db, headers, order_type, contract_type):
        account = None
        if order_type == "HS":
            account = _account(seeded_db, "direct-contract-no-sale")
            order = _order(seeded_db, order_type=order_type, account_id=account.id)
            _buy(seeded_db, order.id, "100")
        else:
            order = _order(seeded_db, order_type=order_type)
        seeded_db.commit()
        response = seeded_client.post("/api/installments", headers=headers, json={
            "order_id": order.id, "contract_type": contract_type, "principal": "200",
            "down_payment": "0", "periods": 1, "per_period": "200", "first_due_on": TODAY.isoformat(),
        })
        assert response.status_code == 422, response.text
        assert "分期售出" in response.json()["message"]
        seeded_db.expire_all()
        assert seeded_db.get(Order, order.id).status == "ACTIVE"
        if account is not None:
            assert seeded_db.get(Account, account.id).status == "WAITING"
        assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order.id)) is None

    def test_sale_without_down_payment_has_no_payment_attachment(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "zero-down-proof")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        seeded_db.add(OrderFormField(order_type_code="SALEREC", field_key="proof_images", label="支付凭证",
                                     field_type="TEXT", required=True, section="FINANCE", is_custom=False))
        seeded_db.commit()
        payload = {"order_id": order.id, "principal": "200", "down_payment": "0", "periods": 1,
                   "per_period": "200", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
                   "operator_user_ids": [1]}
        def submit(**extra):
            return seeded_client.post("/api/installments/stock-sale",
                headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, **extra})

        rejected = submit(proof_images=["invalid"])
        assert rejected.status_code == 422 and "无收款流水" in rejected.text
        response = submit()
        assert response.status_code == 201, response.text
        assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id, Cashflow.direction == "IN"))

    @pytest.mark.parametrize("responsible,selected,expected", [([2], None, [2]), ([2], [3], [3]), (None, None, [])])
    def test_stock_sale_down_payment_uses_sale_operator(self, seeded_client, seeded_db, headers,
                                                       responsible, selected, expected):
        """首付与售出操作人一致，无人时不能记给登记人。"""
        account = _account(seeded_db, "sale-down-payment-operator")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        if responsible:
            order.form_extra = {"sell_responsible_ids": responsible}
        seeded_db.commit()
        response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 2,
            "per_period": "75", "first_due_on": (TODAY + timedelta(days=30)).isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": 1, "operator_user_ids": selected,
        })
        assert response.status_code == 201, response.text
        sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "INSTALLMENT_PAYMENT"))
        assert (sale.operator_user_ids or []) == (flow.operator_user_ids or []) == expected
        from app.business.profit_allocation.candidates import allocation_candidates
        assert allocation_candidates(seeded_db, order)["SELL"] == expected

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
            "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 2,
            "per_period": "75", "first_due_on": (TODAY + timedelta(days=30)).isoformat(), "paid_on": TODAY.isoformat(),
            "pool_id": pool.id, "operator_user_ids": [1],
        })
        assert response.status_code == 201, response.text
        assert Decimal(response.json()["paid_amount"]) == Decimal("50")
        first, second, third = response.json()["schedules"]
        assert first["due_on"] == TODAY.isoformat() and first["received_amount"] == "50.00"
        assert second["due_on"] == (TODAY + timedelta(days=30)).isoformat()
        assert second["due_amount"] == third["due_amount"] == "75.00"
        exported = seeded_client.get("/api/installments/export.csv", headers=headers, params={"order_id": order.id})
        assert exported.status_code == 200
        assert "期次：0" not in exported.text
        assert all(f"期次：{n}" in exported.text for n in (1, 2, 3))

    @pytest.mark.parametrize(("order_type", "scope", "installment"), [
        ("HS", "SALEREC", False), ("TH", "SALETH", False), ("DG", "SALEDG", False),
        ("HS", "SALEREC", True), ("TH", "SALETH", True),
    ])
    def test_stock_sale_uses_its_own_custom_fields(self, seeded_client, seeded_db, headers, order_type, scope, installment, tmp_path, monkeypatch):
        import base64
        from io import BytesIO
        from PIL import Image

        monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
        image = BytesIO()
        Image.new("RGB", (2, 2)).save(image, "PNG")
        proof = base64.b64encode(image.getvalue()).decode()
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

        create_order_form_field(seeded_db, order_type_code=scope, field_key="sale_customer_link",
                                label="关联售出客户", required=True, actor="pytest")
        forged = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            **payload, "form_extra": {"sale_receipt": "凭据A", "sale_customer_link": 42},
        })
        assert forged.status_code == 422 and "关联售出客户" in forged.text
        assert not seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        payload["customer_input"] = {"display_name": "售出客户", "role": "CONSIGNOR" if order_type == "DG" else "BUYER"}
        seeded_db.add(OrderFormField(order_type_code=scope, field_key="proof_images", label="支付凭证",
                                     field_type="TEXT", required=True, section="FINANCE", is_custom=False))
        seeded_db.commit()
        missing_proof = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            **payload, "form_extra": {"sale_receipt": "凭据A", "proof_images": "fake"},
        })
        assert missing_proof.status_code == 422 and "支付凭证" in missing_proof.text
        seeded_db.add(OrderFormField(order_type_code=scope, field_key="business_proof_images", label="业务凭证",
                                     field_type="TEXT", required=False, section="EXTRA", is_custom=False))
        seeded_db.commit()
        payload["proof_images"] = [proof]
        payload["business_proof_images"] = [proof]
        created = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"sale_receipt": "凭据A"}})
        assert created.status_code == 201, created.text
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
        assert event.form_extra["sale_receipt"] == "凭据A"
        assert "proof_images" not in event.form_extra
        flow = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.direction == "IN")).one()
        assert flow.amount == Decimal("50" if installment else "200")
        files = seeded_client.get("/api/attachments", headers=headers, params={
            "entity_type": "cashflow", "entity_id": flow.flow_no,
        }).json()["items"]
        assert len(files) == 1
        business_files = seeded_client.get("/api/attachments", headers=headers, params={
            "entity_type": "order", "entity_id": order.order_no,
        }).json()["items"]
        assert len(business_files) == 1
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
                                required_when=({"field": "periods", "op": "eq", "values": ["3"]}
                                               if dependency == "periods" else {"field": dependency, "op": "filled"}),
                                actor="pytest")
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

        _use_sale_transaction(seeded_client, seeded_db)
        other_receipt = {"receipt_other": "凭据B"} if check_other_platform else {}
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": other_receipt})
        assert missing.status_code == 422 and "售出凭据" in missing.text
        spoofed = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {**other_receipt, dependency: ""}})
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

    def test_sale_customer_creation_keeps_customer_permission_check(self, seeded_db):
        from app.business.orders.actions.sale_details import apply_sale_details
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
    def test_sale_selected_buyer_source_triggers_conditional_fields(self, seeded_client, seeded_db, headers, installment):
        from app.customers.profiles.customer_ops.writes import create_customer

        def request_transaction():
            with seeded_db.begin_nested():
                yield seeded_db
        seeded_client.app.dependency_overrides[get_db] = request_transaction
        seeded_db.add(OrderFormField(order_type_code="SALEREC", field_key="source_detail", label="来源说明", field_type="TEXT",
                                     required_when={"field": "customer_source", "op": "eq", "values": ["来源甲"]},
                                     is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"))
        buyer = create_customer(seeded_db, display_name="已有买家", source="来源甲", actor="pytest")
        order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "sale-source").id)
        _buy(seeded_db, order.id, "100")
        customer = {"display_name": "已有买家", "role": "BUYER", "resolution": {"action": "USE", "record_id": buyer.id}}
        payload = {"amount": "150", "occurred_on": TODAY.isoformat(), "pool_id": 1, "operator_user_ids": [1], "customer_input": customer}
        url = f"/api/orders/{order.id}/stock-sale"
        if installment:
            url = "/api/installments/stock-sale"
            payload = {"order_id": order.id, "principal": "150", "down_payment": "50", "periods": 1,
                       "per_period": "100", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
                       "pool_id": 1, "operator_user_ids": [1], "customer_input": customer}
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        payload["form_extra"] = {"source_detail": "介绍"}
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert saved.status_code == 201, saved.text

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
        order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [1],
                            "intermediary_platform": "买号平台", "bound_phone_owner": "买号绑定人"}
        seeded_db.flush()
        _buy(seeded_db, order.id, "100")
        pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
        seeded_db.commit()
        _use_sale_transaction(seeded_client, seeded_db)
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

        settled = seeded_client.post(f"/api/installments/{contract.id}/settle-early", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"pool_id": 1, "paid_on": TODAY.isoformat()})
        assert settled.status_code == 200, settled.text
        delivered = seeded_client.post(f"/api/installments/{contract.id}/deliver", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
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

    @pytest.mark.parametrize("failure", ["full-payment-pool", "down-payment-pool", "invalid-plan"])
    def test_stock_sale_failure_leaves_no_partial_writes(self, seeded_client, seeded_db, headers, failure):
        account = _account(seeded_db, "atomic-sale-rollback")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        order_id, account_id = order.id, account.id
        seeded_db.commit()
        payload = {
            "pool_id": 999999999, "operator_user_ids": [1],
            "customer_input": {"display_name": "售出失败买家", "role": "BUYER"},
            "delivery_form_extra": {"delivery_responsible_ids": [1]},
        }
        if failure == "full-payment-pool":
            url = f"/api/orders/{order_id}/stock-sale"
            payload.update(amount="200", occurred_on=TODAY.isoformat())
        else:
            url = "/api/installments/stock-sale"
            payload.update(
                order_id=order_id, principal="200", down_payment="50", periods=1,
                per_period="150", first_due_on=TODAY.isoformat(), paid_on=TODAY.isoformat(),
            )
            if failure == "invalid-plan":
                payload.update(pool_id=1, down_payment="250", per_period="0")

        _use_sale_transaction(seeded_client, seeded_db)
        response = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        if failure == "invalid-plan":
            assert response.status_code == 422, response.text
            assert "首付不能大于本金" in response.json()["message"]
        else:
            assert response.status_code in (400, 404, 409, 422), response.text
        seeded_db.expire_all()
        assert seeded_db.get(Order, order_id).status == "ACTIVE"
        assert seeded_db.get(Account, account_id).status == "WAITING"
        assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order_id)) is None
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL")) is None
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order_id, Cashflow.category.in_(["SELL", "INSTALLMENT_PAYMENT"]))) is None
        assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "售出失败买家")) is None
        assert not (seeded_db.get(Order, order_id).form_extra or {}).get("sell_delivery_responsible_ids")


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

    @pytest.mark.parametrize("case", ["zero", "adjusted_zero", "future", "first_due", "custom_due", "date_overflow",
                                      "period_limit", "period_bool", "schedule_bool", "adjust_string"])
    def test_invalid_installment_sale_keeps_stock_and_order(self, seeded_client, seeded_db, headers, case):
        account = _account(seeded_db, "invalid-installment-" + case)
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        _buy(seeded_db, order.id, "100")
        seeded_db.commit()
        _use_sale_transaction(seeded_client, seeded_db)
        today = date.today()
        yesterday = (today - timedelta(days=1)).isoformat()
        tomorrow = (today + timedelta(days=1)).isoformat()
        data = dict(order_id=order.id, principal="100", down_payment="0", periods=2, per_period="50",
                    first_due_on=tomorrow, paid_on=today.isoformat())
        changes, error = {
            "zero": (dict(principal="0", per_period="0"), "总应收"),
            "adjusted_zero": (dict(principal="0", periods=1, adjust_final_period=True), "总应收"),
            "future": (dict(paid_on=tomorrow), "今天"),
            "first_due": (dict(first_due_on=yesterday), "早于售出"),
            "date_overflow": (dict(first_due_on=date.max.isoformat()), "超出日期范围"),
            "period_limit": (dict(principal="121", down_payment="1", periods=120, per_period="1", pool_id=1), "120"),
            "period_bool": (dict(periods=True, per_period="100"), "periods"),
            "schedule_bool": (dict(schedule=[{"period_no": True, "due_on": tomorrow}]), "period_no"),
            "adjust_string": (dict(adjust_final_period="yes"), "adjust_final_period"),
            "custom_due": (dict(schedule=[{"period_no": 2, "due_on": yesterday}]), "早于售出"),
        }[case]
        result = seeded_client.post("/api/installments/stock-sale", json={**data, **changes},
                                    headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code == 422 and error in result.text, result.text
        seeded_db.expire_all()
        assert order.status == "ACTIVE" and account.status == "WAITING"
        assert seeded_db.scalar(select(Installment.id).where(Installment.order_id == order.id)) is None
        assert seeded_db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL")) is None


def _resale_contract(client, headers, order_id, day, buyer=None, phone=None):
    payload = {
        "order_id": order_id, "principal": "200", "down_payment": "50", "periods": 1,
        "per_period": "150", "first_due_on": (TODAY + timedelta(days=10)).isoformat(),
        "paid_on": day.isoformat(), "pool_id": 1,
    }
    if buyer:
        payload.update(customer_input={"display_name": buyer, "role": "BUYER"},
                       delivery_form_extra={"bound_phone": phone, "bound_phone_owner": buyer})
    return client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                       json=payload)


def _terminate(client, headers, contract_id, day):
    result = client.post(f"/api/installments/{contract_id}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex},
                         json={"cancelled_on": day.isoformat(), "refund_amount": "50", "refund_pool_id": 1, "reason": "终止"})
    assert result.status_code == 200, result.text


@pytest.mark.parametrize("edit", [False, True])
def test_full_resale_respects_installment_termination_day(seeded_db, seeded_client, headers, edit):
    """分期终止后可以当日全款再售，登记或改单都不能将售出倒签至终止前。"""
    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "full-after-cancellation").id)
    _buy(db, order.id, "100")
    db.commit()
    _use_sale_transaction(client, db)
    first = _resale_contract(client, headers, order.id, TODAY)
    assert first.status_code == 201, first.text
    boundary, early = date(2026, 11, 2), date(2026, 10, 30)
    _terminate(client, headers, first.json()["id"], boundary)

    def sell(day):
        return client.post(f"/api/orders/{order.id}/stock-sale",
                           headers={**headers, "Idempotency-Key": uuid4().hex},
                           json={"amount": "200", "occurred_on": day.isoformat(), "pool_id": 1})

    sale_days = select(OrderEvent.occurred_on).where(
        OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL",
    ).order_by(OrderEvent.id)
    flows = select(Cashflow.flow_no, Cashflow.occurred_on).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    if edit:
        valid = sell(boundary)
        assert valid.status_code == 201, valid.text
        sale = db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id,
                                                   OrderEvent.event_type == "SELL").order_by(OrderEvent.id.desc()))
    before = db.scalars(sale_days).all(), db.execute(flows).all(), order.status
    if edit:
        rejected = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
            "id": sale.id, "expected_amount": str(sale.amount), "amount": str(sale.amount),
            "expected": event_original(db, sale.id, "occurred_at"), "occurred_at": f"{early}T15:00:00",
        }]})
    else:
        rejected = sell(early)
    assert rejected.status_code == 422 and "终止" in rejected.text, rejected.text
    assert (db.scalars(sale_days).all(), db.execute(flows).all(), order.status) == before
    if not edit:
        valid = sell(boundary)
        assert valid.status_code == 201, valid.text
    assert db.scalars(sale_days).all() == [TODAY, boundary]


@pytest.mark.parametrize("reason", ["入库", "账号入库", "终止", "回库"])
def test_installment_sale_respects_entry_and_previous_cancellation(seeded_db, seeded_client, headers, reason):
    """分期售出和改单不能倒签到入库或上次分期终止前，拒绝时库存和首付不变。"""
    db, client = seeded_db, seeded_client
    account = _account(db, "resale-before-entry")
    order = _order(db, order_type="HS", account_id=account.id)
    _buy(db, order.id, "100")
    if reason == "账号入库":
        account.inventory_entry_at += timedelta(days=2)
    db.commit()
    _use_sale_transaction(client, db)
    boundary = TODAY
    if reason == "账号入库":
        boundary = TODAY + timedelta(days=2)
        reason = "入库"
    if reason == "终止":
        first = _resale_contract(client, headers, order.id, TODAY)
        assert first.status_code == 201, first.text
        boundary = TODAY + timedelta(days=3)
        _terminate(client, headers, first.json()["id"], boundary)
    if reason == "回库":
        from app.business.orders.event_processing.events import post_event

        first = client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                            json={"amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": 1,
                                  "customer_input": {"display_name": "全款买家", "role": "BUYER"}})
        assert first.status_code == 201, first.text
        previous_id = db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id,
                                                             OrderEvent.event_type == "SELL"))
        boundary = TODAY + timedelta(days=3)
        post_event(db, order.id, event_type="CANCEL", amount=Decimal("200"), occurred_on=boundary, actor="pytest",
                   offset_event_id=previous_id, pool_id=1, reason="取消售出")
        db.commit()
    before = db.scalars(select(Cashflow.flow_no).where(Cashflow.order_id == order.id)).all()
    early = boundary - timedelta(days=1)
    rejected = _resale_contract(client, headers, order.id, early)
    assert rejected.status_code == 422 and reason in rejected.text, rejected.text
    assert order.status == "ACTIVE" and account.status == "WAITING"
    assert db.scalars(select(Cashflow.flow_no).where(Cashflow.order_id == order.id)).all() == before
    if reason == "终止":
        from app.domain.foundation import BusinessOperationOperator

        # 旧单已平移但缺少终止动作时，退款业务日比原始审计更能反映当前回库时间。
        old_number = db.get(Installment, first.json()["id"]).inst_no
        db.delete(db.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == old_number,
            BusinessOperationOperator.operation_key == "CANCEL",
        )))
        early, boundary = boundary, boundary + timedelta(days=1)
        db.scalar(select(Cashflow).where(Cashflow.source_id == old_number, Cashflow.category == "REFUND")).occurred_on = boundary
        db.commit()
        rejected = _resale_contract(client, headers, order.id, early)
        assert rejected.status_code == 422 and reason in rejected.text, rejected.text
    allowed = _resale_contract(client, headers, order.id, boundary)
    assert allowed.status_code == 201, allowed.text
    if reason == "回库":
        assert client.get("/api/installments", params={"keyword": "全款买家"}, headers=headers).json()["total"] == 0
    sale = db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id,
                     OrderEvent.event_type == "SELL").order_by(OrderEvent.id.desc()))
    correction = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": sale.id, "expected_amount": str(sale.amount), "amount": str(sale.amount),
        "expected": event_original(db, sale.id, "occurred_at"), "occurred_at": f"{early}T15:00:00",
    }]})
    assert correction.status_code == 422 and reason in correction.text, correction.text
    assert sale.occurred_on == boundary


@pytest.mark.parametrize("has_new_buyer", [True, False])
def test_installment_resale_keeps_contract_customer_and_delivery(seeded_db, seeded_client, headers, has_new_buyer):
    """同单终止后再次分期，旧合约客户及换绑资料不可串到新合约，搜索、合计、导出及客户详情一致。"""
    import csv
    import io
    from app.customers.profiles.customer_detail import get_customer_detail

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "resale-party").id)
    _buy(db, order.id, "100")
    db.commit()
    _use_sale_transaction(client, db)
    first = _resale_contract(client, headers, order.id, TODAY, "分期客户甲", "13900000001")
    assert first.status_code == 201, first.text
    old_id = first.json()["id"]
    _terminate(client, headers, old_id, TODAY)
    buyer, phone = ("分期客户乙", "13900000002") if has_new_buyer else (None, None)
    second = _resale_contract(client, headers, order.id, TODAY, buyer, phone)
    assert second.status_code == 201, second.text
    new_id = second.json()["id"]
    url = "/api/installments"
    page = client.get(url, params={"order_id": order.id}, headers=headers).json()
    assert page["total"] == 2
    # 新旧合约分处两页时，既要保留总数，也不能把上一笔售出的还款人带到本次。
    for offset, expected in enumerate((new_id, old_id)):
        part = client.get(url, params={"order_id": order.id, "limit": 1, "offset": offset}, headers=headers).json()
        assert part["total"] == 2
        assert [item["id"] for item in part["items"]] == [expected]
        assert part["items"][0]["order"] == page["items"][offset]["order"]
    empty = client.get(url, params={"order_id": order.id, "limit": 1, "offset": 2}, headers=headers).json()
    assert empty["total"] == 2 and empty["items"] == []
    for item_id, name, number in ((old_id, "分期客户甲", "13900000001"), (new_id, buyer, phone)):
        row = next(i for i in page["items"] if i["id"] == item_id)
        context = row["order"]
        assert context["party_name"] == name
        assert context["bound_phone"] == number and context["bound_phone_owner"] == name
        if not name:
            assert context["party_customers"] == []
            continue
        customer_id = db.scalar(select(Customer.id).where(Customer.display_name == name))
        assert context["party_customers"] == [{"id": customer_id, "name": name}]
        params = {"keyword": name}
        by_customer = client.get(url, params=params, headers=headers).json()
        assert [i["id"] for i in by_customer["items"]] == [item_id]
        totals = client.get(url + "/totals", params=params, headers=headers).json()
        assert totals["total_count"] == 1
        assert Decimal(totals["total_remaining"]) == (0 if item_id == old_id else 150)
        content = client.get(url + "/export.csv", params=params, headers=headers).content.decode("utf-8-sig")
        exported, = csv.DictReader(io.StringIO(content))
        assert exported["还款客户"] == name and exported["合约号"] == row["inst_no"]
        detail = get_customer_detail(db, customer_id)
        assert [i["id"] for i in detail["installments"]] == [item_id]

    if has_new_buyer:
        from app.customers.profiles.customer_merge import merge_customers
        from app.customers.profiles.customer_ops.writes import create_customer

        old_buyer = db.scalar(select(Customer.id).where(Customer.display_name == "分期客户甲"))
        for name in ("合并客户甲", "合并后的主档"):
            target = create_customer(db, display_name=name, actor="pytest")
            merge_customers(db, source_customer_id=old_buyer, target_customer_id=target.id, reason="重复客户", actor="pytest")
            old_buyer = target.id
            db.commit()
            assert [item["id"] for item in get_customer_detail(db, target.id)["installments"]] == [old_id]
    else:
        from app.domain.foundation import AuditLog

        # 旧约创建和终止审计缺少快照时，不把整单买家或当前换绑资料当作历史实据。
        old_number = db.get(Installment, old_id).inst_no
        for log in db.scalars(select(AuditLog).where(AuditLog.entity_type == "installment",
                             AuditLog.entity_id == old_number, AuditLog.action.in_(("INSTALLMENT_CREATE", "INSTALLMENT_CANCEL")))):
            log.after_json = {k: v for k, v in log.after_json.items()
                              if k not in {"customer_ids", "bound_phone", "bound_phone_owner"}}
        db.commit()
        legacy = client.get(url, params={"order_id": order.id}, headers=headers).json()
        old_context = next(i["order"] for i in legacy["items"] if i["id"] == old_id)
        assert not old_context["party_customers"] and old_context["bound_phone"] is None
        assert client.get(url, params={"keyword": "分期客户甲"}, headers=headers).json()["total"] == 0


def test_resale_requires_current_buyer_when_configured(seeded_db, seeded_client, headers):
    """每次分期售出单独校验必填买家，旧约买家不能替代本次选择或使首付提前入账。"""
    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "required-resale-buyer").id)
    _buy(db, order.id, "100")
    create_order_form_field(db, order_type_code="SALEREC", field_key="sale_customer_link",
                            label="关联售出客户", required=True, actor="pytest")
    db.commit()
    _use_sale_transaction(client, db)
    for index in range(2):
        payments = select(Cashflow.id).where(Cashflow.order_id == order.id,
                                              Cashflow.category == "INSTALLMENT_PAYMENT")
        missing = _resale_contract(client, headers, order.id, TODAY)
        assert missing.status_code == 422 and "关联售出客户" in missing.text, missing.text
        assert len(db.scalars(payments).all()) == index
        assert db.get(Account, order.account_id).inventory_status == "IN_STOCK"
        selected = _resale_contract(client, headers, order.id, TODAY, f"必填客户{index}", f"1390000000{index}")
        assert selected.status_code == 201, selected.text
        assert selected.json()["order"]["party_name"] == f"必填客户{index}"
        _terminate(client, headers, selected.json()["id"], TODAY)
    # 旧库可能保留终止合约，但找不到对应的已登记售出事件。
    for sale in db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL")):
        sale.is_posted = False
    db.commit()
    missing = _resale_contract(client, headers, order.id, TODAY)
    assert missing.status_code == 422 and "关联售出客户" in missing.text, missing.text
    assert len(db.scalars(payments).all()) == 2


def test_installment_buyer_edits_belong_to_their_sale(seeded_db, seeded_client, headers):
    """分期终止再售后，补录及更正买家按当次合约隔离，搜索、导出、客户汇总与经营分析一致。"""
    import csv
    import io
    from app.customers.profiles.customer_detail import get_customer_detail
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.operations.reports.analysis import customer_buyers

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "correct-resale-buyer").id)
    _buy(db, order.id, "100")
    first, wrong, latest = [create_customer(db, display_name=name, actor="pytest")
                            for name in ("补录甲", "误录乙", "更正丙")]
    db.commit()
    _use_sale_transaction(client, db)

    def edit(*changes):
        parties = [{"order_id": order.id, "entity_type": "customer", "entity_id": person.id,
                    "role": "BUYER", "operation": operation} for person, operation in changes]
        response = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                json={"events": [], "parties": parties})
        assert response.status_code == 200, response.text

    def check(person, contract_id):
        params = {"keyword": person.display_name}
        row, = client.get("/api/installments", params=params, headers=headers).json()["items"]
        assert row["id"] == contract_id and row["order"]["party_name"] == person.display_name
        totals = client.get("/api/installments/totals", params=params, headers=headers).json()
        assert totals["total_count"] == 1
        assert Decimal(totals["total_remaining"]) == (0 if row["status"] == "CANCELLED" else 150)
        content = client.get("/api/installments/export.csv", params=params, headers=headers).content
        exported, = csv.DictReader(io.StringIO(content.decode("utf-8-sig")))
        assert exported["合约号"] == row["inst_no"] and exported["还款客户"] == person.display_name
        assert [i["id"] for i in get_customer_detail(db, person.id)["installments"]] == [contract_id]

    old = _resale_contract(client, headers, order.id, TODAY).json()
    edit((first, "add"))
    check(first, old["id"])
    _terminate(client, headers, old["id"], TODAY)
    edit((wrong, "add"))
    check(first, old["id"])
    assert client.get("/api/installments", params={"keyword": wrong.display_name}, headers=headers).json()["total"] == 0
    new = _resale_contract(client, headers, order.id, TODAY).json()
    assert not new["order"]["party_customers"]
    edit((wrong, "add"))
    check(first, old["id"])
    check(wrong, new["id"])
    edit((wrong, "remove"), (latest, "add"))
    check(latest, new["id"])
    assert client.get("/api/installments", params={"keyword": wrong.display_name}, headers=headers).json()["total"] == 0
    paid = client.post(f"/api/installments/{new['id']}/settle-early", headers={**headers, "Idempotency-Key": uuid4().hex},
                       json={"paid_on": TODAY.isoformat(), "pool_id": 1})
    assert paid.status_code == 200, paid.text
    viewer = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    buyer, = customer_buyers(db, "成交买家", TODAY, TODAY, viewer)
    assert buyer["customer_id"] == latest.id


@pytest.mark.parametrize("full_sale", [False, True])
@pytest.mark.parametrize("has_new_buyer", [False, True])
def test_customer_analysis_follows_resale_after_installment(seeded_db, seeded_client, headers, full_sale, has_new_buyer):
    """经营分析按最后有效售出归属成交买家，终止分期客户不再入成交或误记复购。"""
    from app.operations.reports.analysis import customer_buyers

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "buyer-report").id)
    _buy(db, order.id, "100")
    db.commit()
    _use_sale_transaction(client, db)
    first = _resale_contract(client, headers, order.id, TODAY, "终止甲", "13900000001")
    assert first.status_code == 201, first.text
    _terminate(client, headers, first.json()["id"], TODAY)
    if full_sale:
        payload = {"amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": 1}
        if has_new_buyer:
            payload["customer_input"] = {"display_name": "新买家乙", "role": "BUYER"}
        second = client.post(f"/api/orders/{order.id}/stock-sale",
                             headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert second.status_code == 201, second.text
    else:
        second = _resale_contract(client, headers, order.id, TODAY, "新买家乙" if has_new_buyer else None,
                                  "13900000002" if has_new_buyer else None)
        assert second.status_code == 201, second.text
        paid = client.post(f"/api/installments/{second.json()['id']}/settle-early",
                           headers={**headers, "Idempotency-Key": uuid4().hex},
                           json={"paid_on": TODAY.isoformat(), "pool_id": 1})
        assert paid.status_code == 200, paid.text
    viewer = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    buyers = customer_buyers(db, "成交买家", TODAY, TODAY, viewer)
    assert [row["name"] for row in buyers] == (["新买家乙"] if has_new_buyer else [])
    if full_sale:
        first_sale = db.scalar(select(OrderEvent).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL",
        ).order_by(OrderEvent.id))
        first_sale.is_posted = False
        db.commit()
        assert customer_buyers(db, "成交买家", TODAY, TODAY, viewer) == buyers
    if not has_new_buyer:
        # 同一客户可明确再次关联，重复执行补关联不会重复记一笔成交。
        previous = db.scalar(select(Customer.id).where(Customer.display_name == "终止甲"))
        for _ in range(2):
            linked = client.post(f"/api/orders/{order.id}/customer-roles", headers=headers,
                                 json={"customer_id": previous, "role": "BUYER"})
            assert linked.status_code == 200, linked.text
        buyer, = customer_buyers(db, "成交买家", TODAY, TODAY, viewer)
        assert buyer["customer_id"] == previous and buyer["count"] == 1
        assert not customer_buyers(db, "期内复购", TODAY, TODAY, viewer)
        other = _order(db, order_type="HS", account_id=_account(db, "repeat-buyer").id)
        _buy(db, other.id, "100")
        db.commit()
        repeated = client.post(f"/api/orders/{other.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={"amount": "200", "occurred_on": TODAY.isoformat(), "pool_id": 1,
                                     "customer_input": {"role": "BUYER", "display_name": "终止甲",
                                                        "resolution": {"action": "USE", "record_id": previous}}})
        assert repeated.status_code == 201, repeated.text
        buyer, = customer_buyers(db, "期内复购", TODAY, TODAY, viewer)
        assert buyer["customer_id"] == previous and buyer["count"] == 2


def _customer_sale_case(db, client, headers):
    order = _order(db, order_type="HS", account_id=_account(db, "contract-payers").id, owner_id=1)
    _buy(db, order.id, "100")
    db.commit()
    _use_sale_transaction(client, db)
    response = _resale_contract(client, headers, order.id, TODAY, "首约甲", "13900000001")
    assert response.status_code == 201, response.text
    contract = response.json()
    return order, contract, contract["order"]["party_customers"][0]["id"]


def _attach_party(client, headers, order_id, customer_id, role):
    result = client.post(f"/api/orders/{order_id}/customer-roles", headers=headers,
                         json={"customer_id": customer_id, "role": role})
    assert result.status_code == 200, result.text


def _contract_customers(client, headers, number):
    result = client.get("/api/installments", headers=headers, params={"inst_no": number})
    assert result.status_code == 200, result.text
    row, = result.json()["items"]
    return [party["id"] for party in row["order"]["party_customers"]]


@pytest.mark.parametrize("access", ["denied", "other-owner", "self"])
def test_installment_customer_scope_and_replay(seeded_client, seeded_db, headers, monkeypatch, access):
    """分期列表、导出和重试均受客户档案权限及归属范围限制，保留业务换绑资料。"""
    import io
    from openpyxl import load_workbook
    from app.settings.auth.session import get_current_user
    from app.business.installments.schemas.outputs import InstallmentOut
    from app.business.installments.routers.replay import visible_replay

    db, client = seeded_db, seeded_client
    order, first, customer_id = _customer_sale_case(db, client, headers)
    db.get(Customer, customer_id).owner_id = 2 if access == "other-owner" else 1
    db.commit()
    permissions = {"installment.read", "installment.export"}
    if access != "denied":
        permissions.add("customer.read")
    user = CurrentUser(id=1, username="operator", roles=(), owner_scope="SELF", pool_ids=frozenset({1}),
                       permissions=frozenset(permissions), legacy_grants=False)
    monkeypatch.setitem(client.app.dependency_overrides, get_current_user, lambda: user)
    visible = access == "self"
    url = "/api/installments"
    params = {"keyword": "首约甲"}
    assert client.get(url, headers=headers, params=params).json()["total"] == int(visible)
    listing = client.get(url, headers=headers, params={"order_id": order.id}).json()["items"][0]
    replay = visible_replay(db, InstallmentOut.model_validate(first), user).model_dump()
    for row in (listing, replay):
        assert row["order"]["bound_phone"] == "13900000001"
        assert row["order"]["party_name"] == ("首约甲" if visible else None)
        assert row["order"]["party_customers"] == ([{"id": customer_id, "name": "首约甲"}] if visible else [])
    csv = client.get(url + "/export.csv", headers=headers).content.decode("utf-8-sig")
    workbook = client.get(url + "/export.xlsx", headers=headers)
    book = load_workbook(io.BytesIO(workbook.content), read_only=True)
    for exported in (csv, str(list(book["分期合约"].values))):
        assert ("首约甲" in exported) is visible


@pytest.mark.parametrize("buyer_report", [False, True])
def test_installment_distinguishes_payer_from_buyer(seeded_client, seeded_db, headers, buyer_report):
    """分期检索、汇总和导出优先指定还款人，经营分析按实际买家统计成交。"""
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.operations.reports.analysis import customer_buyers

    db, client = seeded_db, seeded_client
    order, first, buyer_id = _customer_sale_case(db, client, headers)
    payer = create_customer(db, display_name="还款乙", actor="pytest")
    db.commit()
    _attach_party(client, headers, order.id, payer.id, "INSTALLMENT_CUSTOMER")
    if buyer_report:
        paid = client.post(f"/api/installments/{first['id']}/settle-early",
                           headers={**headers, "Idempotency-Key": uuid4().hex},
                           json={"paid_on": TODAY.isoformat(), "pool_id": 1})
        assert paid.status_code == 200, paid.text
        viewer = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
        buyer, = customer_buyers(db, "成交买家", TODAY, TODAY, viewer)
        assert buyer["customer_id"] == buyer_id
        return
    assert _contract_customers(client, headers, first["inst_no"]) == [payer.id]
    for term, count in (("首约甲", 0), ("还款乙", 1)):
        params = {"keyword": term}
        assert client.get("/api/installments", headers=headers, params=params).json()["total"] == count
        totals = client.get("/api/installments/totals", headers=headers, params=params).json()
        assert totals["total_count"] == count and Decimal(totals["total_remaining"]) == count * 150
        csv = client.get("/api/installments/export.csv", headers=headers, params=params).content.decode("utf-8-sig")
        assert (first["inst_no"] in csv) == bool(count)


def test_installment_role_change_does_not_rewrite_prior_contract(seeded_client, seeded_db, headers):
    """同一人在新合约成为还款人，不能把旧合约的另一位买家挤出历史及客户档案。"""
    from app.customers.profiles.customer_detail import get_customer_detail
    from app.customers.profiles.customer_ops.writes import create_customer

    db, client = seeded_db, seeded_client
    order, first, buyer_id = _customer_sale_case(db, client, headers)
    other = create_customer(db, display_name="首约乙", actor="pytest")
    db.commit()
    _attach_party(client, headers, order.id, other.id, "BUYER")
    _terminate(client, headers, first["id"], TODAY)
    second = _resale_contract(client, headers, order.id, TODAY, "次约丙", "13900000003")
    assert second.status_code == 201, second.text
    assert _contract_customers(client, headers, first["inst_no"]) == [buyer_id, other.id]
    _attach_party(client, headers, order.id, buyer_id, "INSTALLMENT_CUSTOMER")
    assert _contract_customers(client, headers, second.json()["inst_no"]) == [buyer_id]
    assert _contract_customers(client, headers, first["inst_no"]) == [buyer_id, other.id]
    assert [r["id"] for r in get_customer_detail(db, other.id)["installments"]] == [first["id"]]


@pytest.mark.parametrize("full_sale", [False, True])
def test_installment_legacy_party_audit_bounds(seeded_client, seeded_db, headers, full_sale):
    """缺终止快照时，仅恢复建约到终止间明确补录的客户，不能混入回库或再售客户。"""
    from app.customers.profiles.customer_detail import get_customer_detail
    from app.customers.profiles.customer_merge import merge_customers
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.domain.foundation import AuditLog

    db, client = seeded_db, seeded_client
    order, first, buyer_id = _customer_sale_case(db, client, headers)
    other, later = [create_customer(db, display_name=name, actor="pytest") for name in ("补录乙", "回库丙")]
    db.commit()
    _attach_party(client, headers, order.id, other.id, "BUYER")
    _terminate(client, headers, first["id"], TODAY)
    # 模拟旧版，仅保留建约时的客户 ID 和整单补关联审计。
    for log in db.scalars(select(AuditLog).where(AuditLog.entity_type == "installment",
                                                AuditLog.entity_id == first["inst_no"])):
        log.after_json = {k: v for k, v in (log.after_json or {}).items()
                          if k != "customer_roles" and (log.action == "INSTALLMENT_CREATE" or k != "customer_ids")}
    if full_sale:
        db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL")).is_posted = False
    db.commit()
    _attach_party(client, headers, order.id, later.id, "BUYER")
    if full_sale:
        sale = client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                           json={"amount": "250", "occurred_on": TODAY.isoformat(), "pool_id": 1,
                                 "customer_input": {"role": "BUYER", "display_name": "现买家丁"}})
    else:
        sale = _resale_contract(client, headers, order.id, TODAY, "现买家丁", "13900000004")
    assert sale.status_code == 201, sale.text
    assert _contract_customers(client, headers, first["inst_no"]) == [buyer_id, other.id]
    assert [r["id"] for r in get_customer_detail(db, other.id)["installments"]] == [first["id"]]
    current_id = db.scalar(select(Customer.id).where(Customer.display_name == "现买家丁"))
    assert first["id"] not in [r["id"] for r in get_customer_detail(db, current_id)["installments"]]
    merged = create_customer(db, display_name="补录乙主档", actor="pytest")
    merge_customers(db, source_customer_id=other.id, target_customer_id=merged.id, actor="pytest", reason="归并档案")
    db.commit()
    assert _contract_customers(client, headers, first["inst_no"]) == [buyer_id, merged.id]


@pytest.mark.parametrize("cycle", ["missing_sale", "full_refund", "supplemental_refund"])
def test_full_resale_must_follow_actual_return_after_installment(seeded_db, seeded_client, headers, cycle):
    """分期终止后全款再售与改单均受实际回库日限制，旧约缺事件及后补退款不得改变边界。"""
    from app.business.orders.event_processing.event_scenarios import RefundMode
    from app.business.orders.event_processing.events import post_event

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "resale-after-return").id)
    _buy(db, order.id, "100")
    db.commit()
    _use_sale_transaction(client, db)
    first = _resale_contract(client, headers, order.id, TODAY)
    assert first.status_code == 201, first.text
    boundary = TODAY + timedelta(days=3)
    _terminate(client, headers, first.json()["id"], boundary)

    def sell(day):
        return client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                           json={"amount": "150", "occurred_on": day.isoformat(), "pool_id": 1})

    sales = select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL")
    if cycle == "missing_sale":
        db.scalar(sales).is_posted = False
    else:
        assert sell(boundary).status_code == 201
        source = db.scalar(sales.order_by(OrderEvent.id.desc()))
        boundary += timedelta(days=4)
        partial = cycle == "supplemental_refund"
        post_event(db, order.id, event_type="CANCEL", amount=Decimal("100" if partial else "150"),
                   occurred_on=boundary, offset_event_id=source.id, pool_id=1, actor="pytest",
                   refund_mode=RefundMode.FINALIZE_SALE if partial else RefundMode.STANDARD, reason="退货回库")
        if partial:
            post_event(db, order.id, event_type="CANCEL", amount=Decimal("50"), occurred_on=boundary + timedelta(days=2),
                       offset_event_id=source.id, pool_id=1, actor="pytest", reason="补退款")
    db.commit()
    early = boundary - timedelta(days=1)
    flows = select(Cashflow.flow_no, Cashflow.occurred_on).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
    before = db.execute(flows).all()
    blocked = sell(early)
    assert blocked.status_code == 422, blocked.text
    assert db.execute(flows).all() == before
    accepted = sell(boundary)
    assert accepted.status_code == 201, accepted.text
    sale = db.scalar(sales.order_by(OrderEvent.id.desc()))
    before = db.execute(flows).all()
    edited = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": sale.id, "amount": str(sale.amount), "expected_amount": str(sale.amount),
        "expected": event_original(db, sale.id, "occurred_at"), "occurred_at": f"{early}T12:00:00",
    }]})
    assert edited.status_code == 422, edited.text
    assert sale.occurred_on == boundary and db.execute(flows).all() == before
