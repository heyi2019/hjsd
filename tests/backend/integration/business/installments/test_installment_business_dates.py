"""API-01 收款、减免、回收再售与交付的业务日期边界。"""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.installments.dispositions.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.event_processing.events import post_event
from app.domain.trade_models.cashflow import Cashflow
from integration.shared.installment_service_data import TODAY, _account, _buy, _contract, _order

PAST = date(2026, 9, 1)


def test_termination_cannot_precede_payments(seeded_db):
    from app.core.errors import Validation
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id)
    inst_pay(seeded_db, contract.id, pool_id=1, amount="100", paid_on=TODAY, period_no=0, actor="pytest")
    with pytest.raises(Validation, match="早于"):
        inst_cancel(seeded_db, contract.id, cancelled_on=TODAY - timedelta(days=1), actor="pytest",
                    reason="终止", refund_amount=Decimal("50"), refund_pool_id=1)


def test_recovered_resale_return_and_resell_tracks_current_sale(seeded_db):
    from app.business.installments.dispositions.recovery import recover_account
    from app.domain.trade_models.installment import InstallmentDisposition
    stock = _account(seeded_db, "second-recovery")
    order = _order(seeded_db, order_type="HS", account_id=stock.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="200", first_due_on=PAST)
    contract.status = "OVERDUE"
    seeded_db.flush()
    recover_account(seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=50)
    rows = select(InstallmentDisposition).where(InstallmentDisposition.installment_id == contract.id)
    child_id = seeded_db.scalar(rows).related_order_id
    from app.business.orders.editing.mutations import update_order
    yesterday = TODAY - timedelta(days=1)
    update_order(seeded_db, order.id, trade_date=yesterday, actor="pytest")
    child = seeded_db.get(type(order), child_id)
    assert child.trade_date == seeded_db.scalar(rows).occurred_on == yesterday
    update_order(seeded_db, child_id, trade_date=TODAY, actor="pytest")
    assert seeded_db.scalar(rows).occurred_on == TODAY
    resale = rows.where(InstallmentDisposition.action == "RESELL")
    sale, _ = post_event(seeded_db, child_id, event_type="SELL", pool_id=1, amount="90", occurred_on=TODAY, actor="pytest")
    assert seeded_db.scalar(resale).occurred_on == TODAY
    post_event(seeded_db, child_id, event_type="CANCEL", amount="90", offset_event_id=sale.id,
               occurred_on=TODAY, reason="回库", actor="pytest")
    assert seeded_db.scalar(resale) is None
    later = TODAY + timedelta(days=2)
    post_event(seeded_db, child_id, event_type="SELL", pool_id=1, amount="80", occurred_on=later, actor="pytest")
    assert seeded_db.scalars(resale).one().occurred_on == later


@pytest.mark.parametrize("action", ["payments", "settle-early", "cancel", "order-cancel"])
def test_resold_installment_rejects_pre_sale_payment_and_future_refund(seeded_db, seeded_client, headers, action):
    from uuid import uuid4

    db = seeded_db
    order = _order(db, order_type="HS", account_id=_account(db, f"sale-date-{action}").id)
    _buy(db, order.id, "70")

    def sell(day):
        post_event(db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("100"),
                   occurred_on=day, actor="pytest")
        return _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                         per_period="100", first_due_on=day + timedelta(days=30))

    first = sell(TODAY)
    inst_cancel(db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消",
                refund_amount=Decimal("0"), refund_pool_id=None)
    sold = TODAY + timedelta(days=2)
    item = sell(sold)
    cancelling = action in ("cancel", "order-cancel")
    if cancelling:
        inst_pay(db, item.id, amount="40", pool_id=1, paid_on=sold, actor="pytest")
    db.commit()

    def submit(day):
        data = {"pool_id": 1, "paid_on": day.isoformat()}
        if cancelling:
            data = {"cancelled_on": day.isoformat(), "reason": "退款", "refund_amount": "40", "refund_pool_id": 1}
        elif action == "payments":
            data["amount"] = "100"
        return seeded_client.post(f"/api/installments/{item.id}/{action}", json=data,
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    rejected = submit(date.today() + timedelta(days=1) if cancelling else sold - timedelta(days=1))
    assert rejected.status_code == 422 and ("今天" if cancelling else "售出日期") in rejected.text
    db.refresh(item)
    db.refresh(order)
    assert order.status == "INSTALLMENT" and item.paid_amount == (40 if cancelling else 0)
    assert not db.scalar(select(Cashflow.id).where(Cashflow.source_id == item.inst_no,
                                                  Cashflow.category == ("REFUND" if cancelling else "INSTALLMENT_PAYMENT")))
    accepted = submit(sold)
    assert accepted.status_code == 200, accepted.text


@pytest.mark.parametrize("method", ["payment", "waiver", "recovery"])
def test_delivery_date_follows_actual_settlement_and_today(seeded_db, seeded_client, headers, method):
    from uuid import uuid4
    from app.business.installments.dispositions.default import mark_default
    from app.business.installments.repayments.settlement import settle_early
    from app.business.installments.repayments.waive import waive_schedule

    db = seeded_db
    order = _order(db, order_type="HS", account_id=_account(db, f"delivery-date-{method}").id)
    _buy(db, order.id, "70")
    post_event(db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("100"),
               occurred_on=TODAY, actor="pytest")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=TODAY)
    settled = date.today()
    if method == "recovery":
        mark_default(db, item.id, actor="pytest", reason="违约")
    if method != "waiver":
        inst_pay(db, item.id, amount="100", pool_id=1,
                 paid_on=settled if method == "payment" else TODAY, actor="pytest")
    if method == "waiver":
        waive_schedule(db, item.id, period_no=1, amount=Decimal("100"), waived_on=settled, reason="减免", actor="pytest")
    if method == "recovery":
        settle_early(db, item.id, paid_on=settled, confirm_recovery=True, actor="pytest")
    db.commit()

    def deliver(day):
        return seeded_client.post(f"/api/installments/{item.id}/deliver",
                                  headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"delivered_on": day.isoformat(), "note": "已换绑"})

    for delta in (-1, 1):
        response = deliver(settled + timedelta(days=delta))
        assert response.status_code == 422 and "交付日期" in response.text
        db.refresh(item)
        assert item.status == "SETTLED" and item.delivered_on is None
    assert deliver(settled).status_code == 200


@pytest.mark.parametrize("action,invalid", [
    ("waive", "before_sale"), ("waive", "future"),
    ("recover", "before_due"), ("recover", "due_day"),
    ("recover", "before_sale"), ("recover", "before_payment"), ("recover", "future"),
])
def test_waiver_and_recovery_date_limits_preserve_contract_and_stock(seeded_db, seeded_client, headers, action, invalid):
    from uuid import uuid4
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.account import Account

    db = seeded_db
    today = date.today()
    sold = today - timedelta(days=8)
    account = _account(db, f"date-{action}-{invalid}")
    order = _order(db, order_type="HS", account_id=account.id, trade_date=sold - timedelta(days=1))
    _buy(db, order.id, "70")
    post_event(db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("100"),
               occurred_on=sold, actor="pytest")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=sold + timedelta(days=2))
    if invalid == "before_payment":
        inst_pay(db, item.id, amount="40", paid_on=today, pool_id=1, actor="pytest")
    db.commit()
    original = item.status, order.status, account.status
    orders = set(db.scalars(select(Order.id)))
    accounts = set(db.scalars(select(Account.id)))

    def submit(day):
        if action == "waive":
            path = "schedules/1/waive"
            data = {"amount": "100", "waived_on": day.isoformat(), "reason": "协商减免"}
        else:
            path = "recover"
            data = {"recovery_cost": "30", "occurred_on": day.isoformat(), "note": "回收"}
        return seeded_client.post(f"/api/installments/{item.id}/{path}", json=data,
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    day, reason = {
        "before_sale": (sold - timedelta(days=1), "售出日期"),
        "before_due": (sold + timedelta(days=1), "逾期未收"),
        "due_day": (sold + timedelta(days=2), "逾期未收"),
        "before_payment": (today - timedelta(days=1), "最后收款日期"),
        "future": (today + timedelta(days=1), "今天"),
    }[invalid]
    rejected = submit(day)
    assert rejected.status_code == 422 and reason in rejected.text
    db.expire_all()
    assert (item.status, order.status, account.status) == original
    assert item.waived_amount == item.bad_debt_amount == 0
    assert set(db.scalars(select(Order.id))) == orders
    assert set(db.scalars(select(Account.id))) == accounts
    accepted = submit(sold if action == "waive" else today)
    assert accepted.status_code == 200, accepted.text
    db.expire_all()
    if action == "waive":
        assert item.status == "SETTLED" and item.waived_amount == 100
    else:
        assert item.status == "CLOSED" and item.bad_debt_amount == (60 if invalid == "before_payment" else 100)
        assert db.get(Order, accepted.json()["related_order_id"]).trade_date == today


@pytest.mark.parametrize("action", ["recover", "settle-early", "cancel"])
def test_installment_closure_cannot_predate_latest_waiver(seeded_db, seeded_client, headers, action):
    from uuid import uuid4

    db = seeded_db
    today = date.today()
    order = _order(db, order_type="HS", account_id=_account(db, "waiver-close").id)
    _buy(db, order.id, "70")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=today - timedelta(days=5))
    db.commit()

    def submit(path, **values):
        row, = seeded_client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"]
        return seeded_client.post(f"/api/installments/{item.id}/{path}",
                                  headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={**values, "expected_revision": row["revision"]})

    for day in (today, today - timedelta(days=2)):
        result = submit("schedules/1/waive", amount="15", waived_on=day.isoformat(), reason="减免")
        assert result.status_code == 200, result.text
    field, data, status = {
        "recover": ("occurred_on", {"note": "回收", "recovery_cost": "20"}, "CLOSED"),
        "settle-early": ("paid_on", {"pool_id": 1}, "SETTLED"),
        "cancel": ("cancelled_on", {"reason": "终止", "refund_amount": "0"}, "CANCELLED"),
    }[action]
    rejected = submit(action, **data, **{field: (today - timedelta(days=1)).isoformat()})
    assert rejected.status_code == 422 and "最后减免日期" in rejected.text, rejected.text
    db.expire_all()
    assert item.waived_amount == 30 and item.bad_debt_amount == item.paid_amount == 0
    accepted = submit(action, **data, **{field: today.isoformat()})
    assert accepted.status_code == 200, accepted.text
    db.expire_all()
    assert item.status == status


def test_reopened_contract_can_deliver_after_backdated_repayment(seeded_db, seeded_client, headers):
    """更正重开后普通收齐按新业务日交付，旧结清和减免仍按原业务日展示。"""
    from uuid import uuid4

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "backdate-after-reopen").id)
    _buy(db, order.id, "70")
    db.commit()

    def day(n):
        return (date.today() - timedelta(days=n)).isoformat()

    def post(path, **data):
        response = client.post(f"/api/installments/{path}", json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert response.status_code in (200, 201), response.text
        return response.json()

    contract = post("stock-sale", order_id=order.id, principal="100", periods=1, per_period="100",
                    first_due_on=day(8), paid_on=day(9))
    path = str(contract["id"]) + "/"
    post(path + "schedules/1/waive", amount="10", waived_on=day(7), reason="协商")
    post(path + "settle-early", paid_on=day(2), pool_id=1)
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == contract["inst_no"]))
    db.commit()
    edit = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "40", "expected": {"amount": "90.00"}}],
    })
    assert edit.status_code == 200, edit.text
    db.refresh(flow)
    stamp = flow.created_at.time().isoformat()
    corrected = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "occurred_at": f"{day(6)}T10:00:00",
                                      "expected": {"occurred_at": f"{day(2)}T{stamp}"}}],
    })
    assert corrected.status_code == 200, corrected.text
    post(path + "payments", paid_on=day(5), pool_id=1, amount="50")
    assert post(path + "deliver", delivered_on=day(4), note="换绑证明")["status"] == "DELIVERED"
    detail = client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    rows = {r["action"]: r for r in detail["detail_view"]["execution_rows"] if r["category"] == "INSTALLMENT"}
    assert rows["分期减免"]["occurred_at"][:10] == day(7)
    assert rows["提前结清（历史）"]["occurred_at"][:10] == day(2)


def test_profit_change_recovery_audits_both_orders(seeded_db):
    """分期回收一次在原单记估值收入、在新单记入库成本，关联同一回收事件。"""
    from app.business.installments.dispositions.recovery import recover_account
    from app.domain.foundation import AuditLog
    stock = _account(seeded_db, "profit-history")
    order = _order(seeded_db, order_type="HS", account_id=stock.id)
    _buy(seeded_db, order.id, "100")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0",
                         periods=1, per_period="200", first_due_on=PAST)
    contract.status = "OVERDUE"
    seeded_db.commit()
    recover_account(seeded_db, contract.id, occurred_on=TODAY, actor="pytest", note="回收", recovery_cost=50)
    seeded_db.commit()
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "ORDER_PROFIT_CHANGE",
                                                   AuditLog.reason.contains("分期回收"))).all()
    assert len(logs) == 2
    assert len({log.reason for log in logs}) == 1
    assert {log.entity_id == order.order_no: Decimal(log.after_json["profit"]) - Decimal(log.before_json["profit"])
            for log in logs} == {True: Decimal(50), False: Decimal(-50)}
