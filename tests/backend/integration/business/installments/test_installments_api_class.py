"""API-01 分期接口表单、权限、列表和幂等契约。"""

from __future__ import annotations

import base64
from integration.shared.installment_service_data import _account, _order, _buy, _contract

from uuid import uuid4

from datetime import date, timedelta
from decimal import Decimal
import pytest
from sqlalchemy import select
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    EventType,
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.form_config import OrderFormField
from app.domain.foundation import Pool
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


@pytest.mark.parametrize(
    "supplied, regular, last",
    [(None, "303.34", "303.32"), ("300.00", "300.00", "310.00")],
)
def test_sale_installment_plan_preview(seeded_client, headers, supplied, regular, last):
    payload = {"sale_amount": "1000.00", "down_payment": "100.00", "service_fee": "10.00", "periods": 3}
    if supplied is not None:
        payload["per_period"] = supplied
    response = seeded_client.post("/api/installments/plan", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert Decimal(result["base_amount"]) == 900
    assert Decimal(result["total_schedule_amount"]) == 910
    assert Decimal(result["per_period"]) == Decimal(regular)
    assert Decimal(result["last_period"]) == Decimal(last)
    if supplied is not None:
        assert result["per_period_matches"] is True


def _sold_for_delivery(db, client, headers):
    order = _order(db, order_type="HS", account_id=_account(db, "installment-delivery").id)
    _buy(db, order.id, "70")
    db.commit()
    result = client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "100", "periods": 1, "per_period": "100",
        "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
        "delivery_form_extra": {"bound_phone": "13900000001", "bound_phone_owner": "原绑定人"},
    })
    assert result.status_code == 201, result.text
    base = f"/api/installments/{result.json()['id']}"
    result = client.post(base + "/settle-early", headers={**headers, "Idempotency-Key": uuid4().hex},
                         json={"paid_on": TODAY.isoformat(), "pool_id": 1})
    assert result.status_code == 200, result.text
    db.commit()
    return order, base


class TestInstallmentsApi:
    @pytest.mark.parametrize(("action", "scope", "dependency"), [
        ("payments", "INSTPAY", "amount"),
        ("payments", "INSTPAY", "period_no"),
        ("auto-payment", "INSTPAY", "period_no"),
        ("waive", "INSTWAIVE", "period_no"),
        ("extend", "INSTEXTEND", "period_no"),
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
            settled = seeded_client.post(f"{base}/settle-early", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"pool_id": pool.id, "paid_on": TODAY.isoformat()})
            assert settled.status_code == 200, settled.text
        seeded_db.flush()

        if action in {"payments", "auto-payment"}:
            url, payload = f"{base}/payments", {"pool_id": pool.id, "amount": "25", "paid_on": TODAY.isoformat(), "period_no": 1}
            if action == "auto-payment":
                payload.pop("period_no")
        elif action == "settle-early":
            url, payload = f"{base}/settle-early", {"pool_id": pool.id, "paid_on": TODAY.isoformat()}
        elif action in {"cancel", "order-cancel"}:
            url, payload = f"{base}/{action}", {"cancelled_on": TODAY.isoformat(), "reason": "取消原因", "refund_amount": "50", "refund_pool_id": pool.id}
        elif action == "waive":
            url, payload = f"{base}/schedules/1/waive", {"amount": "25", "waived_on": TODAY.isoformat(), "reason": "减免原因"}
        elif action == "extend":
            url, payload = f"{base}/schedules/1/extend", {"new_due_on": "2027-01-12", "reason": "展期原因"}
        elif action == "default":
            url, payload = f"{base}/default", {"reason": "违约原因"}
        elif action == "recover":
            url, payload = f"{base}/recover", {"occurred_on": (TODAY + timedelta(days=1)).isoformat(), "note": "回收说明", "recovery_cost": "0"}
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
            required_when=({"field": dependency, "op": "eq", "values": ["2"]}
                           if dependency == "period_no" else {"field": dependency, "op": "filled"}),
        )
        seeded_db.commit()
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "条件凭据" in missing.text
        spoofed = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {dependency: ""}})
        assert spoofed.status_code == 422, spoofed.text
        assert "条件凭据" in spoofed.text
        auth = {**headers, "Idempotency-Key": uuid4().hex}
        valid = {**payload, "form_extra": {"receipt": "凭据A"}}
        for invalid in (True, "1", 1.0, 0, -1, 2147483648):
            rejected = seeded_client.post(url, headers=auth, json={**valid, "operator_user_ids": [invalid]})
            assert rejected.status_code == 422 and "operator_user_ids" in rejected.text, rejected.text
        saved = seeded_client.post(url, headers=auth, json=valid)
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
            payload = {"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "50", "refund_pool_id": pool.id}
        url = f"/api/installments/{installment_id}/{action}"
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "本操作凭据" in missing.text
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"receipt": "凭据A"}})
        assert saved.status_code == 200, saved.text
        installment = saved.json().get("installment", saved.json())
        assert installment["form_extra"]["receipt"] == "凭据A"


    def test_buy_does_not_require_unrelated_cashflow_fields(self, seeded_db):
        account = _account(seeded_db, "buy-with-cashflow-custom-field")
        order = _order(seeded_db, order_type="HS", account_id=account.id)
        create_order_form_field(seeded_db, order_type_code="REFUND", field_key="receipt",
                                label="收支凭据", required=True, actor="pytest")
        _buy(seeded_db, order.id, "100")
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "BUY"))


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
        assert listing.json()["total"] == 1
        ascending = seeded_client.get("/api/installments", params={"sort_desc": "false"}, headers=scoped_headers)
        assert ascending.status_code == 200, ascending.text
        assert [row["id"] for row in ascending.json()["items"]] == [own_contract.id]
        assert [row["id"] for row in listing.json()["items"]] == [own_contract.id]

        schedules = seeded_client.get(
            f"/api/installments/{other_contract.id}/schedules",
            headers=scoped_headers,
        )
        assert schedules.status_code == 404

        payment = seeded_client.post(
            f"/api/installments/{other_contract.id}/payments",
            json={"pool_id": 1, "amount": "1.00", "paid_on": TODAY.isoformat()},
            headers={**scoped_headers, "Idempotency-Key": uuid4().hex},
        )
        assert payment.status_code == 404

    @pytest.mark.parametrize(("extra", "allowed"), [
        (["order.event.post"], False), (["installment.cancel"], False),
        (["finance.order.event.post", "installment.cancel"], True),
    ])
    def test_zero_refund_operator_requires_cancel_and_post(self, seeded_client, seeded_db, headers, monkeypatch, extra, allowed):
        """零退款终止虽无流水，修改操作人仍须分期取消和过账权限。"""
        from app.settings.auth.session import get_current_user

        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id)
        base = f"/api/installments/{contract.id}"
        cancelled = seeded_client.post(base + "/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "cancelled_on": TODAY.isoformat(), "reason": "终止分期", "refund_amount": "0", "operator_user_ids": [1],
        })
        assert cancelled.status_code == 200, cancelled.text
        seeded_db.commit()
        user = CurrentUser(id=1, username="operator", owner_scope="ALL", legacy_grants=False,
                           permissions=frozenset({"order.update", "installment.read", *extra}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
        result = seeded_client.put(base + "/operation-operators/CANCEL", headers=headers,
                                   json={"operator_user_ids": [2], "expected_operator_user_ids": [1]})
        assert result.status_code == (200 if allowed else 403), result.text

    def test_installment_editor_can_select_active_employees(self, seeded_client, seeded_db, headers, monkeypatch):
        """有分期查看和订单修改权限时可选择员工并更正建单操作人，单独的权限不能取员工选项。"""
        from app.settings.auth.session import get_current_user

        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id)
        seeded_db.commit()
        for grants in ({"order.update"}, {"installment.read"}, {"order.update", "installment.read"}):
            user = CurrentUser(id=1, username="operator", owner_scope="ALL", legacy_grants=False,
                               permissions=frozenset(grants))
            monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
            options = seeded_client.get("/api/users/options", headers=headers)
            result = seeded_client.put(f"/api/installments/{contract.id}/operation-operators/CREATE",
                                       headers=headers, json={"operator_user_ids": [2]})
            if len(grants) == 1:
                assert options.status_code == 403, options.text
                assert result.status_code == 403, result.text
                continue
            assert options.status_code == 200 and any(row["id"] == 2 for row in options.json()), options.text
            assert result.status_code == 200, result.text
            action = next(op for op in result.json()["operation_operators"] if op["operation_key"] == "CREATE")
            assert action["operator_user_ids"] == [2]

    def test_pending_list_preserves_order_and_updated_creation_operators(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db, order_type="TH", trade_date=PAST)
        contract = _contract(seeded_db, order.id, first_due_on=TODAY, note="分期备注")
        updated = seeded_client.put(
            f"/api/installments/{contract.id}/operation-operators/CREATE",
            json={"operator_user_ids": [1, 2]}, headers=headers,
        )
        assert updated.status_code == 200, updated.text
        stale = seeded_client.put(
            f"/api/installments/{contract.id}/operation-operators/CREATE", headers=headers,
            json={"operator_user_ids": [2], "expected_operator_user_ids": [1]},
        )
        assert stale.status_code == 409, stale.text
        response = seeded_client.get(
            "/api/installments", params={"status": "PENDING"}, headers=headers
        )
        assert response.status_code == 200, response.text
        assert [item["inst_no"] for item in response.json()["items"]] == [contract.inst_no]
        row = response.json()["items"][0]
        assert row["first_due_on"] == TODAY.isoformat()
        assert row["note"] == "分期备注"
        assert {
            key: row["order"][key]
            for key in ("id", "order_no", "order_type", "trade_date")
        } == {
            "id": order.id,
            "order_no": order.order_no,
            "order_type": "TH",
            "trade_date": PAST.isoformat(),
        }
        for item in (updated.json(), row):
            creator, = [op for op in item["operation_operators"] if op["operation_key"] == "CREATE"]
            assert creator["operator_user_ids"] == [1, 2]


    @pytest.mark.parametrize(("field", "updated"), [
        ("bound_phone", "13900000002"), ("bound_phone_owner", "更正绑定人"),
    ])
    def test_delivery_rejects_stale_binding(self, seeded_client, seeded_db, headers, field, updated):
        """旧交付表单不得覆盖换绑手机号或归属人，刷新确认后重试不重复交付。"""
        order, base = _sold_for_delivery(seeded_db, seeded_client, headers)

        def load():
            return seeded_client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"][0]

        before = load()
        key = "sell_" + field
        old = before["order"][field]
        edited = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "orders": [{"order_id": order.id, "expected": {"form_extra": {key: old}},
                                        "form_extra": {key: updated}}],
        })
        assert edited.status_code == 200, edited.text
        seeded_db.commit()
        current = load()
        assert current["order"][field] == updated
        data = {"delivered_on": TODAY.isoformat(), "note": "换绑交付",
                "bound_phone": before["order"]["bound_phone"], "bound_phone_owner": before["order"]["bound_phone_owner"]}
        for stale in ({**data, "expected_revision": before["revision"]}, data):
            rejected = seeded_client.post(base + "/deliver", headers={**headers, "Idempotency-Key": uuid4().hex},
                                          json=stale)
            assert rejected.status_code == 409 and rejected.json()["code"] == "VERSION_CONFLICT", rejected.text
            seeded_db.rollback()
        assert current["revision"] != before["revision"]
        assert load()["status"] == "SETTLED" and load()["order"][field] == updated
        fresh = {**data, field: updated, "expected_revision": current["revision"]}
        request = {**headers, "Idempotency-Key": uuid4().hex}
        delivered = seeded_client.post(base + "/deliver", headers=request, json=fresh)
        assert delivered.status_code == 200 and delivered.json()["status"] == "DELIVERED", delivered.text
        assert seeded_client.post(base + "/deliver", headers=request, json=fresh).json() == delivered.json()
        assert load()["order"][field] == updated

    def test_delivery_operator_syncs_both_directions(self, seeded_client, seeded_db, headers):
        """分期交付与本次卖号交付事件双向同步操作人，保留原交付日期。"""
        order, base = _sold_for_delivery(seeded_db, seeded_client, headers)
        result = seeded_client.post(base + "/deliver", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"delivered_on": TODAY.isoformat(), "note": "换绑交付", "operator_user_ids": [2]})
        assert result.status_code == 200, result.text

        def check(ids):
            row, = seeded_client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"]
            op, = [op for op in row["operation_operators"] if op["operation_key"] == "DELIVER"]
            assert op["operator_user_ids"] == ids
            detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
            event, = [event for event in detail["orders"][0]["events"] if event["event_type"] == "DELIVER"]
            assert event["operator_user_ids"] == ids and event["operator"] != "-"
            return event

        check([2])
        path = base + "/operation-operators/DELIVER"
        updated = seeded_client.put(path, headers=headers, json={"expected_operator_user_ids": [2], "operator_user_ids": [1]})
        assert updated.status_code == 200, updated.text
        event = check([1])
        updated = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
            "id": event["id"], "expected_amount": "0", "amount": "0", "expected": {"operator_user_ids": [1]},
            "operator_user_ids": [2, 1],
        }]})
        assert updated.status_code == 200, updated.text
        check([2, 1])
        stale = seeded_client.put(path, headers=headers, json={"expected_operator_user_ids": [1], "operator_user_ids": [2]})
        assert stale.status_code == 409, stale.text
        check([2, 1])

    def test_deliver_endpoint(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="100", periods=1, per_period="500"
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
            period_no=0, actor="pytest",
        )
        inst_pay(
            seeded_db, contract.id, pool_id=1, amount=Decimal("500"), paid_on=TODAY,
            period_no=1, actor="pytest",
        )
        blank = seeded_client.post(
            f"/api/installments/{contract.id}/deliver",
            json={"delivered_on": TODAY.isoformat(), "note": "  \t "}, headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert blank.status_code == 422, blank.text
        assert blank.json()["code"] == "DELIVERY_CONDITION_UNMET"
        seeded_db.refresh(contract)
        assert contract.status == InstallmentStatus.SETTLED.value
        assert not seeded_db.scalars(select(OrderEvent).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == EventType.DELIVER.value,
        )).all()
        image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        movie = b"\x00\x00\x00\x0cftypisom\x00\x00\x00\x0cmoovvide\x00\x00\x00\x09mdat\x00"
        video = "data:video/mp4;base64," + base64.b64encode(movie).decode()
        params = {"entity_type": "order", "entity_id": order.order_no}
        invalid = seeded_client.post(
            f"/api/installments/{contract.id}/deliver",
            json={"delivered_on": TODAY.isoformat(), "proof_files": [image, "not base64"]},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert invalid.status_code == 422, invalid.text
        assert seeded_client.get("/api/attachments", params=params, headers=headers).json()["items"] == []
        response = seeded_client.post(
            f"/api/installments/{contract.id}/deliver",
            json={
                "delivered_on": TODAY.isoformat(),
                "proof_files": [image, video],
                "bound_phone": "13800000000",
                "bound_phone_owner": "张三",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 200, response.text
        assert response.json()["status"] == InstallmentStatus.DELIVERED.value
        attachments = seeded_client.get("/api/attachments", params=params, headers=headers).json()["items"]
        assert [item["content_type"] for item in attachments] == ["image/png", "video/mp4"]
        assert all(item["file_name"].startswith("换绑凭证-") for item in attachments)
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


    def test_scoped_user_overdue_filter_only_reads_visible_orders(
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

        response = seeded_client.get("/api/installments", params={"status": "OVERDUE"}, headers=scoped_headers)
        assert response.status_code == 200, response.text
        assert [item["id"] for item in response.json()["items"]] == [own_contract.id]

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
        assert own_schedule.status == ScheduleStatus.PENDING.value
        assert foreign_schedule.status == ScheduleStatus.PENDING.value


@pytest.mark.parametrize("explicit_pool", [False, True])
def test_stock_installment_retry_rechecks_pool_access(seeded_client, seeded_db, headers, explicit_pool):
    from app.business.installments.schemas.creation import StockSaleIn
    from app.business.installments.routers.contracts_router import create_stock_sale
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS

    account = _account(seeded_db, f"installment-replay-access-{explicit_pool}")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    admin = DEV_USERS["admin"]
    _buy(seeded_db, order.id, "100")
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [admin.id]}
    pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
    seeded_db.commit()
    payload = {"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
               "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(), "operator_user_ids": [1]}
    if explicit_pool:
        payload["pool_id"] = pool.id
    if explicit_pool:
        missing = seeded_client.post("/api/installments/stock-sale", headers=headers, json=payload)
        assert missing.status_code == 422, missing.text
    key = "installment-replay-access"
    response = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": key}, json=payload)
    if not explicit_pool:
        assert response.status_code == 422, response.text
        return
    assert response.status_code == 201, response.text
    replay = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": key}, json=payload)
    assert replay.status_code == 201, replay.text
    assert replay.json()["id"] == response.json()["id"]
    ids = seeded_db.scalars(select(Installment.id).where(Installment.order_id == order.id)).all()
    assert ids == [response.json()["id"]]
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    with pytest.raises(NotFound, match="资金"):
        create_stock_sale(StockSaleIn(**payload), seeded_db, revoked, idempotency_key=key)

@pytest.mark.parametrize("action", ["cancel", "order-cancel"])
def test_cancel_retry_returns_original_result_without_duplicate_refund(seeded_client, seeded_db, headers, action):
    from app.business.installments.schemas.operations import CancelIn
    from app.business.installments.routers.cancellations_router import _cancel_installment
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS
    from app.domain.trade_models.cashflow import Cashflow

    account = _account(seeded_db, f"cancel-retry-{action}")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    admin = DEV_USERS["admin"]
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [admin.id]}
    _buy(seeded_db, order.id, "100")
    pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
    seeded_db.commit()
    created = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
        "per_period": "150", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
        "pool_id": pool.id, "operator_user_ids": [1],
    })
    assert created.status_code == 201, created.text
    url = f"/api/installments/{created.json()['id']}/{action}"
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "客户取消", "refund_amount": "50", "refund_pool_id": pool.id}
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post(url, headers=headers, json=payload).status_code == 422
    first = seeded_client.post(url, headers=request_headers, json=payload)
    second = seeded_client.post(url, headers=request_headers, json=payload)
    assert first.status_code == second.status_code == 200, (first.text, second.text)
    assert first.json() == second.json()
    assert Decimal(first.json()["refund_amount"]) == Decimal("50")
    refunds = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "REFUND")).all()
    assert len(refunds) == 1
    conflict = seeded_client.post(url, headers=request_headers, json={**payload, "reason": "不同原因"})
    assert conflict.status_code == 409
    seeded_db.refresh(order)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [admin.id]}
    seeded_db.flush()
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    with pytest.raises(NotFound, match="退款账户"):
        _cancel_installment(created.json()["id"], CancelIn(**payload), seeded_db, revoked,
                            "INSTCANCEL" if action == "cancel" else "INVCANCEL",
                            request_headers["Idempotency-Key"], action)


@pytest.mark.parametrize("explicit_pool", [False, True])
def test_early_settlement_retry_keeps_original_result_and_receipts(seeded_client, seeded_db, headers, explicit_pool):
    from app.business.installments.schemas.operations import EarlySettlementIn
    from app.business.installments.routers.settlements_router import settle_early_installment
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS
    from app.domain.trade_models.cashflow import Cashflow

    account = _account(seeded_db, "settlement-retry")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    pool = seeded_db.scalar(select(Pool).where(Pool.status == "ACTIVE"))
    created = seeded_client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "200", "down_payment": "50", "periods": 2,
        "per_period": "75", "first_due_on": TODAY.isoformat(), "paid_on": TODAY.isoformat(),
        "pool_id": pool.id, "operator_user_ids": [1],
    })
    assert created.status_code == 201, created.text
    url = f"/api/installments/{created.json()['id']}/settle-early"
    payload = {"paid_on": TODAY.isoformat()}
    if explicit_pool:
        payload["pool_id"] = pool.id
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post(url, headers=headers, json=payload).status_code == 422
    first = seeded_client.post(url, headers=request_headers, json=payload)
    retry = seeded_client.post(url, headers=request_headers, json=payload)
    if not explicit_pool:
        assert first.status_code == retry.status_code == 422
        return
    assert first.status_code == retry.status_code == 200, (first.text, retry.text)
    assert first.json() == retry.json()
    assert first.json()["status"] == "SETTLED"
    receipts = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "INSTALLMENT_PAYMENT")).all()
    assert sorted(Decimal(flow.amount) for flow in receipts) == [Decimal("50"), Decimal("75"), Decimal("75")]
    conflict = seeded_client.post(url, headers=request_headers, json={**payload, "note": "不同内容"})
    assert conflict.status_code == 409
    admin = DEV_USERS["admin"]
    seeded_db.refresh(order)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [admin.id]}
    seeded_db.flush()
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    with pytest.raises(NotFound, match="收款账户"):
        settle_early_installment(created.json()["id"], EarlySettlementIn(**payload), seeded_db, revoked,
                                 idempotency_key=request_headers["Idempotency-Key"])


def test_delivery_retry_returns_original_without_duplicate_event(seeded_client, seeded_db, headers):
    from app.business.installments.schemas.operations import DeliverIn
    from app.domain.trade_models.cashflow import Cashflow

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
    inst_pay(seeded_db, contract.id, pool_id=1, amount=Decimal("300"), paid_on=TODAY, period_no=1, actor="pytest")
    url = f"/api/installments/{contract.id}/deliver"
    payload = {"delivered_on": TODAY.isoformat(), "note": "换绑交付凭证"}
    assert "proof_files" not in DeliverIn.model_validate(payload).model_dump(mode="json")
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    cashflows_before = seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)).all()
    first = seeded_client.post(url, headers=request_headers, json=payload)
    replay = seeded_client.post(url, headers=request_headers, json=payload)
    assert first.status_code == replay.status_code == 200, (first.text, replay.text)
    assert first.json() == replay.json()
    assert first.json()["status"] == "DELIVERED"
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "DELIVER")).all()
    assert len(events) == 1
    assert seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)).all() == cashflows_before
    assert seeded_client.post(url, headers=request_headers, json={**payload, "note": "其他凭证"}).status_code == 409
    assert seeded_client.post(url, headers=headers, json=payload).status_code == 422
    from app.business.installments.routers.dispositions_router import deliver_installment
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS
    admin = DEV_USERS["admin"]
    seeded_db.refresh(order)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": []}
    seeded_db.flush()
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    with pytest.raises(NotFound):
        deliver_installment(contract.id, DeliverIn(**payload), seeded_db, revoked,
                            idempotency_key=request_headers["Idempotency-Key"])


@pytest.mark.parametrize("periods, regular", [(121, "1"), (3, "60"), (3, "61")])
def test_sale_plan_rejects_excess_periods_and_nonpositive_tail(seeded_client, headers, periods, regular):
    """预览和分期建约均拒绝超出期数上限、末期为零或负数。"""
    from app.business.installments.creation.plan import build_installment_plan
    from app.core.errors import Validation

    response = seeded_client.post("/api/installments/plan", headers=headers, json={
        "sale_amount": "120", "periods": periods, "per_period": regular,
    })
    assert response.status_code == 422
    with pytest.raises(Validation, match="120|最后一期"):
        build_installment_plan(principal="120", down_payment=0, service_fee=0, periods=periods,
                               per_period=regular, per_period_service_fee=0, first_due_on=date.today(),
                               schedule=None, adjust_final_period=True)


def test_sale_plan_period_limit_and_first_date(seeded_client, headers):
    """120 期可预览，首期与计划日期冲突时拒绝建约。"""
    from app.business.installments.creation.plan import build_installment_plan
    from app.core.errors import Validation

    result = seeded_client.post("/api/installments/plan", headers=headers, json={"sale_amount": "120", "periods": 120})
    assert result.status_code == 200 and Decimal(result.json()["last_period"]) == 1
    terms = {"sale_amount": "120", "down_payment": "1"}
    maximum = seeded_client.post("/api/installments/plan", headers=headers, json={**terms, "periods": 119})
    assert maximum.status_code == 200 and Decimal(maximum.json()["last_period"]) == 1
    for value in (120, True, "2", 2.0):
        rejected = seeded_client.post("/api/installments/plan", headers=headers, json={**terms, "sale_amount": "121", "periods": value})
        assert rejected.status_code == 422, rejected.text
    with pytest.raises(Validation, match="首期"):
        build_installment_plan(principal="120", down_payment=0, service_fee=0, periods=2, per_period="60",
                               per_period_service_fee=0, first_due_on=date.today(), adjust_final_period=True,
                               schedule=[{"period_no": 1, "due_on": date.today() + timedelta(days=1)}])
