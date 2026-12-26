"""API-01 installments 顶层集成契约：取消分摊/流水归属/负责人范围/末期取整/端点（ACC-01）。

按 class 拆分后的保留文件：仅含模块级 test 函数与共享 helper。
"""

from __future__ import annotations

from integration.shared.installment_service_data import _account, _order, _buy, _contract

from datetime import date, timedelta
from decimal import Decimal
import pytest
from sqlalchemy import select

from app.domain.enums import (
    AccountStatus,
    InstallmentContractType,
    InstallmentStatus,
    ScheduleStatus)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable
from app.business.installments import queries as inst_queries
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 12)
PAST = date(2026, 9, 1)


@pytest.mark.parametrize("scope,action", [("INSTPAY", "payments"), ("INSTSETTLE", "settle-early")])
@pytest.mark.parametrize("active", [True, False])
def test_installment_receipts_require_pool_even_if_configured_optional(seeded_db, seeded_client, headers, scope, action, active):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add(OrderFormField(order_type_code=scope, field_key="pool_id", label="收款账户", field_type="SELECT",
                                 required=False, is_active=active, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    payload = {"paid_on": TODAY.isoformat()}
    if action == "payments":
        payload["amount"] = "20"
    for data in (payload, {**payload, "pool_id": None}):
        response = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)
        assert response.status_code == 422 and "pool_id" in response.text, response.text
    assert seeded_client.post(f"{url}/payments/pending/1/link", headers=headers, json={"pool_id": 2}).status_code == 404
    assert seeded_client.delete(f"{url}/payments/pending/1", headers=headers).status_code == 404
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_id == contract.inst_no)) is None
    seeded_db.refresh(contract)
    assert contract.paid_amount == 0
    result = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "pool_id": 2})
    assert result.status_code == 200, result.text
    assert "pending_payment" not in result.text and "settlement_pending" not in result.text
    assert seeded_db.scalar(select(Cashflow.pool_id).where(Cashflow.source_id == contract.inst_no)) == 2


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


@pytest.mark.parametrize(("scope", "action"), [("INSTCANCEL", "cancel"), ("INVCANCEL", "order-cancel")])
def test_cancellation_reason_follows_form_configuration(seeded_db, seeded_client, headers, scope, action):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    field = OrderFormField(order_type_code=scope, field_key="reason", label="取消原因", field_type="TEXT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    response = seeded_client.post(f"/api/installments/{contract.id}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"cancelled_on": TODAY.isoformat(), "refund_amount": "0"})
    assert response.status_code == 200, response.text
    assert response.json()["installment"]["status"] == "CANCELLED"


@pytest.mark.parametrize(("scope", "action"), [("INSTCANCEL", "cancel"), ("INVCANCEL", "order-cancel")])
def test_cancellation_requires_complete_refund_before_posting(seeded_db, seeded_client, headers, scope, action):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add_all([OrderFormField(order_type_code=scope, field_key=key, label=label, field_type=kind, required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest") for key, label, kind in [("refund_amount", "退款金额", "NUMBER"), ("refund_pool_id", "退款账户", "SELECT")]])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    request_headers = {**headers, "Idempotency-Key": uuid4().hex}
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "客户取消"}
    for fields in ({}, {"refund_amount": None}, {"refund_amount": "30"}, {"refund_amount": "51", "refund_pool_id": 2}):
        result = seeded_client.post(f"{url}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={**payload, **fields})
        assert result.status_code == 422, result.text
        seeded_db.refresh(contract)
        assert contract.status != "CANCELLED" and contract.paid_amount == 50
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)) is None
    assert seeded_client.delete(f"{url}/cancellations/pending/1", headers=headers).status_code == 404
    assert seeded_client.post(f"{url}/cancellations/pending/1/complete", headers=headers, json={"refund_amount": "0"}).status_code == 404
    detail = seeded_client.get(f"/api/orders/{contract.order_id}", headers=headers).json()
    assert detail["installment_cancel_target"] is not None
    for _ in range(2):
        completed = seeded_client.post(f"{url}/{action}", headers=request_headers,
                                       json={**payload, "refund_amount": "30", "refund_pool_id": 2})
        assert completed.status_code == 200, completed.text
        assert completed.json()["installment"]["status"] == "CANCELLED"
        assert "pending_cancellation" not in completed.text
    flows = seeded_db.execute(select(Cashflow.amount).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)).all()
    assert flows == [(Decimal("30"),)]


def test_zero_refund_terminates_without_creating_cashflow(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    field = OrderFormField(order_type_code="INSTCANCEL", field_key="refund_pool_id", label="退款账户", field_type="SELECT", required=True, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    payload = {"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "0"}
    rejected = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert rejected.status_code == 422, rejected.text
    seeded_db.refresh(contract)
    assert contract.status != "CANCELLED"
    field.required = False
    seeded_db.commit()
    direct = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert direct.status_code == 200, direct.text
    actions = seeded_client.get("/api/installments", headers=headers).json()["items"][0]["operation_operators"]
    assert [op["operation_key"] for op in actions].count("CANCEL") == 1
    assert not any("PENDING" in op["operation_key"] for op in actions)
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "REFUND", Cashflow.source_id == contract.inst_no)) is None


def test_cancellation_requires_fields_triggered_by_refund_account(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("50"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add_all([
        OrderFormField(order_type_code="INSTCANCEL", field_key="refund_pool_id", label="退款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, created_by="pytest", updated_by="pytest"),
        OrderFormField(order_type_code="INSTCANCEL", field_key="receipt", label="退款凭据", field_type="TEXT", required=False, required_when={"field": "refund_pool_id", "op": "filled"}, is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}"
    data = {"cancelled_on": TODAY.isoformat(), "reason": "取消", "refund_amount": "30", "refund_pool_id": 2}
    assert seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex}, json=data).status_code == 422
    completed = seeded_client.post(f"{url}/cancel", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={**data, "form_extra": {"receipt": "凭据A"}})
    assert completed.status_code == 200, completed.text


def test_payment_requires_fields_triggered_by_selected_pool(seeded_db, seeded_client, headers):
    from app.domain.trade_models.form_config import OrderFormField
    from uuid import uuid4
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    seeded_db.add_all([
        OrderFormField(order_type_code="INSTPAY", field_key="pool_id", label="收款账户", field_type="SELECT", required=False, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"),
        OrderFormField(order_type_code="INSTPAY", field_key="receipt", label="收款凭据", field_type="TEXT", required=False, required_when={"field": "pool_id", "op": "filled"}, is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/payments"
    data = {"amount": "20", "paid_on": TODAY.isoformat(), "pool_id": 2}
    missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)
    assert missing.status_code == 422
    paid = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={**data, "form_extra": {"receipt": "凭据A"}})
    assert paid.status_code == 200, paid.text


def test_installments_page_limits_results_and_preserves_total(seeded_client, seeded_db, headers):
    contracts = [_contract(seeded_db, _order(seeded_db).id) for _ in range(11)]
    contracts[0].status = "CANCELLED"
    seeded_db.flush()

    first = seeded_client.get("/api/installments", params={"limit": 2, "offset": 0, "sort_desc": "true"}, headers=headers)
    assert first.status_code == 200, first.text
    assert first.json()["total"] == 11
    assert [item["id"] for item in first.json()["items"]] == [contracts[10].id, contracts[9].id]
    assert first.json()["items"][0]["schedules"]
    second = seeded_client.get("/api/installments", params={"limit": 2, "offset": 10, "sort_desc": "true"}, headers=headers)
    assert [item["id"] for item in second.json()["items"]] == [contracts[0].id]
    ascending = seeded_client.get("/api/installments", params={"limit": 2, "sort_desc": "false", "status": "PENDING"}, headers=headers)
    assert ascending.json()["total"] == 10
    assert [item["id"] for item in ascending.json()["items"]] == [contracts[1].id, contracts[2].id]
    exported = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert exported.status_code == 200, exported.text
    assert all(contract.inst_no in exported.text for contract in contracts)


def test_installment_export_translates_custom_option_without_changing_text(seeded_client, seeded_db, headers):
    import csv
    import io
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(
        order_type_code="INVCANCEL", field_key="reason_choice", label="原因选项",
        field_type="SELECT", options=[{"value": "SELF", "label": "自定义选项"}],
        is_custom=True, is_active=True, created_by="pytest", updated_by="pytest",
    ))
    contract = _contract(seeded_db, _order(seeded_db).id)
    contract.form_extra = {"reason_choice": "SELF", "free_note": "SELF"}
    seeded_db.commit()
    created = seeded_client.post("/api/list-columns/INSTALLMENT/custom", headers=headers,
                                 json={"source_scope": "INVCANCEL", "field_key": "reason_choice", "label": "原因选项"})
    assert created.status_code == 200, created.text

    response = seeded_client.get("/api/installments/export.csv", headers=headers)
    assert response.status_code == 200, response.text
    rows = csv.DictReader(io.StringIO(response.text.lstrip("\ufeff")))
    row = next(item for item in rows if item["合约号"] == contract.inst_no)
    assert row["操作扩展字段"] == "reason_choice：自定义选项；free_note：SELF"


def test_installment_export_reuses_detail_queries_and_preserves_schedule_content(seeded_client, seeded_db, headers):
    import csv
    import io
    from sqlalchemy import event

    account = _account(seeded_db, "export-installment-account")
    account.business_mode = "DISTRIBUTION"
    account.inventory_type = "PICKUP"
    order = _order(seeded_db, account_id=account.id)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="200")
    statements = []
    connection = seeded_db.connection()
    def observe(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(" ".join(statement.lower().split()))
    event.listen(connection, "before_cursor_execute", observe)
    try:
        response = seeded_client.get("/api/installments/export.csv", headers=headers)
    finally:
        event.remove(connection, "before_cursor_execute", observe)
    assert response.status_code == 200, response.text
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    row = next(item for item in rows if contract.inst_no in item.values())
    assert row["订单"] == order.order_no
    assert row["业务模式"] == "分销"
    assert row["业务类型"] == "提号"
    assert "export-installment-account" in row["产品"]
    assert Decimal(row["总应收"]) == Decimal("200.00")
    assert "期次：1" in row["期次明细"]
    assert "应收金额：200.00" in row["期次明细"]
    assert "available_actions" not in row["期次明细"]
    assert sum("from installment_schedules" in sql for sql in statements) == 1
    assert sum("from installment_dispositions" in sql for sql in statements) == 1


def test_installment_order_context_reads_only_display_fields(seeded_db):
    from sqlalchemy import event
    from app.customers.counterparty.counterparties import create_counterparty
    from app.customers.profiles.customer_ops.writes import create_customer

    account = _account(seeded_db, "installment-context-account")
    account.business_mode = "DISTRIBUTION"
    account.inventory_type = "PICKUP"
    account.bound_phone = "13800000000"
    customer = create_customer(seeded_db, display_name="分期客户", phone="13900000000", actor="pytest")
    counterparty = create_counterparty(seeded_db, display_name="分期同行", type="PEER", phone="13700000000", actor="pytest")
    order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest", account_id=account.id,
                         customer_roles=[(customer.id, "BUYER")], counterparty_roles=[(counterparty.id, "PEER")])
    order.form_extra = {"sell_bound_phone": "13900000001", "sell_bound_phone_owner": "卖号绑定人"}
    peer_order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest",
                              counterparty_roles=[(counterparty.id, "PEER")])
    peer_order.account_snapshot = {"game_account": "历史快照账号", "game_type": "游戏类型", "bound_phone": "13600000000", "bound_phone_owner": "客户"}
    cleared_order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest")
    cleared_order.account_snapshot = {"bound_phone": "13500000000", "bound_phone_owner": "原绑定人"}
    cleared_order.form_extra = {"sell_bound_phone": "", "sell_bound_phone_owner": None}
    seeded_db.flush()
    statements = []

    def record_sql(_conn, _cursor, statement, _params, _context, _many):
        statements.append(" ".join(statement.lower().split()))

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_sql)
    try:
        contexts = inst_queries.installment_order_context(seeded_db, [order, peer_order, cleared_order])
    finally:
        event.remove(connection, "after_cursor_execute", record_sql)
    context = contexts[order.id]
    assert contexts[peer_order.id]["party_name"] is None
    assert contexts[peer_order.id]["account_game_account"] == "历史快照账号"
    assert contexts[peer_order.id]["bound_phone"] == "13600000000"
    assert contexts[peer_order.id]["bound_phone_owner"] == "客户"
    assert context["account_game_account"] == "installment-context-account"
    assert context["bound_phone"] == "13900000001"
    assert context["bound_phone_owner"] == "卖号绑定人"
    assert contexts[cleared_order.id]["bound_phone"] == ""
    assert contexts[cleared_order.id]["bound_phone_owner"] is None
    assert context["party_name"] == "分期客户"
    assert len(statements) == 2
    assert all("stocks.game_password" not in sql and "stocks.account_images" not in sql for sql in statements)
    assert all("customers.phone" not in sql and "counterparties.phone" not in sql for sql in statements)


@pytest.mark.parametrize(
    ("order_type", "contract_type", "business_mode", "inventory_type", "expected_status"),
    [
        ("TH", "PICKUP_SALE", "DISTRIBUTION", "PICKUP", AccountStatus.WAITING.value),
    ],
)
def test_cancel_distribution_installment_uses_business_specific_account_result(
    seeded_db, order_type, contract_type, business_mode, inventory_type, expected_status
):
    from app.business.inventory.account_create import create_account

    account = create_account(
        seeded_db,
        game_account=f"cancel-{order_type.lower()}-installment",
        business_mode=business_mode,
        inventory_type=inventory_type,
        actor="pytest",
    )
    order = _order(seeded_db, order_type=order_type, account_id=account.id)
    contract = _contract(
        seeded_db,
        order.id,
        contract_type=contract_type,
        principal="100",
        down_payment="0",
        periods=1,
        per_period="100",
    )

    inst_cancel(
        seeded_db, contract.id, cancelled_on=TODAY, actor="pytest", reason="取消分期",
        refund_amount=Decimal("0"), refund_pool_id=None,
    )

    seeded_db.refresh(account)
    assert account.status == expected_status
    seeded_db.refresh(order)
    assert order.status == "ACTIVE"
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("120"), occurred_on=TODAY, actor="pytest")
    assert account.status == "SOLD"


def test_settle_early_keeps_submitted_form_extra(seeded_db):
    from app.business.installments.repayments.settlement import settle_early
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, principal="100", down_payment="0", periods=1, per_period="100")
    result = settle_early(seeded_db, contract.id, pool_id=1, paid_on=TODAY, actor="pytest", form_extra={"settlement_reference": "结清备注"})
    seeded_db.flush()
    seeded_db.refresh(result)
    assert result.form_extra["settlement_reference"] == "结清备注"


def test_cancelled_installment_can_be_replaced_without_losing_history(seeded_client, seeded_db, headers):
    from app.core.errors import Conflict
    from app.domain.attachments import Attachment
    from sqlalchemy.exc import IntegrityError
    account = _account(seeded_db, "installment-retry-account")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消售出", refund_amount=Decimal("0"), refund_pool_id=None)
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="0", periods=1, per_period="250")
    assert second.id != first.id and second.inst_no != first.inst_no
    assert first.status == "CANCELLED" and second.status == "PENDING"
    for number, contract in enumerate((first, second), 1):
        seeded_db.add(Attachment(entity_type="installment", entity_id=contract.inst_no, file_name=f"{number}.png", storage_key=f"repeat/{number}.png", content_type="image/png", size_bytes=1, sha256="a" * 64, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert len(inst_queries.list_installments(seeded_db, order_id=order.id)) == 2
    with pytest.raises(Conflict):
        _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="0", periods=1, per_period="250")
    with pytest.raises(IntegrityError):
        with seeded_db.begin_nested():
            seeded_db.add(Installment(inst_no="DB-DUPLICATE-ACTIVE", order_id=order.id, contract_type="STOCK_SALE", principal=250, down_payment=0, periods=1, per_period=250, first_due_on=TODAY, status="PENDING", created_by="pytest", updated_by="pytest"))
            seeded_db.flush()
    detail = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["installment"]["id"] == second.id
    assert {item["file_name"] for item in detail.json()["attachments"]} >= {"1.png", "2.png"}


@pytest.mark.parametrize("order_type", ["HS", "TH"])
def test_cancel_installment_then_resell_in_installments(seeded_client, seeded_db, headers, order_type):
    from sqlalchemy import event
    from app.business.orders.router_outputs.list_payload import order_list_payload
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order
    from app.business.inventory.account_create import create_account
    account = create_account(seeded_db, game_account=f"repeat-installment-{order_type}", business_mode="SELF" if order_type == "HS" else "DISTRIBUTION", inventory_type="RECOVERY" if order_type == "HS" else "PICKUP", actor="pytest")
    order = _order(seeded_db, order_type=order_type, account_id=account.id)
    _buy(seeded_db, order.id, "100")
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("200"), occurred_on=TODAY, actor="pytest")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="50", periods=1, per_period="150")
    inst_pay(seeded_db, first.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消售出", refund_amount=Decimal("50"), refund_pool_id=1)
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("250"), occurred_on=TODAY, actor="pytest")
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="50", periods=1, per_period="200")
    inst_pay(seeded_db, second.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert any(flow.source_id == first.inst_no for flow in flows)
    assert any(flow.source_id == second.inst_no for flow in flows)
    seeded_db.flush()
    # 买入 100、第一次收退各 50、再次收款 50；不重复扣回库成本。
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("-50")
    contract_rows = []

    def record_rows(_conn, cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if "from installments where installments.order_id in" in sql:
            contract_rows.append(cursor.rowcount)

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_rows)
    try:
        ledger = order_list_payload(seeded_db, [order])[0]
    finally:
        event.remove(connection, "after_cursor_execute", record_rows)
    assert contract_rows == [1]
    assert ledger["installment_principal"] == Decimal("250")
    assert ledger["installment_paid"] == Decimal("50")
    assert ledger["installment_periods"] == 1
    assert ledger["installment_status"] == second.status
    assert ledger["profit_base"] == Decimal("-50")
    other_order = _order(seeded_db)
    other_contract = _contract(seeded_db, other_order.id, principal="700", down_payment="100", periods=2, per_period="300")
    both = {item["id"]: item for item in order_list_payload(seeded_db, [order, other_order])}
    assert both[order.id]["installment_principal"] == Decimal("250")
    assert both[other_order.id]["installment_principal"] == Decimal("700")
    assert both[other_order.id]["installment_status"] == other_contract.status
    response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["installment"]["id"] == second.id


def test_cancelling_new_installment_only_refunds_its_own_payments(seeded_db):
    account = _account(seeded_db, "separate-installment-refunds")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    _buy(seeded_db, order.id, "100")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="0", periods=1, per_period="200")
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消旧合约", refund_amount=Decimal("0"), refund_pool_id=None)
    old_flow = Cashflow(flow_no="CF-OLD-INSTALLMENT-PAY", pool_id=1, occurred_on=TODAY, direction="IN", category="INSTALLMENT_PAYMENT", amount=Decimal("30"), source_type="INSTALLMENT", source_id=first.inst_no, order_id=order.id, created_by="pytest", updated_by="pytest")
    seeded_db.add(old_flow)
    seeded_db.flush()
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="250", down_payment="50", periods=1, per_period="200")
    inst_pay(seeded_db, second.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    result = inst_cancel(seeded_db, second.id, cancelled_on=TODAY, actor="pytest", reason="取消新合约", refund_amount=Decimal("50"), refund_pool_id=1)
    assert result["refund_amount"] == Decimal("50")
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == old_flow.flow_no)) is None


def test_cancelled_installment_does_not_inflate_receivable_totals(seeded_client, seeded_db, headers):
    from app.business.orders.creation.create_roles.roles import add_customer_role
    from app.customers.profiles.customer_detail import get_customer_detail
    from app.customers.profiles.customer_ops.writes import create_customer
    account = _account(seeded_db, "cancelled-installment-totals")
    order = _order(seeded_db, order_type="HS", account_id=account.id)
    customer = create_customer(seeded_db, display_name="分期统计客户", actor="pytest")
    add_customer_role(seeded_db, order.id, customer.id, "BUYER", actor="pytest")
    _buy(seeded_db, order.id, "100")
    first = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="100", down_payment="50", periods=1, per_period="50")
    inst_pay(seeded_db, first.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    old_schedule = seeded_db.scalar(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == first.id, InstallmentSchedule.period_no == 1))
    old_schedule.status = "OVERDUE"
    seeded_db.flush()
    inst_cancel(seeded_db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消旧合约", refund_amount=Decimal("50"), refund_pool_id=1)
    second = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="200", down_payment="50", periods=1, per_period="150")
    inst_pay(seeded_db, second.id, pool_id=1, amount=Decimal("50"), paid_on=TODAY, period_no=0, actor="pytest")
    current_period = seeded_db.scalar(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == second.id, InstallmentSchedule.period_no == 1))
    current_period.due_on = date.today()
    seeded_db.flush()
    rows = seeded_client.get("/api/installments", params={"order_id": order.id}, headers=headers).json()["items"]
    old = next(row for row in rows if row["id"] == first.id)
    refund = next(op for op in old["operation_operators"] if op["operation_key"] == "CANCEL")
    assert refund["amount"] == "50.00" and refund["direction"] == "OUT"
    assert refund["flow_no"] and refund["pool_name"] and refund["note"] == "取消旧合约"
    assert Decimal(old["total_receivable"]) == 100 and Decimal(old["paid_amount"]) == 50
    assert Decimal(old["remaining_receivable"]) == 0
    totals = seeded_client.get("/api/installments/totals", params={"order_id": order.id}, headers=headers).json()
    assert Decimal(totals["total_receivable"]) == 200
    assert Decimal(totals["total_paid"]) == 50
    assert Decimal(totals["total_remaining"]) == 150
    detail = get_customer_detail(seeded_db, customer.id)
    assert detail["overview"]["installment_receivable_total"] == 200
    assert detail["overview"]["installment_paid_total"] == 50
    assert detail["overview"]["installment_remaining_total"] == 150
    assert detail["overview"]["overdue_period_count"] == 0
    assert next(item for item in detail["installments"] if item["id"] == first.id)["remaining_amount"] == 0


def test_final_period_absorbs_rounding_difference(seeded_db):
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, principal="1000", down_payment="0", periods=3, per_period="333.34", adjust_final_period=True)
    schedules = seeded_db.scalars(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == contract.id).order_by(InstallmentSchedule.period_no)).all()
    assert [item.due_amount for item in schedules] == [Decimal("0"), Decimal("333.34"), Decimal("333.34"), Decimal("333.32")]
    assert total_receivable(contract) == Decimal("1000.00")
    for number, amount in [(1, "333.34"), (2, "333.34"), (3, "333.32")]:
        inst_pay(seeded_db, contract.id, pool_id=1, amount=amount, paid_on=TODAY, period_no=number, actor="pytest")
    assert contract.status == InstallmentStatus.SETTLED.value
    assert contract.paid_amount == Decimal("1000.00")


# —— available_actions 下发契约 ——
def test_order_detail_only_targets_the_cancellable_contract(seeded_client, seeded_db, headers):
    """保留取消历史时也只允许操作当前可取消的合约，终态不回退为普通退款。"""
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="100")
    inst_pay(seeded_db, contract.id, amount=Decimal("30"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
    seeded_db.add(Installment(order_id=order.id, inst_no="FQ-HISTORY", contract_type=contract.contract_type,
                              periods=1, status="CANCELLED"))
    seeded_db.commit()
    url = f"/api/orders/{order.id}"
    detail = seeded_client.get(url, headers=headers).json()
    from app.business.shared.installment_revision import installment_revision
    assert detail["installment_cancel_target"] == {
        "revision": installment_revision(contract),
        "id": contract.id, "order_id": order.id, "inst_no": contract.inst_no, "paid_amount": "30.00",
    }
    assert detail["installment_cancel_block_reason"] is None
    for status in ("SETTLED", "DELIVERED", "CLOSED", "DEFAULTED"):
        contract.status = status
        seeded_db.commit()
        detail = seeded_client.get(url, headers=headers).json()
        assert detail["installment_cancel_target"] is None
        assert "不能取消" in detail["installment_cancel_block_reason"]
    contract.status = "CANCELLED"
    order.status = "ACTIVE"
    seeded_db.commit()
    detail = seeded_client.get(url, headers=headers).json()
    assert detail["installment_cancel_target"] is None
    assert detail["installment_cancel_block_reason"] is None


def test_disposition_and_recovery_limit_actions():
    from app.business.installments.action_availability import available_installment_actions, available_schedule_actions

    assert set(available_installment_actions("OVERDUE", ["RECOVER"])) == {"pay", "cancel", "settle_early", "default"}
    assert available_installment_actions("DEFAULTED", ["RECOVER", "RESELL"]) == ["pay"]
    assert available_installment_actions("DEFAULTED", [], fully_collected=True) == ["settle_early"]
    for status in (ScheduleStatus.PAID, ScheduleStatus.WAIVED):
        assert not available_schedule_actions(
            status.value, None, due_amount=Decimal("100"), received_amount=Decimal("0"), waived_amount=Decimal("0"),
        )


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
    from app.business.installments.recovery import recover_account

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


def test_installment_export_details_support_large_id_sets(seeded_db):
    schedules, dispositions = inst_queries.list_installment_export_details(seeded_db, list(range(1, 65537)))
    assert schedules == {}
    assert dispositions == {}


def test_bulk_operation_operators_support_large_id_sets(seeded_db):
    from app.shared.operation_operators import list_operation_operators_bulk

    result = list_operation_operators_bulk(seeded_db, entity_type="installment", entity_ids=list(range(1, 65537)))
    assert len(result) == 65536
    assert result["65536"] == []


def test_installment_order_context_supports_large_id_sets(seeded_db):
    from types import SimpleNamespace

    orders = [SimpleNamespace(id=i, account_id=None, order_no=f"O{i}", order_type="HS",
                              trade_date=date(2026, 1, 1), account_snapshot={}, form_extra={})
              for i in range(1, 65537)]
    result = inst_queries.installment_order_context(seeded_db, orders)
    assert len(result) == 65536
    assert result[65536]["order_no"] == "O65536"


def test_payment_retry_and_settlement_use_confirmed_pool(seeded_db, seeded_client, headers):
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    url = f"/api/installments/{contract.id}"
    pay = {"pool_id": 2, "amount": "20", "paid_on": TODAY.isoformat()}
    keyed = {**headers, "Idempotency-Key": "payment-retry"}
    first = seeded_client.post(f"{url}/payments", headers=keyed, json=pay)
    assert first.status_code == 200, first.text
    repeat = seeded_client.post(f"{url}/payments", headers=keyed, json=pay)
    assert repeat.status_code == 200, repeat.text
    assert repeat.json() == first.json()
    receipt, = seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == contract.order_id, Cashflow.category == "INSTALLMENT_PAYMENT",
    )).all()
    assert receipt.source_type == "INSTALLMENT"
    assert receipt.source_id == contract.inst_no
    assert receipt.note is None
    page = seeded_client.get("/api/installments", headers=headers).json()
    assert page["items"][0]["last_payment_pool_id"] == 2
    settled = seeded_client.post(f"{url}/settle-early", headers={**headers, "Idempotency-Key": "settle-contract"}, json={"pool_id": 2, "paid_on": TODAY.isoformat()})
    assert settled.status_code == 200, settled.text
    payments = seeded_db.execute(select(Cashflow.pool_id, Cashflow.amount).where(
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no,
    ).order_by(Cashflow.id)).all()
    assert payments == [(2, Decimal("20")), (2, Decimal("80"))]


def test_repayment_customer_comes_from_borrower_or_buyer(seeded_db):
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.business.orders.creation.create_roles.roles import add_customer_role
    seller, buyer, borrower = [create_customer(seeded_db, display_name=name, actor="pytest")
                               for name in ("原卖家", "售出买家", "分期客户")]
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
                         customer_roles=[(seller.id, "SELLER"), (buyer.id, "BUYER")])
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_name"] == "售出买家"
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_customers"] == [{"id": buyer.id, "name": "售出买家"}]
    add_customer_role(seeded_db, order.id, borrower.id, "INSTALLMENT_CUSTOMER", actor="pytest")
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_name"] == "分期客户"
    assert inst_queries.installment_order_context(seeded_db, [order])[order.id]["party_customers"] == [{"id": borrower.id, "name": "分期客户"}]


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


def test_termination_cannot_precede_payments(seeded_db):
    from app.core.errors import Validation
    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id)
    inst_pay(seeded_db, contract.id, pool_id=1, amount="100", paid_on=TODAY, period_no=0, actor="pytest")
    with pytest.raises(Validation, match="早于"):
        inst_cancel(seeded_db, contract.id, cancelled_on=TODAY - timedelta(days=1), actor="pytest",
                    reason="终止", refund_amount=Decimal("50"), refund_pool_id=1)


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


def test_recovered_resale_return_and_resell_tracks_current_sale(seeded_db):
    from app.business.installments.recovery import recover_account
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


@pytest.mark.parametrize("action", ["payments", "settle-early", "cancel"])
def test_stale_installment_confirmation_cannot_change_the_next_period(seeded_client, seeded_db, headers, action):
    from uuid import uuid4

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="100")
    base = f"/api/installments/{contract.id}"
    before = seeded_client.get("/api/installments", params={"order_id": contract.order_id}, headers=headers).json()["items"][0]
    payment = {"paid_on": TODAY.isoformat(), "pool_id": 1, "amount": "100"}
    key = {**headers, "Idempotency-Key": uuid4().hex}
    payment["expected_revision"] = before["revision"]
    first = seeded_client.post(f"{base}/payments", headers=key, json=payment)
    assert first.status_code == 200, first.text
    seeded_db.commit()
    receipt = seeded_client.post(f"{base}/payments/confirmation", headers=key, json=payment)
    assert receipt.status_code == 200 and receipt.json() == first.json()
    assert seeded_client.post(f"{base}/payments/confirmation", headers=key, json={**payment, "amount": "90"}).json() is None
    payload = {"payments": payment, "settle-early": {"paid_on": TODAY.isoformat(), "pool_id": 1},
               "cancel": {"cancelled_on": TODAY.isoformat(), "refund_amount": "0", "reason": "重复确认"}}[action]
    stale = seeded_client.post(f"{base}/{action}", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={**payload, "expected_revision": before["revision"]})
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    assert contract.paid_amount == Decimal("100")
    assert seeded_client.post(f"{base}/payments", headers=key, json=payment).json() == first.json()


@pytest.mark.parametrize("action", ["payments", "settle-early", "cancel", "order-cancel"])
def test_installment_payment_proof_follows_actual_flow(seeded_db, seeded_client, headers, action):
    import base64
    from io import BytesIO
    from PIL import Image

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=2, per_period="50")
    payload = {"paid_on": TODAY.isoformat(), "pool_id": 2}
    if action == "payments":
        payload["amount"] = "10"
    elif action in ("cancel", "order-cancel"):
        inst_pay(seeded_db, contract.id, amount=Decimal("30"), paid_on=TODAY, period_no=1, actor="pytest", pool_id=2)
        payload = {"cancelled_on": TODAY.isoformat(), "refund_amount": "10", "refund_pool_id": 2, "reason": "退款"}
    from app.domain.trade_models.form_config import OrderFormField
    scope = {"payments": "INSTPAY", "settle-early": "INSTSETTLE", "cancel": "INSTCANCEL", "order-cancel": "INVCANCEL"}[action]
    field = OrderFormField(order_type_code=scope, field_key="proof_images", label="支付凭证",
                           field_type="TEXT", required=True, is_custom=False)
    seeded_db.add(field)
    seeded_db.commit()
    url = f"/api/installments/{contract.id}/{action}"
    keyed = {**headers, "Idempotency-Key": "installment-proof"}
    image = BytesIO()
    Image.new("RGB", (3, 3)).save(image, "PNG")
    encoded = "data:image/png;base64," + base64.b64encode(image.getvalue()).decode()
    missing = seeded_client.post(url, headers=keyed, json={**payload, "form_extra": {"proof_images": "fake"}})
    assert missing.status_code == 422 and "支付凭证" in missing.text
    seeded_db.rollback()
    field.is_active = False
    seeded_db.commit()
    disabled = seeded_client.post(url, headers=keyed, json={**payload, "proof_images": [encoded]})
    assert disabled.status_code == 422 and "未启用" in disabled.text
    seeded_db.rollback()
    field.is_active = True
    seeded_db.commit()
    invalid = seeded_client.post(url, headers=keyed, json={**payload, "proof_images": [encoded, "ZmFrZQ=="]})
    assert invalid.status_code == 422, invalid.text
    # seeded_client 复用测试会话，在此执行生产 get_db 的失败请求回滚。
    seeded_db.rollback()
    for _ in range(2):
        response = seeded_client.post(url, headers=keyed, json={**payload, "proof_images": [encoded]})
        assert response.status_code == 200, response.text
    category = "REFUND" if action in ("cancel", "order-cancel") else "INSTALLMENT_PAYMENT"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == category).order_by(Cashflow.id)).all()
    assert len(flows) == (2 if action == "settle-early" else 1)
    for index, flow in enumerate(flows):
        files = seeded_client.get("/api/attachments", headers=headers, params={"entity_type": "cashflow", "entity_id": flow.flow_no}).json()["items"]
        assert len(files) == (1 if index == 0 else 0)
        if files:
            assert seeded_client.get(f"/api/attachments/{files[0]['id']}/download", headers=headers).content == image.getvalue()


def test_business_search_matches_party_names_and_numbers_on_all_three_lists(seeded_db, seeded_client, headers):
    from app.customers.counterparty.counterparties import create_counterparty
    from app.customers.profiles.customer_ops.writes import create_customer
    from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole

    customer = create_customer(seeded_db, display_name="业务搜索客户", actor="pytest")
    partner = create_counterparty(seeded_db, display_name="业务搜索合作方", type="PEER", actor="pytest")
    stock = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "共享搜索库存").id)
    _buy(seeded_db, stock.id)
    financed = _order(seeded_db)
    contract = _contract(seeded_db, financed.id)
    for order in (stock, financed):
        seeded_db.add(OrderCustomerRole(order_id=order.id, customer_id=customer.id, role="BUYER", team_id=order.team_id))
        seeded_db.add(OrderCounterpartyRole(order_id=order.id, counterparty_id=partner.id, role="PEER", team_id=order.team_id))
    seeded_db.commit()

    for term in (customer.display_name, customer.customer_no, partner.display_name, partner.counterparty_no):
        for path in ("/api/orders", "/api/stocks/inventory/ledger", "/api/installments"):
            response = seeded_client.get(path, params={"keyword": term}, headers=headers)
            assert response.status_code == 200, response.text
            rows = response.json()["items"]
            if path == "/api/installments":
                assert {row["id"] for row in rows} == {contract.id}
            elif path == "/api/orders":
                assert {row["id"] for row in rows} == {stock.id, financed.id}
            else:
                assert {row["order"]["id"] for row in rows} == {stock.id}


def test_collection_followup_history_promise_and_reminder(seeded_client, seeded_db, headers, monkeypatch):
    from app.core.time import now_second
    from app.workbench.notifications import installments as reminders

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"
    due = seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id))
    now = now_second()
    payload = {"result": "承诺还款", "note": "已电话确认", "previous_id": None,
               "promised_on": now.date().isoformat(), "promised_amount": "80.10",
               "next_at": (now + timedelta(hours=1)).isoformat()}

    def save(key, **changes):
        return seeded_client.post(path, json={**payload, **changes}, headers={**headers, "Idempotency-Key": key})

    def notifications():
        sync = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert sync.status_code == 200, sync.text
        inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers)
        assert inbox.status_code == 200, inbox.text
        return [item for item in inbox.json()["items"] if item["notification_type"] == "INSTALLMENT_FOLLOWUP"]

    assert save("excess-promise", promised_amount="100.01").status_code == 422
    assert save("past-followup", next_at=now.isoformat()).status_code == 422
    first = save("first-followup")
    assert first.status_code == 201, first.text
    assert first.json()["employee"] and first.json()["promised_amount"] == "80.10"
    from app.core.security import CurrentUser
    from app.domain.foundation import AuditLog
    from app.settings.audit.visibility import visible_audit

    audit_query = select(AuditLog).where(AuditLog.id == first.json()["id"])
    outsider = CurrentUser(id=999, username="other", permissions=frozenset({"order.read", "installment.read"}))
    assert seeded_db.scalar(visible_audit(seeded_db, audit_query, outsider)) is None
    assert save("first-followup").json() == first.json()
    assert save("stale-followup").status_code == 409
    assert not notifications()
    monkeypatch.setattr(reminders, "now_second", lambda: now + timedelta(hours=2))
    assert len(notifications()) == len(notifications()) == 1
    second = save("second-followup", previous_id=first.json()["id"], result="未接通",
                  promised_amount=None, promised_on=None, next_at=None)
    assert second.status_code == 201
    assert not notifications()
    assert seeded_client.get(path, headers=headers).json() == [second.json(), first.json()]
    seeded_db.refresh(contract)
    assert contract.paid_amount == 0
    assert seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id)) == due
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == contract.order_id))


def test_promise_fifo_deadline_and_single_missed_reminder(seeded_client, seeded_db, headers, monkeypatch):
    from app.business.installments.repayments import pay as payments
    from app.business.installments.routers import followups_router
    from app.core.time import now_second
    from app.workbench.notifications import installments as reminders

    now = now_second()
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="300")
    path = f"/api/installments/{contract.id}/followups"

    def pay(amount, day):
        inst_pay(seeded_db, contract.id, amount=Decimal(amount), paid_on=day, period_no=1, actor="pytest", pool_id=2)
        seeded_db.commit()

    def promise(key, amount, previous=None):
        result = seeded_client.post(path, headers={**headers, "Idempotency-Key": key}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": now.date().isoformat(),
            "previous_id": previous, "note": "客户电话确认",
        })
        assert result.status_code == 201, result.text
        assert result.json()["fulfillment"]["status"] == "待履约"
        return result.json()["id"]

    def states():
        response = seeded_client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        return {row["id"]: row["fulfillment"] for row in response.json()}

    def inbox(*, resolved=0):
        sync = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert sync.status_code == 200, sync.text
        assert sync.json().get("resolved", 0) == resolved, sync.text
        messages = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers)
        assert messages.status_code == 200, messages.text
        return [item for item in messages.json()["items"] if item["notification_type"] == "INSTALLMENT_MISSED"]

    pay("10", now.date())
    first = promise("promise-1", "80.10")
    pay("20", now.date())
    assert states()[first]["paid"] == "20.00"
    second = promise("promise-2", "60", first)
    pay("70.20", now.date())
    current = states()
    assert current[first] == {"status": "已履约", "paid": "80.10", "remaining": "0.00", "late": False}
    assert current[second] == {"status": "部分履约", "paid": "10.10", "remaining": "49.90", "late": False}
    assert not inbox()
    tomorrow = now + timedelta(days=1)
    monkeypatch.setattr(followups_router, "now_second", lambda: tomorrow)
    monkeypatch.setattr(reminders, "now_second", lambda: tomorrow)
    monkeypatch.setattr(payments, "now_second", lambda: tomorrow)
    assert states()[second]["status"] == "已失约"
    assert len(inbox()) == len(inbox()) == 1
    assert "49.90" in inbox()[0]["message"]
    pay("49.90", tomorrow.date())
    assert states()[second] == {"status": "已履约", "paid": "60.00", "remaining": "0.00", "late": True}
    assert inbox(resolved=1)[0]["read_at"] is not None
    assert inbox()[0]["read_at"] is not None


def test_collection_promises_do_not_exceed_outstanding_balance(seeded_client, seeded_db, headers):
    from app.core.time import now_second

    today = now_second().date()
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "promise-balance").id)
    _buy(seeded_db, order.id, "70")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"

    def promise(key, amount, previous=None):
        return seeded_client.post(path, headers={**headers, "Idempotency-Key": key}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": today.isoformat(),
            "previous_id": previous, "note": "核对多笔承诺",
        })

    first = promise("first-promise", "80.10")
    assert first.status_code == 201, first.text
    previous = first.json()["id"]
    assert promise("duplicate-balance", "80.10", previous).status_code == 422
    inst_pay(seeded_db, contract.id, amount=Decimal("30.10"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    assert promise("one-cent-over", "19.91", previous).status_code == 422
    second = promise("exact-balance", "19.90", previous)
    assert second.status_code == 201, second.text
    inst_pay(seeded_db, contract.id, amount=Decimal("69.90"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    rows = seeded_client.get(path, headers=headers).json()
    assert len(rows) == 2
    assert [row["fulfillment"]["status"] for row in rows] == ["已履约", "已履约"]
    assert [row["fulfillment"]["paid"] for row in rows] == ["19.90", "80.10"]


def test_followup_missed_amount_uses_all_collectors_but_notifies_only_author(seeded_db):
    from app.business.installments.promises import missed_promises
    from app.business.installments.routers.followups_router import FollowupIn, add_followup
    from app.core.security import CurrentUser
    from app.core.time import now_second

    today = now_second().date()
    tomorrow = today + timedelta(days=1)
    contract = _contract(seeded_db, _order(seeded_db, owner_id=1).id, down_payment="0", periods=1, per_period="100")
    users = [CurrentUser(id=i, username=f"collector-{i}", owner_scope="ALL",
                         permissions=frozenset({"installment.read", "installment.pay"})) for i in (1, 2)]
    previous = None
    for user, amount in zip(users, ("60", "40"), strict=True):
        payload = FollowupIn(result="承诺还款", note="分次还清", promised_amount=Decimal(amount),
                             promised_on=today, previous_id=previous)
        previous = add_followup(contract.id, payload, seeded_db, user, f"follow-{user.id}")["id"]
    inst_pay(seeded_db, contract.id, amount=Decimal("70"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    assert not missed_promises(seeded_db, users[0], tomorrow)
    (row, _, state), = missed_promises(seeded_db, users[1], tomorrow)
    assert row.id == previous
    assert state["remaining"] == Decimal("30.00")
    assert not missed_promises(seeded_db, CurrentUser(id=2, username="collector-2", owner_scope="SELF"), tomorrow)
    inst_pay(seeded_db, contract.id, amount=Decimal("30"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    assert not missed_promises(seeded_db, users[1], tomorrow)


@pytest.mark.parametrize(("action", "expected"), [("partial", "60.00"), ("full", "0.00"), ("cancel", "0.00")])
def test_collectible_promises_follow_waiver_and_cancellation(seeded_db, seeded_client, headers, monkeypatch, action, expected):
    from app.core.time import now_second
    from app.business.installments.repayments.waive import waive_schedule
    from app.business.installments.repayments.cancel import cancel_installment
    from app.business.installments.routers import followups_router
    from app.workbench.notifications import installments as reminders

    now = now_second()
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "promise-lifecycle").id)
    _buy(seeded_db, order.id, "70")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"
    previous = None
    for i, amount in enumerate(("50.00", "50.00")):
        response = seeded_client.post(path, headers={**headers, "Idempotency-Key": f"lifecycle-{i}"}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": now.date().isoformat(),
            "previous_id": previous, "note": "分次承诺",
        })
        assert response.status_code == 201, response.text
        previous = response.json()["id"]
    if action == "cancel":
        cancel_installment(seeded_db, contract.id, cancelled_on=now.date(), actor="pytest", reason="取消",
                           refund_amount=Decimal(0), refund_pool_id=None)
    else:
        waive_schedule(seeded_db, contract.id, period_no=1, amount=Decimal(40 if action == "partial" else 100),
                       waived_on=now.date(), actor="pytest", reason="减免")
    seeded_db.commit()
    tomorrow = now + timedelta(days=1)
    monkeypatch.setattr(followups_router, "now_second", lambda: tomorrow)
    monkeypatch.setattr(reminders, "now_second", lambda: tomorrow)
    rows = seeded_client.get(path, headers=headers).json()
    assert [row["promised_amount"] for row in rows] == ["50.00", "50.00"]
    states = [row["fulfillment"] for row in rows]
    assert all(state["paid"] == "0.00" for state in states)
    assert sum(Decimal(state["remaining"]) for state in states) == Decimal(expected)
    assert [state["remaining"] for state in states] == (["10.00", "50.00"] if action == "partial" else ["0.00"] * 2)
    assert all(state["status"] == ("已失约" if action == "partial" else "无需催收") for state in states)
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
    items = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    messages = [item["message"] for item in items if item["notification_type"] == "INSTALLMENT_MISSED"]
    assert sorted(text.split("尚欠 ")[-1] for text in messages) == (["10.00", "50.00"] if action == "partial" else [])


def test_reschedule_only_missed_balance_and_preserve_payment_order(seeded_client, seeded_db, headers, monkeypatch):
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.repayments import pay as payments
    from app.business.installments.routers import followups_router
    from app.workbench.notifications import installments as reminders

    now = now_second()
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "promise-reschedule").id)
    _buy(seeded_db, order.id, "70")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"
    due = seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id))

    def advance(days):
        moment = now + timedelta(days=days)
        for module in (audit, followups_router, reminders, payments):
            monkeypatch.setattr(module, "now_second", lambda: moment)
        return moment.date()

    def save(key, day, amount, previous, source=None):
        return seeded_client.post(path, headers={**headers, "Idempotency-Key": key}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": day.isoformat(),
            "previous_id": previous, "rescheduled_from": source, "note": "电话确认新日期",
        })

    def pay(amount, day):
        inst_pay(seeded_db, contract.id, amount=Decimal(amount), paid_on=day, period_no=1, actor="pytest", pool_id=2)
        seeded_db.commit()

    def unread():
        result = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert result.status_code == 200, result.text
        rows = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        return [row["entity_id"] for row in rows if row["notification_type"] == "INSTALLMENT_MISSED" and not row["read_at"]]

    today = advance(0)
    first = save("original", today, "80", None).json()["id"]
    other = save("other", today + timedelta(days=7), "20", first).json()["id"]
    assert save("not-yet", today, "80", other, first).status_code == 409
    pay("30", today)
    tomorrow = advance(1)
    assert unread() == [str(first)]
    assert save("foreign", tomorrow, "50", other, 99999999).status_code == 409
    pay("10", tomorrow)
    assert save("old-amount", tomorrow, "50", other, first).status_code == 409
    assert save("partial", tomorrow, "39.99", other, first).status_code == 409
    renewed = save("renew", tomorrow, "40", other, first)
    assert renewed.status_code == 201, renewed.text
    assert save("renew", tomorrow, "40", other, first).json() == renewed.json()
    second = renewed.json()["id"]
    assert save("stale", tomorrow, "40", other, first).status_code == 409
    assert save("duplicate", tomorrow, "40", second, first).status_code == 409
    assert not unread()
    pay("25", tomorrow)
    later = advance(2)
    assert unread() == [str(second)]
    third = save("renew-again", later, "35", second, second)
    assert third.status_code == 201, third.text
    assert not unread()
    pay("35", later)
    rows = seeded_client.get(path, headers=headers).json()
    assert [row["rescheduled_from"] for row in rows] == [second, first, None, None]
    assert [row["fulfillment"]["status"] for row in rows] == ["已履约", "已重新约期", "已履约", "已重新约期"]
    assert [row["fulfillment"]["paid"] for row in rows] == ["35.00", "5.00", "20.00", "40.00"]
    assert all(row["fulfillment"]["remaining"] == "0.00" for row in rows)
    assert seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id)) == due


@pytest.mark.parametrize("kind", ["PICKUP_SALE", "CONSIGNMENT_SALE"])
def test_historical_contract_notification_search_and_partial_payment(seeded_db, seeded_client, headers, kind):
    from uuid import uuid4

    order = _order(seeded_db)
    contract = _contract(seeded_db, order.id, down_payment="0", periods=1, per_period="100")
    # 历史合约直接还原存量类型，不开放新建入口。
    contract.contract_type = kind
    if kind == "CONSIGNMENT_SALE":
        order.order_type = "DG"
    seeded_db.commit()
    params = {"keyword": contract.inst_no}
    listing = seeded_client.get("/api/installments", params=params, headers=headers)
    row, = listing.json()["items"]
    assert row["id"] == contract.id and row["contract_type"] == kind
    paid = seeded_client.post(f"/api/installments/{contract.id}/payments",
                              headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"amount": "20", "paid_on": TODAY.isoformat(), "pool_id": 2})
    assert paid.status_code == 200, paid.text
    updated, = seeded_client.get("/api/installments", params=params, headers=headers).json()["items"]
    assert Decimal(updated["remaining_receivable"]) == Decimal("80")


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
    from app.business.installments.repayments.settlement import mark_default, settle_early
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


@pytest.mark.parametrize("sync_before_confirmation", [False, True])
def test_default_collection_through_reschedule_payment_confirmation_and_delivery(
    seeded_db, seeded_client, headers, monkeypatch, sync_before_confirmation,
):
    from uuid import uuid4
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.routers import followups_router
    from app.workbench.notifications import installments as reminders

    now = now_second()
    yesterday = now - timedelta(days=1)
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "default-collection").id)
    _buy(seeded_db, order.id, "70")
    item = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=yesterday.date() - timedelta(days=3))
    seeded_db.commit()
    path = f"/api/installments/{item.id}/"

    def post(action, **data):
        return seeded_client.post(path + action, headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)

    def listing(status=None):
        params = {"order_id": item.order_id}
        if status:
            params["status"] = status
        return seeded_client.get("/api/installments", headers=headers, params=params).json()["items"]

    def followups():
        return seeded_client.get(path + "followups", headers=headers).json()

    def unread():
        assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
        rows = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        return {row["notification_type"] for row in rows if not row["read_at"]}

    with monkeypatch.context() as clock:
        for module in (audit, followups_router):
            clock.setattr(module, "now_second", lambda: yesterday)
        first = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                     promised_amount="100", previous_id=None, note="电话约定",
                     next_at=(yesterday + timedelta(hours=1)).isoformat())
        assert first.status_code == 201, first.text
    assert post("default", reason="逾期失约").status_code == 200
    assert unread() == {"INSTALLMENT_MISSED", "INSTALLMENT_FOLLOWUP", "INSTALLMENT_OVERDUE"}
    today = now.date().isoformat()
    assert post("payments", paid_on=today, pool_id=1, amount="40").status_code == 200
    sync = seeded_client.post("/api/notifications/sync-reminders", headers=headers).json()
    assert sync == {"created": 0, "updated": 2}
    inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    messages = {n["notification_type"]: n["message"] for n in inbox}
    assert messages["INSTALLMENT_MISSED"].endswith("尚欠 60.00")
    assert messages["INSTALLMENT_OVERDUE"].endswith("待还 60.00")
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).json() == {"created": 0}
    row, = listing("OVERDUE")
    assert row["display_status"] == "DEFAULTED" and set(row["available_actions"]) == {"pay", "recover"}
    assert not listing("ACTIVE")
    assert row["next_payment"]["is_overdue"] and row["next_payment"]["remaining_amount"] == "60.00"
    assert row["overdue_remaining"] == "60.00"
    assert followups()[0]["fulfillment"] == {"status": "已失约", "paid": "40.00", "remaining": "60.00", "late": False}
    source = first.json()["id"]
    renewed = post("followups", result="承诺还款", promised_on=today, promised_amount="60",
                   previous_id=source, rescheduled_from=source, note="追偿重新约期",
                   next_at=(now + timedelta(minutes=2)).isoformat())
    assert renewed.status_code == 201, renewed.text
    monkeypatch.setattr(reminders, "now_second", lambda: now + timedelta(minutes=3))
    assert unread() == {"INSTALLMENT_FOLLOWUP", "INSTALLMENT_OVERDUE"}
    assert post("payments", paid_on=today, pool_id=1, amount="60").status_code == 200
    if sync_before_confirmation:
        assert not unread()
    row, = listing("DEFAULTED")
    assert row["available_actions"] == ["settle_early"] and row["next_payment"] is None
    assert not listing("OVERDUE")
    assert followups()[0]["fulfillment"]["status"] == "已履约"
    assert post("followups", result="已联系", previous_id=renewed.json()["id"], note="已收齐").status_code == 409
    assert post("settle-early", paid_on=today, confirm_recovery=True).status_code == 200
    assert "deliver" in listing()[0]["available_actions"]
    assert post("deliver", delivered_on=today, note="已换绑").status_code == 200
    assert listing()[0]["status"] == "DELIVERED"
    assert not unread()
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == item.inst_no)).all()
    assert len(flows) == 2 and sum(flow.amount for flow in flows) == Decimal("100")


def test_followup_reminders_are_personal_but_history_is_shared(seeded_db):
    from app.business.installments.followups import active_followups
    from app.business.installments.routers.followups_router import FollowupIn, add_followup, history
    from app.core.security import CurrentUser
    from app.core.time import now_second

    db = seeded_db
    item = _contract(db, _order(db, owner_id=1).id, down_payment="0", periods=1, per_period="100")
    a, b = [CurrentUser(id=i, username=f"collector-{i}", owner_scope="ALL",
                        permissions=frozenset({"installment.read", "installment.pay", "notification.read"}))
            for i in (1, 2)]
    later = now_second() + timedelta(days=1)

    def add(user, previous, when):
        data = FollowupIn(result="已联系", note="电话沟通", previous_id=previous, next_at=when)
        return add_followup(item.id, data, db, user, f"personal-{user.id}-{previous}")["id"]

    def pending(user):
        return [row.id for row, _ in db.execute(active_followups(db, user))]

    first = add(a, None, later)
    second = add(b, first, None)
    assert pending(a) == [first] and pending(b) == []
    third = add(b, second, later)
    assert pending(a) == [first] and pending(b) == [third]
    assert [(row.id, row.is_mine) for row in history(item.id, db, a)] == [(third, False), (second, False), (first, True)]
    add(a, third, None)
    assert pending(a) == [] and pending(b) == [third]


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


def test_extended_first_due_date_matches_legacy_schedule_in_list_and_export(seeded_db, seeded_client, headers):
    import csv
    import io
    from app.business.installments.repayments.extend import extend_schedule

    db = seeded_db
    item = _contract(db, _order(db).id, down_payment="0", periods=2, per_period="50", first_due_on=TODAY)
    later = TODAY + timedelta(days=45)
    extend_schedule(db, item.id, period_no=1, new_due_on=later, actor="pytest", reason="延期")
    db.refresh(item)
    assert item.first_due_on == later
    item.first_due_on = TODAY  # 模拟历史合约仅更新期次
    db.commit()
    params = {"order_id": item.order_id}
    row, = seeded_client.get("/api/installments", headers=headers, params=params).json()["items"]
    assert row["first_due_on"] == later.isoformat()
    response = seeded_client.get("/api/installments/export.csv", headers=headers, params=params)
    exported, = csv.DictReader(io.StringIO(response.content.decode("utf-8-sig")))
    assert exported["首期到期日"] == later.isoformat()
    _, schedule = inst_pay(db, item.id, amount="30", paid_on=TODAY, pool_id=1, actor="pytest")
    assert schedule.period_no == 2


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


@pytest.mark.parametrize(("waivers", "backfill"), [(("30",), None), (("20", "10"), None), ((), "30"), (("10",), "20")])
def test_reschedule_preserves_waiver_limits_and_receipt_order(seeded_db, seeded_client, headers, monkeypatch, waivers, backfill):
    from uuid import uuid4
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.routers import followups_router

    db = seeded_db
    now = now_second()
    yesterday = now - timedelta(days=1)
    item = _contract(db, _order(db).id, down_payment="0", periods=1, per_period="100",
                     first_due_on=now.date() - timedelta(days=4))
    db.commit()
    path = f"/api/installments/{item.id}/"

    def post(action, **values):
        result = seeded_client.post(path + action, headers={**headers, "Idempotency-Key": uuid4().hex}, json=values)
        assert result.status_code in (200, 201), result.text
        return result.json()

    def states():
        return [row["fulfillment"] for row in seeded_client.get(path + "followups", headers=headers).json()]

    with monkeypatch.context() as clock:
        for module in (audit, followups_router):
            clock.setattr(module, "now_second", lambda: yesterday)
        first = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                     promised_amount="60", previous_id=None, note="第一笔")
        other = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                     promised_amount="40", previous_id=first["id"], note="第二笔")
    today = now.date().isoformat()
    for amount in waivers:
        post("schedules/1/waive", amount=amount, waived_on=today, reason="协商减免")
    if backfill:
        post("payments", amount=backfill, paid_on=(yesterday.date() - timedelta(days=1)).isoformat(), pool_id=1)
        assert all(s["paid"] == "0.00" for s in states())
    assert [s["remaining"] for s in states()] == ["10.00", "60.00"]
    renewed = post("followups", result="承诺还款", promised_on=today, promised_amount="60",
                   previous_id=other["id"], rescheduled_from=first["id"], note="重新约期")
    current = states()
    assert current[0] == renewed["fulfillment"]
    assert [s["remaining"] for s in current] == ["60.00", "10.00", "0.00"]
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
    inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    missed = [r for r in inbox if r["notification_type"] == "INSTALLMENT_MISSED" and not r["read_at"]]
    assert len(missed) == 1 and missed[0]["message"].endswith("尚欠 10.00")
    post("payments", amount="25", paid_on=today, pool_id=1)
    current = states()
    assert [s["paid"] for s in current] == ["15.00", "10.00", "0.00"]
    assert [s["remaining"] for s in current] == ["45.00", "0.00", "0.00"]
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
    inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    assert not any(r["notification_type"] == "INSTALLMENT_MISSED" and not r["read_at"] for r in inbox)


@pytest.mark.parametrize("valid_paid", [0, 20])
def test_reversed_receipt_excluded_from_promises_reminders_and_pool(seeded_db, seeded_client, headers, monkeypatch, valid_paid):
    from uuid import uuid4
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.routers import followups_router
    from app.business.shared.installment_dates import latest_payment_date

    db = seeded_db
    now = now_second()
    yesterday = now - timedelta(days=1)
    order = _order(db, order_type="HS", account_id=_account(db, "legacy-reversal").id)
    _buy(db, order.id, "70")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=now.date() - timedelta(days=5))
    db.commit()
    path = f"/api/installments/{item.id}/"

    def post(action, **data):
        result = seeded_client.post(path + action, headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)
        assert result.status_code in (200, 201), result.text
        return result.json()

    with monkeypatch.context() as clock:
        for module in (audit, followups_router):
            clock.setattr(module, "now_second", lambda: yesterday)
        source = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                      promised_amount="60", previous_id=None, note="约定还款")["id"]
    if valid_paid:
        post("payments", amount=str(valid_paid), paid_on=yesterday.date().isoformat(), pool_id=1)
    def missed_notices():
        result = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert result.status_code == 200, result.text
        inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        return [n for n in inbox if n["notification_type"] == "INSTALLMENT_MISSED"]

    if valid_paid:
        original, = missed_notices()
        assert not original["read_at"]
    outstanding = str(60 - valid_paid)
    post("payments", amount=outstanding, paid_on=now.date().isoformat(), pool_id=2)
    if valid_paid:
        resolved, = missed_notices()
        assert resolved["read_at"]
    db.expire_all()
    # 模拟历史冲销后的合约及期次快照，原流水和操作审计均保留。
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no, Cashflow.pool_id == 2))
    db.add(Cashflow(flow_no="ZC88888", pool_id=2, occurred_on=now.date(), category="REVERSAL",
                    direction="OUT", amount=flow.amount, source_type="REVERSAL", source_id=flow.flow_no,
                    order_id=order.id, created_by="pytest", updated_by="pytest"))
    period = db.scalar(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == item.id,
                                                        InstallmentSchedule.period_no == 1))
    item.paid_amount = period.received_amount = valid_paid
    item.status = "ACTIVE" if valid_paid else "PENDING"
    period.status = "PARTIAL" if valid_paid else "PENDING"
    period.received_on = yesterday.date() if valid_paid else None
    db.commit()
    row, = seeded_client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"]
    assert row["last_payment_pool_id"] == (1 if valid_paid else None)
    reversed_op, = [op for op in row["operation_operators"] if op["flow_no"] == flow.flow_no]
    assert reversed_op["is_reversed"] and Decimal(reversed_op["amount"]) == flow.amount
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    receipts = [r for r in detail["detail_view"]["execution_rows"] if r["category"] == "INSTALLMENT"]
    assert any(r["action"] == "分期还款（已冲销）" and Decimal(r["amount"]) == flow.amount for r in receipts)
    assert sum(Decimal(r["amount"]) for r in receipts if r["action"] == "分期还款") == valid_paid
    target = path + "operation-operators/" + reversed_op["operation_key"]
    changed = seeded_client.put(target, headers=headers, json={"operator_user_ids": [2]})
    assert changed.status_code == 409, changed.text
    db.refresh(flow)
    assert flow.operator_user_ids != [2]
    assert latest_payment_date(db, item) == (yesterday.date() if valid_paid else None)
    promise, = seeded_client.get(path + "followups", headers=headers).json()
    assert promise["fulfillment"] == {"status": "已失约", "paid": f"{valid_paid}.00",
                                      "remaining": f"{outstanding}.00", "late": False}
    missed, = missed_notices()
    assert not missed["read_at"]
    if valid_paid:
        assert missed["id"] == original["id"]
    assert missed_notices() == [missed]
    assert missed["message"].endswith(f"尚欠 {outstanding}.00")
    read = seeded_client.post("/api/notifications/read", headers=headers,
                              json={"ids": [missed["id"]], "category": "contract"})
    assert read.status_code == 200 and read.json()["read_ids"] == [missed["id"]]
    manual, = missed_notices()
    assert manual["read_at"]
    renewed = post("followups", result="承诺还款", promised_on=now.date().isoformat(), promised_amount=outstanding,
                   previous_id=source, rescheduled_from=source, note="重新约期")
    assert renewed["fulfillment"]["remaining"] == f"{outstanding}.00"
    cancelled = post("cancel", cancelled_on=yesterday.date().isoformat(), reason="终止",
                     refund_amount=str(valid_paid), refund_pool_id=1 if valid_paid else None)
    assert cancelled["installment"]["status"] == "CANCELLED"


@pytest.mark.parametrize("recovery", [True, False])
def test_settlement_keeps_required_custom_fields_and_operation_note(seeded_db, seeded_client, headers, recovery):
    from uuid import uuid4
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    from app.business.installments.repayments.settlement import mark_default

    day = date.today()
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100",
                     first_due_on=day - timedelta(days=3))
    if recovery:
        mark_default(seeded_db, item.id, reason="失联", actor="pytest")
        inst_pay(seeded_db, item.id, amount="100", paid_on=day, pool_id=1, actor="pytest")
    create_order_form_field(seeded_db, order_type_code="INSTSETTLE", field_key="voucher", label="结清凭据",
                            actor="pytest", required=True)
    seeded_db.commit()
    data = {"paid_on": day.isoformat(), "note": "确认备注", "confirm_recovery": recovery}
    if not recovery:
        data["pool_id"] = 1
    url = f"/api/installments/{item.id}/settle-early"
    missing = seeded_client.post(url, json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "结清凭据" in missing.text
    result = seeded_client.post(url, json={**data, "form_extra": {"voucher": "结清明细"}},
                                headers={**headers, "Idempotency-Key": uuid4().hex})
    assert result.status_code == 200, result.text
    row, = seeded_client.get("/api/installments", params={"order_id": item.order_id}, headers=headers).json()["items"]
    assert row["status"] == "SETTLED" and row["form_extra"]["voucher"] == "结清明细"
    key = "CONFIRM_RECOVERY" if recovery else "SETTLE"
    op, = [op for op in row["operation_operators"] if op["operation_key"] == key]
    assert op["note"] == "确认备注" and op["form_extra"] == {"voucher": "结清明细"}
    assert len([op for op in row["operation_operators"] if op["flow_no"]]) == 1


def test_installment_action_details_keep_waiver_day_and_each_payment_extra(seeded_db, seeded_client, headers, monkeypatch):
    import io
    from uuid import uuid4
    from openpyxl import load_workbook
    from app.core.security import CurrentUser
    from app.business.installments.output_schema import InstallmentOut
    from app.business.installments.routers._router_shared import visible_replay
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    db = seeded_db
    day = date.today()
    waived = (day - timedelta(days=2)).isoformat()
    item = _contract(db, _order(db).id, down_payment="0", periods=1, per_period="100")
    create_order_form_field(db, order_type_code="INSTPAY", field_key="voucher", label="回款凭据",
                            actor="pytest", required=True)
    db.commit()

    def post(action, **payload):
        result = seeded_client.post(f"/api/installments/{item.id}/{action}", json=payload,
                                    headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code == 200, result.text

    post("schedules/1/waive", amount="10", waived_on=waived, reason="协商")
    for pool_id, value in enumerate(("第一笔回款", "第二笔回款"), 1):
        post("payments", amount="20", paid_on=day.isoformat(), pool_id=pool_id, form_extra={"voucher": value})
    row, = seeded_client.get("/api/installments", headers=headers).json()["items"]
    operations = row["operation_operators"]
    assert next(op["occurred_at"] for op in operations if op["operation_key"].startswith("WAIVE:"))[:10] == waived
    payments = sorted((op for op in operations if op["flow_no"]), key=lambda op: op["flow_no"])
    assert [op["form_extra"]["voucher"] for op in payments] == ["第一笔回款", "第二笔回款"]
    csv = seeded_client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")
    xlsx = seeded_client.get("/api/installments/export.xlsx", headers=headers)
    book = load_workbook(io.BytesIO(xlsx.content), read_only=True)
    supplement = str(list(book["补充明细"].values))
    for op in payments:
        for data in (csv, supplement):
            assert op["flow_no"] in data and op["form_extra"]["voucher"] in data
            assert data.count(op["form_extra"]["voucher"]) == 1

    # 收回第二个账户的可见权限后，旧响应和合约上的最近一次值也不得泄露该笔回款。
    monkeypatch.setattr(CurrentUser, "can_see_pool", lambda self, pool_id: pool_id == 1)
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    replay = visible_replay(db, InstallmentOut.model_validate(row), user)
    for data in (replay.model_dump_json(), seeded_client.get("/api/installments", headers=headers).text,
                 seeded_client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")):
        assert "第一笔回款" in data and "第二笔回款" not in data


def test_installment_notice_exact_contract_filter_preserves_manual_search(seeded_db, seeded_client, headers):
    import csv
    import io

    db = seeded_db
    order = _order(db, order_type="HS", account_id=_account(db, "notice-replacement").id)
    _buy(db, order.id, "70")
    first = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    inst_cancel(db, first.id, cancelled_on=TODAY, actor="pytest", reason="取消", refund_amount=Decimal("0"), refund_pool_id=None)
    _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="120")
    db.commit()
    url = "/api/installments"
    assert seeded_client.get(url, params={"keyword": first.inst_no}, headers=headers).json()["total"] == 2
    params = {"inst_no": first.inst_no}
    row, = seeded_client.get(url, params=params, headers=headers).json()["items"]
    assert row["id"] == first.id
    totals = seeded_client.get(url + "/totals", params=params, headers=headers).json()
    assert totals["total_count"] == 1 and Decimal(totals["total_remaining"]) == 0
    assert all(x["count"] == 0 for x in totals["reminders"].values())
    exported = seeded_client.get(url + "/export.csv", params=params, headers=headers).content.decode("utf-8-sig")
    assert len(list(csv.DictReader(io.StringIO(exported)))) == 1


def test_overdue_is_read_only_and_keeps_historical_audits(seeded_db, seeded_client, headers):
    """按实际到期日统计，无批量改写入口，历史审计继续可查。"""
    from app.shared.audit import record_audit

    first = date.today() - timedelta(days=45)
    item = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=2, per_period="50", first_due_on=first)
    record_audit(seeded_db, action="INSTALLMENT_OVERDUE", entity_type="installment", entity_id=item.inst_no,
                 actor="admin", after={"overdue_periods": 1})
    seeded_db.commit()
    status = item.status
    assert seeded_client.post("/api/installments/mark-overdue", headers=headers).status_code == 404
    assert "/api/installments/mark-overdue" not in seeded_client.app.openapi()["paths"]
    row, = seeded_client.get("/api/installments?status=OVERDUE", headers=headers).json()["items"]
    assert row["status"] == status and row["display_status"] == "OVERDUE"
    assert [s["period_no"] for s in row["schedules"] if s["display_status"] == "OVERDUE"] == [1, 2]
    assert {"default", "recover"} <= set(row["available_actions"])
    actions = [op for op in row["operation_operators"] if op["operation_key"].startswith("OVERDUE:")]
    assert len(actions) == 1 and actions[0]["historical_action"]


@pytest.mark.parametrize("action", ["delivery", "replay", "confirmation"])
def test_installment_delivery_and_non_cash_confirmation_access(seeded_db, seeded_client, headers, monkeypatch, action):
    """交付及重试要求分期查看权限，确认追偿结清不依赖历史收款账户。"""
    from uuid import uuid4
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "recovery-replay").id)
    _buy(db, order.id, "70")
    db.commit()
    day = (date.today() - timedelta(days=5)).isoformat()

    def post(path, key=None, **data):
        return client.post("/api/installments/" + path, headers={**headers, "Idempotency-Key": key or uuid4().hex},
                           json=data)

    sale = post("stock-sale", order_id=order.id, principal="100", periods=1, per_period="100",
                first_due_on=day, paid_on=day)
    assert sale.status_code == 201, sale.text
    path = str(sale.json()["id"]) + "/"
    assert post(path + "default", reason="逾期未还").status_code == 200
    assert post(path + "payments", amount="100", paid_on=day, pool_id=2).status_code == 200
    db.commit()

    def login(grants, pools):
        user = CurrentUser(id=1, username="admin", owner_scope="ALL", permissions=frozenset(grants),
                           pool_ids=frozenset(pools), legacy_grants=False)
        monkeypatch.setitem(client.app.dependency_overrides, get_current_user, lambda: user)

    grants = {"installment.read", "installment.settle", "order.event.post"}
    login(grants, {1, 2})
    key = uuid4().hex
    result = post(path + "settle-early", key, confirm_recovery=True, paid_on=day)
    assert result.status_code == 200, result.text
    assert result.json()["last_payment_pool_id"] == 2
    db.commit()
    if action == "confirmation":
        login(grants, {1})
        for route in ("settle-early/confirmation", "settle-early"):
            receipt = post(path + route, key, confirm_recovery=True, paid_on=day)
            assert receipt.status_code == 200, receipt.text
            data = receipt.json()
            assert data["status"] == "SETTLED" and data["last_payment_pool_id"] is None
            assert not any(op["flow_no"] for op in data["operation_operators"])
        assert len(db.scalars(select(Cashflow).where(Cashflow.source_id == sale.json()["inst_no"])).all()) == 1
        return
    delivery_key = uuid4().hex
    if action == "replay":
        assert post(path + "deliver", delivery_key, delivered_on=day, note="已换绑").status_code == 200
        db.commit()
    login({"order.read", "order.event.post"}, {1, 2})
    assert client.get("/api/installments", headers=headers).status_code == 403
    assert post(path + "deliver", delivery_key, delivered_on=day, note="已换绑").status_code == 403
    assert db.get(Installment, sale.json()["id"]).status == ("DELIVERED" if action == "replay" else "SETTLED")


@pytest.mark.parametrize("action", ["deliver", "cancel", "recover"])
def test_contract_history_fields_and_export_follow_each_action(seeded_client, seeded_db, headers, action, monkeypatch):
    """分期违约、追偿、交付或处置用同名字段时，逐条查看和导出仍能还原。"""
    import io
    from uuid import uuid4
    from openpyxl import load_workbook
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    db = seeded_db
    order = _order(db, order_type="HS", account_id=_account(db, "distinct-actions").id)
    _buy(db, order.id, "70")
    day = date.today() - timedelta(days=8)
    for scope in ("INSTPAY", "INSTDEFAULT", "INSTSETTLE", "INSTDELIVER", "INSTCANCEL", "INSTRECOVER"):
        create_order_form_field(db, order_type_code=scope, field_key="voucher", label="凭据", actor="pytest", required=True)
    db.commit()

    def post(route, value=None, **values):
        if value:
            values["form_extra"] = {"voucher": value}
        response = seeded_client.post("/api/installments/" + route, json=values,
                                      headers={**headers, "Idempotency-Key": uuid4().hex})
        assert response.status_code in (200, 201), response.text
        return response.json()

    contract = post("stock-sale", order_id=order.id, principal="100", down_payment="0", periods=1, per_period="100",
                    paid_on=day.isoformat(), first_due_on=day.isoformat())
    path = str(contract["id"]) + "/"

    def listing():
        return seeded_client.get("/api/installments", headers=headers).json()["items"][0]

    def exports():
        csv = seeded_client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")
        response = seeded_client.get("/api/installments/export.xlsx", headers=headers)
        book = load_workbook(io.BytesIO(response.content), read_only=True)
        return csv, str(list(book["分期合约"].values)), str(list(book["补充明细"].values))

    expected = {"PAY": "独立收款凭据"}
    if action != "cancel":
        post(path + "default", "独立违约凭据", reason="未按期还款")
        expected["DEFAULT"] = "独立违约凭据"
    post(path + "payments", expected["PAY"], amount="100" if action == "deliver" else "20",
         paid_on=(day + timedelta(days=1)).isoformat(), pool_id=1)
    business_day = (day + timedelta(days=3)).isoformat()
    if action == "deliver":
        assert listing()["status"] == "DEFAULTED"
        assert all("待确认结清" in output for output in exports()[:2])
        post(path + "settle-early", "独立确认凭据", paid_on=business_day, confirm_recovery=True)
        post(path + action, "独立交付凭据", delivered_on=business_day, note="凭证")
        expected.update(CONFIRM_RECOVERY="独立确认凭据", DELIVER="独立交付凭据")
    elif action == "cancel":
        post(path + action, "独立终止凭据", cancelled_on=business_day, refund_amount="20", refund_pool_id=2, reason="协商")
        expected["CANCEL"] = "独立终止凭据"
    else:
        post(path + action, "独立回收凭据", occurred_on=business_day, recovery_cost="30", note="登记回收")
        expected["RECOVER"] = "独立回收凭据"
    ops = {op["operation_key"].split(":")[0]: op for op in listing()["operation_operators"]}
    for key, value in expected.items():
        assert ops[key]["form_extra"] == {"voucher": value}
    csv, _, supplemental = exports()
    for value in expected.values():
        assert value in csv and value in supplemental
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    actions = {r["action"]: r for r in detail["detail_view"]["execution_rows"] if r["category"] == "INSTALLMENT"}
    if action != "cancel":
        assert "登记违约" in actions and "登记坏账" not in actions
    label = {"deliver": "确认追偿结清", "cancel": "取消分期退款", "recover": "分期回收"}[action]
    assert actions[label]["occurred_at"][:10] == business_day
    if action == "cancel":
        from app.core.security import CurrentUser

        # 终止表单字段存于操作审计。失去退款账户权限后，合约最近值不能绕过逐笔权限。
        monkeypatch.setattr(CurrentUser, "can_see_pool", lambda self, pool_id: pool_id == 1)
        hidden = listing()
        assert all(op["operation_key"] != "CANCEL" for op in hidden["operation_operators"])
        for data in (str(hidden), *exports()[::2]):
            assert "独立收款凭据" in data and "独立终止凭据" not in data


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


@pytest.mark.parametrize("legacy", [False, True])
def test_early_settlement_details_follow_receipt_access(seeded_db, seeded_client, headers, monkeypatch, legacy):
    """提前结清及其历史凭据按各次收款账户过滤，合约、回放和导出均不能泄露隐藏账户内容。"""
    import io
    from uuid import uuid4
    from openpyxl import load_workbook
    from app.business.installments.output_schema import InstallmentOut
    from app.business.installments.routers._router_shared import visible_replay
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    from app.core.security import CurrentUser
    from app.domain.foundation import AuditLog
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "settlement-access").id)
    _buy(db, order.id, "70")
    create_order_form_field(db, order_type_code="INSTSETTLE", field_key="voucher", label="结清凭据",
                            actor="pytest", required=True)
    db.commit()
    day = date.today().isoformat()

    def post(path, **data):
        result = client.post("/api/installments/" + path, json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code in (200, 201), result.text
        return result.json()

    item = post("stock-sale", order_id=order.id, principal="100", periods=2, per_period="50",
                first_due_on=day, paid_on=day)
    path = f"{item['id']}/settle-early"
    first = post(path, paid_on=day, pool_id=2, form_extra={"voucher": "账户二凭据"}, note="账户二备注")
    if legacy:
        log = db.scalar(select(AuditLog).where(AuditLog.entity_id == item["inst_no"],
                                                AuditLog.action == "INSTALLMENT_EARLY_SETTLE"))
        log.after_json = {k: v for k, v in log.after_json.items() if k != "pool_id"}
        db.commit()

    def check(snapshot, allowed=None):
        user = CurrentUser(id=1, username="reader", owner_scope="ALL", pool_ids=frozenset({1}),
                           permissions=frozenset({"installment.read", "installment.export", "order.update"}), legacy_grants=False)
        with monkeypatch.context() as patch:
            patch.setitem(client.app.dependency_overrides, get_current_user, lambda: user)
            listing = client.get("/api/installments", headers=headers).json()["items"][0]
            csv = client.get("/api/installments/export.csv", headers=headers).content.decode("utf-8-sig")
            xlsx = client.get("/api/installments/export.xlsx", headers=headers)
            book = load_workbook(io.BytesIO(xlsx.content), read_only=True)
            replay = visible_replay(db, InstallmentOut.model_validate(snapshot), user)
            for data in (str(listing), csv, str(list(book["补充明细"].values)), replay.model_dump_json()):
                assert "账户二凭据" not in data and "账户二备注" not in data
                if allowed:
                    assert allowed in data
            assert all(not op["operation_key"].startswith("SETTLE:history:") for op in listing["operation_operators"])
            if not allowed:
                edited = client.put(f"/api/installments/{item['id']}/operation-operators/SETTLE",
                                    headers=headers, json={"operator_user_ids": [2]})
                assert edited.status_code == 404, edited.text

    assert first["form_extra"]["voucher"] == "账户二凭据"
    check(first)
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item["inst_no"]).order_by(Cashflow.id))
    edited = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "30", "expected": {"amount": "50.00"}}],
    })
    assert edited.status_code == 200, edited.text
    second = post(path, paid_on=day, pool_id=1, form_extra={"voucher": "账户一凭据"}, note="补收")
    assert any(op["historical_action"] and op["note"] == "账户二备注" for op in second["operation_operators"])
    check(second, "账户一凭据")
    assert "账户二凭据" not in visible_replay(db, InstallmentOut.model_validate(first),
        CurrentUser(id=1, username="reader", pool_ids=frozenset({1}))).model_dump_json()


def test_order_and_stock_lists_respect_installment_read(seeded_db, seeded_client, headers, monkeypatch):
    """订单与库存独立查看权限不授予分期本金、实收、期数或合约状态。"""
    from uuid import uuid4
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "ledger-permission").id)
    _buy(db, order.id, "70")
    db.commit()
    day = date.today().isoformat()
    result = client.post("/api/installments/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex},
                         json={"order_id": order.id, "principal": "200", "down_payment": "50", "periods": 1,
                               "per_period": "150", "first_due_on": day, "paid_on": day, "pool_id": 1})
    assert result.status_code == 201, result.text

    def check(path, permission):
        with monkeypatch.context() as patch:
            reader = CurrentUser(id=1, username="reader", owner_scope="ALL", roles=(),
                                 permissions=frozenset({permission}), legacy_grants=False)
            patch.setitem(client.app.dependency_overrides, get_current_user, lambda: reader)
            assert client.get("/api/installments", headers=headers).status_code == 403
            response = client.get(path, headers=headers)
            assert response.status_code == 200, response.text
            row, = response.json()["items"]
            data = row.get("order", row)
            assert data["id"] == order.id
            assert all(data.get("installment_" + key) is None
                       for key in ("principal", "paid", "periods", "status", "display_status"))
        visible, = client.get(path, headers=headers).json()["items"]
        assert visible.get("order", visible)["installment_paid"] == "50.00"

    check("/api/orders", "order.read")
    cancelled = client.post(f"/api/installments/{result.json()['id']}/cancel",
                            headers={**headers, "Idempotency-Key": uuid4().hex},
                            json={"cancelled_on": day, "refund_amount": "50", "refund_pool_id": 1, "reason": "回库"})
    assert cancelled.status_code == 200, cancelled.text
    check("/api/orders", "order.read")
    check("/api/stocks/inventory/ledger", "inventory.read")


def test_pending_recovery_status_across_contract_order_and_customer(seeded_db, seeded_client, headers):
    """追偿收齐时各入口统一显示待确认结清，原违约状态保留至经办人确认。"""
    from uuid import uuid4
    from app.customers.profiles.customer_detail import get_customer_detail

    db, client = seeded_db, seeded_client
    order = _order(db, order_type="HS", account_id=_account(db, "recovery-status").id)
    _buy(db, order.id, "70")
    db.commit()
    day = (date.today() - timedelta(days=3)).isoformat()

    def post(path, **data):
        result = client.post("/api/installments/" + path, json=data, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert result.status_code in (200, 201), result.text
        return result.json()

    contract = post("stock-sale", order_id=order.id, principal="100", periods=1, per_period="100",
                    first_due_on=day, paid_on=day, customer_input={"display_name": "追偿状态", "role": "BUYER"})
    path = f"{contract['id']}/"
    buyer = contract["order"]["party_customers"][0]["id"]
    post(path + "default", reason="未付款")

    def check(status, displayed):
        listing, = client.get("/api/installments", headers=headers).json()["items"]
        ledger, = client.get("/api/orders", headers=headers).json()["items"]
        detail, = get_customer_detail(db, buyer)["installments"]
        assert listing["status"] == ledger["installment_status"] == detail["status"] == status
        assert listing["display_status"] == ledger["installment_display_status"] == detail["display_status"] == displayed

    post(path + "payments", paid_on=day, pool_id=1, amount="40")
    check("DEFAULTED", "DEFAULTED")
    post(path + "payments", paid_on=day, pool_id=1, amount="60")
    check("DEFAULTED", "RECOVERY_PENDING")
    post(path + "settle-early", paid_on=day, confirm_recovery=True)
    check("SETTLED", "SETTLED")
