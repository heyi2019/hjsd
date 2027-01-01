"""API-01 分期收款、操作人、减免及展期。"""

from __future__ import annotations

from integration.shared.installment_service_data import _order, _contract

from uuid import uuid4

from datetime import date, timedelta

import pytest
from sqlalchemy import select
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.enums import (
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.installment import InstallmentSchedule
from app.domain.trade_models.cashflow import Cashflow
from app.business.installments.repayments.pay import pay as inst_pay

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


class TestInstallmentsApi:
    def test_partial_payments_keep_individual_operators_and_match_cashflows(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        contract = _contract(seeded_db, order.id, down_payment="50", periods=1, per_period="300")
        for amount, operators in (("100", [1]), ("50", [2])):
            inst_pay(seeded_db, contract.id, pool_id=1, amount=amount, paid_on=TODAY, period_no=1,
                     actor="pytest", note="回款备注", operator_user_ids=operators)
        response = seeded_client.get("/api/installments", headers=headers)
        assert response.status_code == 200, response.text
        item = next(row for row in response.json()["items"] if row["id"] == contract.id)
        payments = [row for row in item["operation_operators"] if row["operation_key"].startswith("PAY:")]
        assert len(payments) == 2
        assert [row["amount"] for row in payments] == ["100.00", "50.00"]
        assert all(row["direction"] == "IN" and row["pool_name"] and row["note"] == "回款备注" for row in payments)
        assert [row["period_no"] for row in payments] == [1, 1]
        assert [row["operator_user_ids"] for row in payments] == [[1], [2]]
        assert all(row["flow_no"] and row["occurred_at"].startswith(TODAY.isoformat()) for row in payments)

        url = f"/api/installments/{contract.id}/operation-operators/{payments[0]['operation_key']}"
        for invalid in (True, "1", 1.0, 0, -1, 2147483648):
            for field in ("expected_operator_user_ids", "operator_user_ids"):
                body = {"expected_operator_user_ids": [1], "operator_user_ids": [2]}
                body[field] = [invalid]
                rejected = seeded_client.put(url, json=body, headers=headers)
                assert rejected.status_code == 422 and field in rejected.text, rejected.text
        seeded_db.expire_all()
        assert seeded_db.scalar(select(Cashflow.operator_user_ids).where(
            Cashflow.flow_no == payments[0]["flow_no"])) == [1]
        changed = seeded_client.put(
            url, json={"expected_operator_user_ids": [1], "operator_user_ids": [1, 2]}, headers=headers,
        )
        assert changed.status_code == 200, changed.text
        refreshed = next(row for row in seeded_client.get("/api/installments", headers=headers).json()["items"]
                         if row["id"] == contract.id)
        assert changed.json()["operation_operators"] == refreshed["operation_operators"]
        assert changed.json()["schedules"] == refreshed["schedules"]
        seeded_db.expire_all()
        flows = {row.flow_no: row for row in seeded_db.scalars(
            select(Cashflow).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)
        ).all()}
        assert flows[payments[0]["flow_no"]].operator_user_ids == [1, 2]
        assert flows[payments[1]["flow_no"]].operator_user_ids == [2]
        key = f"{contract.inst_no}:{payments[0]['operation_key']}"
        log, = seeded_client.get("/api/audit-logs", headers=headers, params={"entity_id": key}).json()["items"]
        assert log["entity_id"] == key and log["installment_display_period"] == 2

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

    def test_cancel_operator_uses_refund_account_and_audits_real_flow(self, seeded_client, seeded_db, headers):
        from app.domain.foundation import AuditLog, BusinessOperationOperator

        order = _order(seeded_db, owner_id=9)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
        inst_pay(seeded_db, contract.id, pool_id=1, amount="100", paid_on=PAST, period_no=1, actor="pytest")
        base = f"/api/installments/{contract.id}"
        listing = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers)
        assert listing.status_code == 200, listing.text
        item, = listing.json()["items"]
        assert item["id"] == contract.id
        payment, = [op for op in item["operation_operators"] if op["operation_key"].startswith("PAY:")]
        receipt = seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == payment["flow_no"]))
        assert payment["operator_user_ids"] and receipt.operator_user_ids == payment["operator_user_ids"]

        response = seeded_client.post(base + "/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "cancelled_on": TODAY.isoformat(), "reason": "终止分期", "refund_amount": "50", "refund_pool_id": 2,
        })
        assert response.status_code == 200, response.text
        cancel = next(op for op in response.json()["installment"]["operation_operators"] if op["operation_key"] == "CANCEL")
        assert cancel["amount"] == "50.00" and cancel["direction"] == "OUT" and cancel["pool_name"]
        assert cancel["occurred_at"].startswith(TODAY.isoformat())
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == cancel["flow_no"]))
        assert flow.operator_user_ids == cancel["operator_user_ids"] and flow.operator_user_ids
        operation = seeded_db.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == contract.inst_no,
            BusinessOperationOperator.operation_key == "CANCEL"))
        assert operation.occurred_at.date() == TODAY
        url = base + "/operation-operators/CANCEL"
        from app.business.installments.routers.operation_operators_router import update_installment_operation_operators
        from app.core.errors import PermissionDenied
        from app.business.installments.schemas.operations import OperationOperatorsUpdateIn
        import pytest
        editor = CurrentUser.build(id=9, username="editor", roles=["CUSTOM_EDITOR"], owner_scope="SELF",
                                   pool_ids=frozenset({1, 2}), custom_permissions=frozenset({"order.update"}))
        with pytest.raises(PermissionDenied, match="操作人"):
            update_installment_operation_operators(
                contract.id, operation.operation_key, OperationOperatorsUpdateIn(operator_user_ids=[2]), db=seeded_db, user=editor,
            )
        scoped = CurrentUser.build(id=9, username="scoped-operator", roles=["OPERATOR"],
                                   owner_scope="SELF", pool_ids=frozenset({1}))
        denied = seeded_client.put(url, json={"operator_user_ids": [2]}, headers={
            "Authorization": f"Bearer {build_access_token(scoped)}"})
        assert denied.status_code == 404, denied.text
        updated = seeded_client.put(url, json={"operator_user_ids": [2]}, headers=headers)
        assert updated.status_code == 200, updated.text
        seeded_db.expire_all()
        assert operation.operator_user_ids == flow.operator_user_ids == [2]
        audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "installment_operation_operators",
                                                      AuditLog.entity_id == contract.inst_no + ":CANCEL"))
        assert audit.before_json["operator_user_ids"] == cancel["operator_user_ids"]
        assert audit.after_json["flow_no"] == flow.flow_no and audit.after_json["pool_id"] == 2
        assert audit.after_json["operator_user_ids"] == [2] and audit.after_json["direction"] == "OUT"

    def test_payment_operator_edit_respects_cashflow_account_scope(self, seeded_client, seeded_db):
        order = _order(seeded_db, owner_id=9)
        contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
        inst_pay(seeded_db, contract.id, pool_id=1, amount="50", paid_on=TODAY, period_no=1,
                 actor="pytest", operator_user_ids=[1])
        from app.domain.foundation import BusinessOperationOperator
        operation = seeded_db.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_type == "installment",
            BusinessOperationOperator.entity_id == contract.inst_no,
            BusinessOperationOperator.operation_key.like("PAY:%"),
        ))
        scoped = CurrentUser.build(id=9, username="scoped-operator", roles=["OPERATOR"],
                                   owner_scope="SELF", pool_ids=frozenset())
        from app.business.installments.routers.contracts_router import list_installments_page
        page = list_installments_page(filters={"order_id": order.id}, limit=10, offset=0, sort_desc=True,
                                      db=seeded_db, _user=scoped)
        assert page.items and all(op.operation_key != operation.operation_key for op in page.items[0].operation_operators)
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

    def test_settle_early_and_default_endpoints(
        self, seeded_client, seeded_db, headers
    ):
        from integration.shared.installment_service_data import _account
        account = _account(seeded_db, "early-history", business_mode="DISTRIBUTION", inventory_type="PICKUP")
        order = _order(seeded_db, account_id=account.id)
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
                "pool_id": 1, "paid_on": TODAY.isoformat(),
                "period_no": 0,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert paid.status_code == 200, paid.text

        early = seeded_client.post(
            f"/api/installments/{contract.id}/settle-early",
            json={"pool_id": 1, "paid_on": TODAY.isoformat(), "note": "一次性结清"},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert early.status_code == 200, early.text
        assert early.json()["status"] == InstallmentStatus.SETTLED.value

        detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        rows = [row for row in detail.json()["detail_view"]["execution_rows"] if row["category"] == "INSTALLMENT"]
        assert sorted((row["action"], row["amount"]) for row in rows) == sorted([("分期首付", "100.00"), ("提前结清", "300.00")])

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
                "pool_id": 1, "paid_on": TODAY.isoformat(),
                "period_no": 0,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert overdue_paid.status_code == 200, overdue_paid.text
        defaulted = seeded_client.post(
            f"/api/installments/{overdue_contract.id}/default",
            json={"reason": "超过约定期限"},
            headers=headers,
        )
        assert defaulted.status_code == 200, defaulted.text
        assert defaulted.json()["status"] == InstallmentStatus.DEFAULTED.value

    def test_extend_then_waive_full_balance_and_deliver(
        self, seeded_client, seeded_db, headers
    ):
        order = _order(seeded_db)
        contract = _contract(
            seeded_db, order.id, down_payment="0", periods=1, per_period="300", first_due_on=TODAY
        )
        extended = seeded_client.post(
            f"/api/installments/{contract.id}/schedules/1/extend",
            json={"new_due_on": "2026-12-31", "reason": "客户申请展期"},
            headers={**headers, "Idempotency-Key": uuid4().hex},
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
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert waived.status_code == 200, waived.text
        assert waived.json()["status"] == ScheduleStatus.WAIVED.value
        assert waived.json()["waived_amount"] == "300.00"

        seeded_db.refresh(contract)
        assert contract.status == InstallmentStatus.SETTLED.value
        delivered = seeded_client.post(
            f"/api/installments/{contract.id}/deliver",
            json={"delivered_on": TODAY.isoformat(), "note": "全额减免后交付凭证"},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert delivered.status_code == 200, delivered.text
        assert delivered.json()["status"] == InstallmentStatus.DELIVERED.value


def test_partial_waiver_retry_does_not_reduce_receivable_twice(seeded_client, seeded_db, headers):
    from decimal import Decimal
    from app.domain.trade_models.installment import Installment

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300")
    url = f"/api/installments/{contract.id}/schedules/1/waive"
    payload = {"amount": "25", "waived_on": TODAY.isoformat(), "reason": "协商减免"}
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    first = seeded_client.post(url, json=payload, headers=request_headers)
    replay = seeded_client.post(url, json=payload, headers=request_headers)
    assert first.status_code == replay.status_code == 200, (first.text, replay.text)
    assert first.json() == replay.json()
    seeded_db.refresh(contract)
    assert Decimal(contract.waived_amount) == Decimal("25")
    assert Decimal(first.json()["waived_amount"]) == Decimal("25")
    assert seeded_client.post(url, json={**payload, "amount": "30"}, headers=request_headers).status_code == 409
    assert seeded_client.post(url, json=payload, headers=headers).status_code == 422
    assert seeded_db.get(Installment, contract.id).waived_amount == Decimal("25")
    separate = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert separate.status_code == 200, separate.text
    assert Decimal(separate.json()["waived_amount"]) == Decimal("50")
    rows = seeded_client.get("/api/installments", headers=headers).json()["items"][0]["operation_operators"]
    waivers = [r for r in rows if r["operation_key"].startswith("WAIVE:")]
    assert [r["amount"] for r in waivers] == ["25.00", "25.00"]
    assert all(r["note"] == "协商减免" and r["period_no"] == 1 for r in waivers)
    from app.business.installments.schemas.operations import ScheduleWaiveIn
    from app.business.installments.routers.schedules_router import waive_schedule
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS
    admin = DEV_USERS["admin"]
    seeded_db.refresh(order)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": []}
    seeded_db.flush()
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    import pytest
    with pytest.raises(NotFound):
        waive_schedule(contract.id, 1, ScheduleWaiveIn(**payload), seeded_db, revoked,
                       idempotency_key=request_headers["Idempotency-Key"])


def test_extension_retry_returns_original_without_duplicate_audit(seeded_client, seeded_db, headers):
    from app.domain.foundation import AuditLog

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300", first_due_on=TODAY)
    url = f"/api/installments/{contract.id}/schedules/1/extend"
    payload = {"new_due_on": "2027-01-01", "reason": "客户申请"}
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    first = seeded_client.post(url, json=payload, headers=request_headers)
    replay = seeded_client.post(url, json=payload, headers=request_headers)
    assert first.status_code == replay.status_code == 200, (first.text, replay.text)
    assert first.json() == replay.json()
    assert first.json()["due_on"] == "2027-01-01"
    audit = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == contract.inst_no, AuditLog.action == "INSTALLMENT_EXTEND")).all()
    assert len(audit) == 1
    assert audit[0].before_json["due_on"] == TODAY.isoformat()
    assert audit[0].after_json["due_on"] == payload["new_due_on"]
    assert seeded_client.post(url, json={**payload, "new_due_on": "2027-02-01"}, headers=request_headers).status_code == 409
    assert seeded_client.post(url, json=payload, headers=headers).status_code == 422
    from app.business.installments.schemas.operations import ScheduleExtendIn
    from app.business.installments.routers.schedules_router import extend_schedule
    from app.core.errors import NotFound
    from app.core.security import DEV_USERS
    admin = DEV_USERS["admin"]
    seeded_db.refresh(order)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": []}
    seeded_db.flush()
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    import pytest
    with pytest.raises(NotFound):
        extend_schedule(contract.id, 1, ScheduleExtendIn(**payload), seeded_db, revoked,
                        idempotency_key=request_headers["Idempotency-Key"])


def test_extension_history_preserves_each_due_date_and_operator(seeded_client, seeded_db, headers):
    from app.business.installments.repayments.extend import extend_schedule
    from app.domain.foundation import BusinessOperationOperator

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="300", first_due_on=TODAY)
    for month in (1, 2):
        extend_schedule(seeded_db, contract.id, period_no=1, new_due_on=date(2027, month, 1),
                        actor="pytest", reason=f"展期{month}", operator_user_ids=[month])
    seeded_db.commit()

    def history():
        rows = seeded_client.get("/api/installments", headers=headers).json()["items"][0]["operation_operators"]
        return [r for r in rows if r["operation_key"].startswith("EXTEND:")]

    first, second = history()
    assert first["operator_user_ids"] == [1] and second["operator_user_ids"] == [2]
    assert first["old_due_on"] == TODAY.isoformat()
    assert first["new_due_on"] == second["old_due_on"] == "2027-01-01"
    assert second["new_due_on"] == "2027-02-01"
    assert [first["note"], second["note"]] == ["展期1", "展期2"]
    # 模拟旧版本仅保留最后一次操作人，仍应能读到每次展期。
    actions = seeded_db.scalars(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_id == contract.inst_no,
        BusinessOperationOperator.operation_key.like("EXTEND:%")).order_by(BusinessOperationOperator.id)).all()
    seeded_db.delete(actions[0])
    actions[1].operation_key = "EXTEND:1"
    seeded_db.commit()
    old, latest = history()
    assert old["historical_action"] and not old["operator_user_ids"] and old["note"] == "展期1"
    assert latest["operator_user_ids"] == [2] and latest["note"] == "展期2"


@pytest.mark.parametrize("action", ["payments", "settle-early"])
def test_future_payment_rejected_without_cashflow(seeded_db, seeded_client, headers, action):
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.commit()
    data = {"paid_on": (date.today() + timedelta(days=1)).isoformat(), "pool_id": 2}
    if action == "payments":
        data["amount"] = "100"
    response = seeded_client.post(f"/api/installments/{item.id}/{action}", json=data,
                                  headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 422 and "今天" in response.text
    seeded_db.refresh(item)
    assert item.paid_amount == 0 and item.status == "PENDING"
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_id == item.inst_no))


@pytest.mark.parametrize("recovery", [False, True])
def test_settlement_uses_latest_valid_receipt_after_backfill(seeded_db, seeded_client, headers, recovery):
    today = date.today()
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100",
                     first_due_on=today - timedelta(days=8))
    if recovery:
        from app.business.installments.dispositions.default import mark_default
        mark_default(seeded_db, item.id, actor="pytest", reason="逾期")
    for amount, day in [("40", today), ("60" if recovery else "20", today - timedelta(days=3))]:
        _, period = inst_pay(seeded_db, item.id, amount=amount, paid_on=day, actor="pytest", pool_id=2)
    assert period.received_on == today
    # 旧数据的期次日期可能已被补录覆盖，结清仍需核对真实流水。
    period.received_on = today - timedelta(days=3)
    seeded_db.commit()

    def settle(day):
        return seeded_client.post(f"/api/installments/{item.id}/settle-early",
                                  headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"paid_on": day.isoformat(), "confirm_recovery": recovery,
                                        "pool_id": None if recovery else 2})

    early = settle(today - timedelta(days=1))
    assert early.status_code == 422 and "最后收款日期" in early.text
    assert settle(today + timedelta(days=1)).status_code == 422
    valid = settle(today)
    assert valid.status_code == 200 and valid.json()["status"] == "SETTLED"


@pytest.mark.parametrize("action", ["payments", "schedules/2/waive", "schedules/2/extend", "default", "recover"])
def test_reversed_payment_blocks_unreconciled_contract_actions(seeded_db, seeded_client, headers, action):
    """旧冲销与合约实收不符时，拒绝普通收款、减免、延期、违约和回收，不改变账款和库存。"""
    from integration.shared.historical_reversal import historical_reversal
    from integration.shared.installment_service_data import _account, _buy
    from app.domain.trade_models.installment import Installment, InstallmentDisposition
    from app.domain.trade_models.order import Order

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "unreconciled-actions").id)
    _buy(db, order.id, "70")
    db.commit()
    today = date.today()
    sold = client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "100", "periods": 2, "per_period": "50",
        "paid_on": TODAY.isoformat(), "first_due_on": TODAY.isoformat(),
    })
    assert sold.status_code == 201, sold.text
    item = db.get(Installment, sold.json()["id"])
    inst_pay(db, item.id, period_no=1, amount="50", pool_id=1, paid_on=today, actor="pytest")
    original = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no))
    historical_reversal(db, original.id, reversed_on=today, actor="pytest", reason="历史冲销")
    db.commit()

    def snapshot():
        db.expire_all()
        periods = db.execute(select(
            InstallmentSchedule.due_on, InstallmentSchedule.received_amount, InstallmentSchedule.waived_amount,
            InstallmentSchedule.status,
        ).where(InstallmentSchedule.installment_id == item.id).order_by(InstallmentSchedule.period_no)).all()
        return (item.status, item.paid_amount, item.waived_amount, item.bad_debt_amount, periods,
                set(db.scalars(select(Cashflow.id))), set(db.scalars(select(Order.id))))

    before = snapshot()
    payload = {
        "payments": {"amount": "50", "period_no": 2, "pool_id": 1, "paid_on": today.isoformat()},
        "schedules/2/waive": {"amount": "50", "waived_on": today.isoformat(), "reason": "协商"},
        "schedules/2/extend": {"new_due_on": (today + timedelta(days=10)).isoformat(), "reason": "协商"},
        "default": {"reason": "逾期违约"},
        "recover": {"occurred_on": today.isoformat(), "recovery_cost": "30", "note": "登记回收"},
    }[action]
    response = client.post(f"/api/installments/{item.id}/{action}", json=payload,
                           headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 422 and "有效资金流水" in response.text, response.text
    assert snapshot() == before
    assert not db.scalar(select(InstallmentDisposition.id).where(InstallmentDisposition.installment_id == item.id))


@pytest.mark.parametrize("case", ["short", "missing", "waiver", "wrong_period", "reversed", "confirmation", "deliver"])
def test_settlement_and_delivery_reconcile_before_posting(seeded_db, seeded_client, headers, case):
    """结清及交付前核对合约、完整期次与有效实收，异常不能产生收款或交付。"""
    from decimal import Decimal
    from app.business.installments.dispositions.default import mark_default
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.order import OrderEvent

    db = seeded_db
    item = _contract(db, _order(db).id, down_payment="0", periods=2, per_period="50",
                     first_due_on=date.today() - timedelta(days=3))
    first, last = db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no > 0,
    ).order_by(InstallmentSchedule.period_no)).all()
    if case == "short":
        last.due_amount = Decimal("10")
    elif case == "missing":
        db.delete(last)
    elif case == "waiver":
        first.waived_amount = Decimal("10")
    elif case == "wrong_period":
        first.due_amount, last.due_amount = Decimal("40"), Decimal("60")
    else:
        if case == "confirmation":
            mark_default(db, item.id, actor="pytest", reason="逾期")
        for n in ([1] if case == "reversed" else [1, 2]):
            inst_pay(db, item.id, period_no=n, pool_id=1, paid_on=date.today(), amount="50", actor="pytest")
        flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no).order_by(Cashflow.id))
        db.add(Cashflow(flow_no="ZC88888", pool_id=1, occurred_on=date.today(), category="REVERSAL",
                        direction="OUT", amount=flow.amount, source_type="REVERSAL", source_id=flow.flow_no,
                        order_id=item.order_id, created_by="pytest", updated_by="pytest"))
    db.commit()
    original = item.status, item.paid_amount
    flows = select(Cashflow.flow_no).where(Cashflow.source_id == item.inst_no)
    before = set(db.scalars(flows))
    if case == "deliver":
        action, data = "deliver", {"delivered_on": date.today().isoformat(), "note": "凭证"}
    else:
        action = "settle-early"
        data = {"paid_on": date.today().isoformat(), "confirm_recovery": case == "confirmation",
                "pool_id": None if case == "confirmation" else 1}
    response = seeded_client.post(f"/api/installments/{item.id}/{action}", json=data,
                                  headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 422 and "核对" in response.text, response.text
    db.refresh(item)
    assert (item.status, item.paid_amount) == original and item.delivered_on is None
    assert set(db.scalars(flows)) == before
    assert not db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == item.order_id, OrderEvent.event_type == "DELIVER"))
    assert not db.scalar(select(AuditLog.id).where(AuditLog.entity_id == item.inst_no, AuditLog.action == "INSTALLMENT_EARLY_SETTLE"))


@pytest.mark.parametrize("action", ["payments", "recover"])
def test_misaligned_payment_period_blocks_collection_and_recovery(seeded_db, seeded_client, headers, action):
    """合约总额对齐但分笔收款归错期时，不能重复收本期或误判逾期后回收。"""
    from integration.shared.installment_service_data import _account, _buy
    from app.domain.trade_models.installment import Installment, InstallmentDisposition
    from app.domain.trade_models.order import Order

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "misaligned-installment").id)
    _buy(db, order.id, "70")
    db.commit()
    first_due = TODAY + timedelta(days=5)
    result = client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_id": order.id, "principal": "100", "periods": 2, "per_period": "50",
        "paid_on": TODAY.isoformat(), "first_due_on": first_due.isoformat(),
    })
    assert result.status_code == 201, result.text
    item = db.get(Installment, result.json()["id"])
    inst_pay(db, item.id, amount="50", period_no=1, paid_on=TODAY, pool_id=1, actor="pytest")
    first, second = db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no > 0,
    ).order_by(InstallmentSchedule.period_no))
    first.received_amount, second.received_amount = second.received_amount, first.received_amount
    first.received_on, second.received_on = second.received_on, first.received_on
    first.status, second.status = second.status, first.status
    db.commit()
    day = (first_due + timedelta(days=1)).isoformat()
    data = ({"amount": "50", "period_no": 1, "pool_id": 1, "paid_on": day} if action == "payments" else
            {"recovery_cost": "30", "occurred_on": day, "note": "回收"})
    before = set(db.scalars(select(Cashflow.id))), set(db.scalars(select(Order.id)))
    response = client.post(f"/api/installments/{item.id}/{action}", json=data,
                           headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 422 and "期次" in response.text, response.text
    db.rollback()
    assert (first.received_amount, second.received_amount, item.paid_amount, item.bad_debt_amount) == (0, 50, 50, 0)
    assert (set(db.scalars(select(Cashflow.id))), set(db.scalars(select(Order.id)))) == before
    assert not db.scalar(select(InstallmentDisposition.id).where(InstallmentDisposition.installment_id == item.id))


@pytest.mark.parametrize("action,field", [
    ("payments", "period_no"), ("payments", "operator_user_ids"), ("settle-early", "operator_user_ids"),
])
def test_installment_receipt_rejects_coerced_numbers(seeded_db, seeded_client, headers, action, field):
    """收款及提前结清拒绝错误期次或操作人，修正后重复提交只记一笔账。"""
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.commit()
    url = f"/api/installments/{item.id}/{action}"
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    body = {"pool_id": 2, "paid_on": TODAY.isoformat(), "operator_user_ids": [1]}
    if action == "payments":
        body.update(amount="100", period_no=1)
    flows = select(Cashflow).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == item.inst_no)
    for invalid in (True, False, "1", 1.0, 2147483648):
        value = [invalid] if field == "operator_user_ids" else invalid
        rejected = seeded_client.post(url, headers=auth, json={**body, field: value})
        assert rejected.status_code == 422, rejected.text
    seeded_db.refresh(item)
    assert item.paid_amount == 0 and item.status == "PENDING"
    assert seeded_db.scalar(flows) is None
    for _ in range(2):
        saved = seeded_client.post(url, headers=auth, json=body)
        assert saved.status_code == 200, saved.text
    flow, = seeded_db.scalars(flows).all()
    assert flow.amount == 100 and flow.pool_id == 2 and flow.operator_user_ids == [1]


def test_recovery_settlement_requires_boolean_confirmation(seeded_db, seeded_client, headers):
    """追偿收齐后仍须明确确认结清，不因数字或文字结清，不重复生成流水。"""
    from app.business.installments.dispositions.default import mark_default

    today = date.today()
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100",
                     first_due_on=today - timedelta(days=8))
    mark_default(seeded_db, item.id, actor="pytest", reason="逾期")
    inst_pay(seeded_db, item.id, amount="100", paid_on=today, actor="pytest", pool_id=2)
    seeded_db.commit()
    before = item.status
    url = f"/api/installments/{item.id}/settle-early"
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    for invalid in ("yes", "true", 1):
        result = seeded_client.post(url, headers=auth, json={"paid_on": today.isoformat(), "confirm_recovery": invalid})
        assert result.status_code == 422, result.text
    seeded_db.refresh(item)
    assert item.status == before
    for _ in range(2):
        saved = seeded_client.post(url, headers=auth, json={"paid_on": today.isoformat(), "confirm_recovery": True})
        assert saved.status_code == 200 and saved.json()["status"] == "SETTLED"
    assert seeded_db.scalars(select(Cashflow.amount).where(Cashflow.source_id == item.inst_no)).all() == [100]
