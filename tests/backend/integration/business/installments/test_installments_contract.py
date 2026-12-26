"""API-01 不同合约状态下的可用操作、表单校验与版本冲突。"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.installments.dispositions.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.event_processing.events import post_event
from app.domain.enums import InstallmentContractType, InstallmentStatus, ScheduleStatus
from app.domain.trade_models.installment import InstallmentSchedule
from integration.shared.installment_service_data import TODAY, _account, _buy, _contract, _order

PAST = date(2026, 9, 1)


def test_default_reason_follows_form_configuration(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    contract.status = "OVERDUE"
    field = OrderFormField(order_type_code="INSTDEFAULT", field_key="reason", label="违约原因", field_type="TEXT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/default"
    assert seeded_client.post(url, headers=headers, json={}).status_code == 422
    field.required = False
    seeded_db.commit()
    response = seeded_client.post(url, headers=headers, json={})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "DEFAULTED"


@pytest.mark.parametrize(("scope", "action", "payload"), [
    ("INSTWAIVE", "waive", {"amount": "10", "waived_on": "2026-10-13"}),
    ("INSTEXTEND", "extend", {"new_due_on": "2099-01-01"}),
])
def test_schedule_reason_follows_form_configuration(seeded_db, seeded_client, headers, scope, action, payload):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    field = OrderFormField(order_type_code=scope, field_key="reason", label="原因", field_type="TEXT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/schedules/1/{action}"
    assert seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload).status_code == 422
    field.required = False
    seeded_db.commit()
    response = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert response.status_code == 200, response.text


def test_disposition_and_recovery_limit_actions():
    from app.business.installments.action_availability import available_installment_actions, available_schedule_actions

    assert set(available_installment_actions("OVERDUE", ["RECOVER"])) == {"pay", "cancel", "settle_early", "default"}
    assert available_installment_actions("DEFAULTED", ["RECOVER", "RESELL"]) == ["pay"]
    assert available_installment_actions("DEFAULTED", [], fully_collected=True) == ["settle_early"]
    for status in (ScheduleStatus.PAID, ScheduleStatus.WAIVED):
        row = InstallmentSchedule(status=status.value, due_amount=Decimal("100"),
                                  received_amount=Decimal("0"), waived_amount=Decimal("0"))
        assert not available_schedule_actions(row, None)
    row.status = ScheduleStatus.PENDING.value
    row.waived_amount = row.due_amount
    assert not available_schedule_actions(row, None)


def test_schedule_endpoints_return_consistent_available_actions(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "schedule-actions-consistency")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    response = seeded_client.get(f"/api/installments/{contract.id}/schedules", headers=headers)
    assert response.status_code == 200
    schedule = next(item for item in response.json() if item["period_no"] == 1)
    assert set(schedule["available_actions"]) == {"waive", "extend"}
    result = seeded_client.post(f"/api/installments/{contract.id}/schedules/1/extend", headers={**headers, "Idempotency-Key": "extend-actions"}, json={"new_due_on": "2026-12-12", "reason": "客户申请"})
    assert result.status_code == 200, result.text
    assert set(result.json()["available_actions"]) == {"waive", "extend"}
    result = seeded_client.post(f"/api/installments/{contract.id}/schedules/1/waive", headers={**headers, "Idempotency-Key": "waive-actions"}, json={"amount": "10", "waived_on": "2026-10-13", "reason": "客户申请"})
    assert result.status_code == 200, result.text
    assert set(result.json()["available_actions"]) == {"waive", "extend"}
    listing = seeded_client.get("/api/installments", headers=headers).json()["items"]
    payment = next(item["next_payment"] for item in listing if item["id"] == contract.id)
    assert payment["due_on"] == "2026-12-12"
    assert Decimal(payment["remaining_amount"]) == Decimal("190")
    inst_cancel(seeded_db, contract.id, cancelled_on=date(2026, 10, 13), actor="pytest", reason="取消交易", refund_amount=Decimal("0"), refund_pool_id=None)
    response = seeded_client.get(f"/api/installments/{contract.id}/schedules", headers=headers)
    assert all(not row["available_actions"] for row in response.json())


def test_schedule_actions_exclude_zero_and_partially_received_periods(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "schedule-actions-receipts")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(
        seeded_db, order.id, contract_type="STOCK_SALE", principal="400",
        down_payment="0", periods=2, per_period="200", first_due_on=TODAY,
    )
    inst_pay(seeded_db, contract.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest")
    response = seeded_client.get(f"/api/installments/{contract.id}/schedules", headers=headers)
    assert response.status_code == 200
    schedules = {row["period_no"]: row for row in response.json()}
    assert [Decimal(schedules[i]["remaining_amount"]) for i in (0, 1, 2)] == [0, 150, 200]
    assert schedules[0]["available_actions"] == []  # 零首付无剩余应收
    assert schedules[1]["available_actions"] == []  # 已部分收款不能减免或展期
    assert set(schedules[2]["available_actions"]) == {"waive", "extend"}
    listing = seeded_client.get("/api/installments", headers=headers).json()["items"]
    listed = next(item for item in listing if item["id"] == contract.id)
    assert listed["next_payment"]["period_no"] == 1
    assert listed["next_payment"]["due_on"] == TODAY.isoformat()
    assert Decimal(listed["next_payment"]["remaining_amount"]) == Decimal("150")
    assert {item["period_no"]: item["available_actions"] for item in listed["schedules"]} == {
        period: row["available_actions"] for period, row in schedules.items()
    }
    for period in (0, 1):
        result = seeded_client.post(
            f"/api/installments/{contract.id}/schedules/{period}/extend",
            headers={**headers, "Idempotency-Key": f"extend-invalid-{period}"}, json={"new_due_on": "2027-12-31", "reason": "客户申请"},
        )
        assert result.status_code == 422, result.text


def test_installment_actions_by_status(seeded_client, seeded_db, headers):
    account = _account(seeded_db, "avail-actions-account")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, amount="800")
    contract = _contract(
        seeded_db, order.id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal="1000", down_payment="100", periods=1,
        per_period="900", first_due_on=date.today() + timedelta(days=1),
    )

    expected = {
        "PENDING": {"pay", "cancel", "settle_early"},
        "ACTIVE": {"pay", "cancel", "settle_early"},
        "OVERDUE": {"pay", "cancel", "settle_early", "default", "recover"},
        "DEFAULTED": {"pay", "recover"},
        "SETTLED": {"deliver"},
        "DELIVERED": set(),
        "CLOSED": set(),
        "CANCELLED": set(),
    }
    assert set(expected) == {status.value for status in InstallmentStatus}
    period = seeded_db.scalar(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == contract.id, InstallmentSchedule.period_no == 1,
    ))
    for status, actions in expected.items():
        contract.status = status
        period.due_on = date.today() + timedelta(days=-1 if status in {"OVERDUE", "DEFAULTED"} else 1)
        seeded_db.flush()
        response = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers)
        assert response.status_code == 200, response.text
        row, = response.json()["items"]
        assert set(row["available_actions"]) == actions, status
        if status == "PENDING":
            down = next(item for item in row["schedules"] if item["period_no"] == 0)
            assert set(down["available_actions"]) == {"waive", "extend"}


@pytest.mark.parametrize("terminal", ["CANCELLED", "CLOSED"])
def test_terminal_installments_block_schedule_changes(seeded_client, seeded_db, headers, terminal):
    from app.business.installments.dispositions.recovery import recover_account

    account = _account(seeded_db, "cancelled-schedule-actions")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200", first_due_on=PAST)
    if terminal == "CANCELLED":
        response = seeded_client.post(
            f"/api/installments/{contract.id}/cancel",
            json={"cancelled_on": TODAY.isoformat(), "reason": "测试取消", "refund_amount": "0"},
            headers={**headers, "Idempotency-Key": "cancel-endpoint"},
        )
        assert response.status_code == 200, response.text
        # 路由接线与落库双重断言：接口即便返回 200 但 no-op 也必须判红。
        payload = response.json()
        assert payload["installment"]["status"] == InstallmentStatus.CANCELLED.value
        # HS + 已绑账号 + INSTALLMENT 走 CANCEL_SELL：订单回退 ACTIVE 可继续登记事件，
        # 而非终态 CANCELLED（与同文件 inst_cancel 用例的状态断言一致）。
        assert payload["order_status"] == "ACTIVE"
        assert "cancel_event_ids" not in payload
        assert "reversed_amount" not in payload
        seeded_db.refresh(contract)
        assert contract.status == InstallmentStatus.CANCELLED.value
    else:
        contract.status = "OVERDUE"
        seeded_db.flush()
        recover_account(seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="违约回收", recovery_cost=0)
    seeded_db.refresh(contract)
    assert contract.status == terminal
    original_due = seeded_db.scalar(select(InstallmentSchedule.due_on).where(
        InstallmentSchedule.installment_id == contract.id, InstallmentSchedule.period_no == 1,
    ))
    row = next(row for row in seeded_client.get("/api/installments", headers=headers).json()["items"] if row["id"] == contract.id)
    assert all(not schedule["available_actions"] for schedule in row["schedules"])
    base = f"/api/installments/{contract.id}/schedules/1"
    waive = seeded_client.post(f"{base}/waive", headers={**headers, "Idempotency-Key": "waive-closed"}, json={"amount": "10", "waived_on": "2026-10-13", "reason": "减免"})
    extend = seeded_client.post(f"{base}/extend", headers={**headers, "Idempotency-Key": "extend-closed"}, json={"new_due_on": "2026-12-12", "reason": "展期"})
    assert waive.status_code == 422, waive.text
    assert extend.status_code == 422, extend.text
    seeded_db.refresh(contract)
    assert contract.waived_amount == 0
    assert contract.bad_debt_amount == (200 if terminal == "CLOSED" else 0)
    assert seeded_db.scalar(select(InstallmentSchedule.due_on).where(
        InstallmentSchedule.installment_id == contract.id, InstallmentSchedule.period_no == 1,
    )) == original_due


def test_installment_must_use_contract_and_cannot_return_after_delivery(seeded_db, seeded_client, headers):
    from uuid import uuid4
    stock = _account(seeded_db, "installment-event-only")
    order = _order(seeded_db, order_type="HS", account_id=stock.id)
    _buy(seeded_db, order.id, "100")
    seeded_db.commit()
    url = f"/api/orders/{order.id}/events"
    response = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "SELL", "sale_mode": "INSTALLMENT", "amount": "200", "occurred_on": TODAY.isoformat(),
    })
    assert response.status_code in (400, 422) and "分期" in response.text
    sale, _ = post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT",
                         amount=Decimal("200"), occurred_on=TODAY, actor="pytest")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="200")
    contract.status, order.status = "DELIVERED", "COMPLETED"
    seeded_db.commit()
    response = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "0", "occurred_on": TODAY.isoformat(), "reason": "取消",
        "offset_event_id": sale.id, "finalize_sale_cancel": True,
    })
    assert response.status_code in (400, 409, 422) and "分期" in response.text
    seeded_db.refresh(stock)
    assert stock.status == "SOLD"


def test_new_installment_respects_locked_sale_participant(seeded_db, monkeypatch):
    from app.domain.payroll import PayrollOrderLock
    from app.domain.trade_models.cashflow import OrderProfitAllocation
    from app.business.installments.creation import create
    stock = _account(seeded_db, "locked-stock")
    order = _order(seeded_db, order_type="HS", account_id=stock.id)
    _buy(seeded_db, order.id, "100")
    participant = OrderProfitAllocation(order_id=order.id, user_id=1, role="OWNER",
                                        allocation_type="SELL", allocation_rate=Decimal("60"))
    seeded_db.add_all([participant, PayrollOrderLock(order_id=order.id, month=TODAY, snapshot={"amounts": {"1": "60"}},
                                                     created_by="pytest", updated_by="pytest")])
    seeded_db.flush()
    monkeypatch.setattr(create, "user_id_for_actor", lambda *_: 2)
    _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="200")
    seeded_db.refresh(participant)
    assert participant.user_id == 1


@pytest.mark.parametrize("action", ["schedules/1/waive", "schedules/1/extend", "recover", "default"])
def test_installment_action_rejects_stale_snapshot_and_accepts_refresh(seeded_db, seeded_client, headers, action):
    from uuid import uuid4

    db = seeded_db
    today = date.today()
    due = today - timedelta(days=5)
    account = _account(db, "stale-action")
    order = _order(db, order_type="HS", account_id=account.id, trade_date=due - timedelta(days=3))
    _buy(db, order.id, "70")
    post_event(db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("100"),
               occurred_on=due - timedelta(days=2), actor="pytest")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=due)
    db.commit()

    def snapshot():
        return seeded_client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"][0]

    def submit(revision, data, key):
        return seeded_client.post(f"/api/installments/{item.id}/{action}",
                                  json={**data, "expected_revision": revision},
                                  headers={**headers, "Idempotency-Key": key})

    old = snapshot()["revision"]
    data = {
        "schedules/1/waive": {"amount": "30", "waived_on": today.isoformat(), "reason": "协商减免"},
        "schedules/1/extend": {"new_due_on": (today + timedelta(days=7)).isoformat(), "reason": "申请延期"},
        "recover": {"recovery_cost": "30", "occurred_on": today.isoformat(), "note": "回收"},
        "default": {"reason": "长期失联"},
    }[action]
    if action.startswith("schedules"):
        first = dict(data)
        if action.endswith("extend"):
            first["new_due_on"] = (due + timedelta(days=1)).isoformat()
        result = submit(old, first, uuid4().hex)
        assert result.status_code == 200, result.text
    else:
        inst_pay(db, item.id, amount="40", paid_on=today, pool_id=1, actor="pytest")
        db.commit()
    current = snapshot()
    stale = submit(old, data, uuid4().hex)
    assert stale.status_code == 409 and "VERSION_CONFLICT" in stale.text, stale.text
    if "reason" in data:
        # 合约已变化时，应先刷新再填写表单，不能引导用户继续操作旧版本。
        missing_reason = submit(old, {**data, "reason": None}, uuid4().hex)
        assert missing_reason.status_code == 409 and "VERSION_CONFLICT" in missing_reason.text
    assert snapshot()["revision"] == current["revision"]
    db.expire_all()
    assert item.bad_debt_amount == 0
    key = uuid4().hex
    accepted = submit(current["revision"], data, key)
    assert accepted.status_code == 200, accepted.text
    if action != "default":
        replay = submit(current["revision"], data, key)
        assert replay.status_code == 200 and replay.json() == accepted.json()
    db.expire_all()
    if action == "recover":
        assert item.bad_debt_amount == 60
    elif action == "default":
        assert item.status == "DEFAULTED"
    elif action.endswith("waive"):
        assert item.waived_amount == 60
    else:
        assert item.first_due_on.isoformat() == data["new_due_on"]


def test_defaulted_contract_without_current_arrears_hides_recovery(seeded_db, seeded_client, headers):
    db = seeded_db
    today = date.today()
    item = _contract(db, _order(db).id, down_payment="0", periods=2, per_period="50",
                     first_due_on=today - timedelta(days=2))
    item.status = "DEFAULTED"
    db.flush()
    inst_pay(db, item.id, amount="50", paid_on=today, pool_id=1, actor="pytest")
    db.commit()
    row, = seeded_client.get("/api/installments", headers=headers, params={"order_id": item.order_id}).json()["items"]
    assert row["status"] == "DEFAULTED" and not row["is_overdue"]
    assert "recover" not in row["available_actions"] and "pay" in row["available_actions"]


def test_stale_overdue_flag_cannot_enable_default(seeded_db, seeded_client, headers):
    db = seeded_db
    item = _contract(db, _order(db).id, down_payment="0", periods=1, per_period="100", first_due_on=date.today())
    item.status = "OVERDUE"
    db.commit()
    row, = seeded_client.get("/api/installments", headers=headers, params={"order_id": item.order_id}).json()["items"]
    assert row["display_status"] == "ACTIVE" and "default" not in row["available_actions"]
    result = seeded_client.post(f"/api/installments/{item.id}/default", headers=headers,
                                json={"reason": "失联", "expected_revision": row["revision"]})
    assert result.status_code == 422 and "逾期" in result.text
    db.expire_all()
    assert item.status != "DEFAULTED"
