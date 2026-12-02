"""DEPOSIT-01 finance HTTP API 契约：TestFinanceApi 拆出（20 tests）。"""

from __future__ import annotations

from _deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import event, select

from app.business.inventory.account_create import create_account
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.foundation import Pool
from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.form_config import OrderFormField
from app.finance.cashflow.reads.list import list_cashflows
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.deposits.writes import create_deposit
from app.finance.deposits.lifecycle import lose_deposit, return_deposit
from app.finance.deposits.reads import list_deposits
from app.finance.rebate.rebate_create import create_rebate
from app.finance.transfers.transfer_create import create_transfer
from app.finance.transfers.transfer_repair import repair_transfer
from app.finance.reconciliation.create import create_reconciliation
from app.finance.reconciliation.resolve import resolve_reconciliation
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.finance.balances import pool_balance

TODAY = date(2026, 10, 4)


@pytest.mark.parametrize("endpoint, field", [
    ("/api/cashflows", "pool_id"),
    ("/api/transfers", "source_pool_id"),
    ("/api/transfers", "target_pool_id"),
    ("/api/deposits", "pool_id"),
    ("/api/reconciliations", "pool_id"),
])
def test_finance_writes_reject_boolean_pool_without_ledger_changes(seeded_client, seeded_db, headers, endpoint, field):
    from sqlalchemy import func
    from app.domain.trade_models.cashflow import BalanceSnapshot, Reconciliation
    from app.domain.trade_models.deposit_rebate import Deposit

    create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", category="OTHER", amount="200", actor="pytest")
    payloads = {
        "/api/cashflows": {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "OUT", "category": "OTHER", "amount": "10"},
        "/api/transfers": {"source_pool_id": 1, "target_pool_id": 2, "occurred_on": TODAY.isoformat(), "amount": "10"},
        "/api/deposits": {"pool_id": 1, "amount": "10", "paid_on": TODAY.isoformat(), "counterparty_id": deposit_counterparty(seeded_db)},
        "/api/reconciliations": {"pool_id": 1, "reconciled_on": TODAY.isoformat(), "account_label": "核对", "statement_balance": "200"},
    }
    payload = payloads[endpoint]
    payload[field] = True
    before = {model: seeded_db.scalar(select(func.count()).select_from(model)) for model in (Cashflow, Deposit, Reconciliation, BalanceSnapshot)}
    response = seeded_client.post(endpoint, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert response.status_code == 422, response.text
    assert field in response.text
    assert {model: seeded_db.scalar(select(func.count()).select_from(model)) for model in before} == before


@pytest.mark.parametrize("invalid_pool", [True, 2147483648])
def test_related_funding_requests_reject_invalid_account_ids(invalid_pool):
    from pydantic import ValidationError
    from app.business.installments.creation.create_schema import StockSaleIn as InstallmentSaleIn
    from app.business.installments.operation_schema import EarlySettlementIn, PaymentIn
    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.actions.stock_sale_schema import StockSaleIn
    from app.business.shared.order_detail.editing.schemas import ExecutionCashflowEditItem
    from app.finance.cashflow_schemas import CashflowUpdate, OrderCashflowDetailSnapshot
    from app.finance.transfers.transfer_schemas import TransferRepair

    cases = [
        (PaymentIn, {"amount": "1", "paid_on": TODAY, "pool_id": True}, "pool_id"),
        (EarlySettlementIn, {"paid_on": TODAY, "pool_id": True}, "pool_id"),
        (StockSaleIn, {"amount": "1", "occurred_on": TODAY, "pool_id": True}, "pool_id"),
        (InstallmentSaleIn, {"order_id": 1, "periods": 1, "first_due_on": TODAY, "paid_on": TODAY, "pool_id": True}, "pool_id"),
        (InventoryOffsaleIn, {"reason": "测试", "occurred_on": TODAY, "unlisted_at": "2026-10-04T12:00:00", "pool_id": True}, "pool_id"),
        (ExecutionCashflowEditItem, {"flow_no": "SR00001", "expected": {}, "pool_id": True}, "pool_id"),
        (CashflowUpdate, {"pool_id": True, "occurred_on": TODAY, "direction": "OUT", "category": "OTHER", "amount": "1"}, "pool_id"),
        (OrderCashflowDetailSnapshot, {"pool_id": True, "amount": "1", "created_at": "2026-10-04T12:00:00", "operator_user_ids": [], "note": ""}, "pool_id"),
        (TransferRepair, {"counterpart_pool_id": True, "reason": "测试"}, "counterpart_pool_id"),
    ]
    for model, payload, field in cases:
        payload[field] = invalid_pool
        with pytest.raises(ValidationError) as exc:
            model.model_validate(payload)
        assert any(error["loc"] == (field,) for error in exc.value.errors()), model.__name__


def test_finance_lists_show_creator_display_name_without_changing_business_operators(seeded_client, seeded_db, headers):
    from app.domain.users import User

    creator = seeded_db.get(User, 1)
    creator.display_name = "小轩"
    flow = create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", category="OTHER", amount="25", actor=creator.username)
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="10", paid_on=TODAY, actor=creator.username, operator_user_ids=[2])
    seeded_db.commit()
    flows = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    deposits = seeded_client.get("/api/deposits/page", headers=headers).json()["items"]
    assert next(row for row in flows if row["flow_no"] == flow.flow_no)["operator"] == "小轩"
    row = next(row for row in deposits if row["id"] == deposit.id)
    assert row["operator"] == "小轩"
    assert row["action_history"][0]["operator_user_ids"] == [2]
    assert row["action_history"][0]["operator"] == "小轩"


def test_deposit_available_actions_follow_lifecycle(seeded_client, seeded_db, headers):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY, actor="pytest")

    def actions():
        response = seeded_client.get("/api/deposits/page", headers=headers)
        assert response.status_code == 200, response.text
        return next(row["available_actions"] for row in response.json()["items"] if row["id"] == deposit.id)

    assert set(actions()) == {"EDIT", "CANCEL", "RETURN", "LOSS"}
    lose_deposit(seeded_db, deposit.id, amount="30", lost_on=TODAY,
                 category="OTHER", reason="损失", actor="pytest")
    assert set(actions()) == {"RETURN", "LOSS"}
    return_deposit(seeded_db, deposit.id, amount="70", released_on=TODAY, actor="pytest")
    assert actions() == []


def test_deposit_loss_rejects_cancel_system_category(seeded_db):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY, actor="pytest")
    with pytest.raises(Validation, match="押金损失费用分类不能使用系统分类"):
        lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY,
                     category="deposit_cancel", reason="损失", actor="pytest")
    assert deposit.lost_amount == Decimal("0")


def test_deposit_loss_with_historical_cancel_category_remains_loss_in_history(seeded_client, seeded_db, headers):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY, actor="pytest")
    loss = lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY,
                        category="OTHER", reason="损失", actor="pytest")
    loss.category = "DEPOSIT_CANCEL"
    seeded_db.flush()
    response = seeded_client.get("/api/deposits/page", headers=headers)
    assert response.status_code == 200, response.text
    item = next(row for row in response.json()["items"] if row["id"] == deposit.id)
    assert [row["action"] for row in item["action_history"]] == ["HOLD", "LOSS"]
    assert item["action_history"][1]["flow_no"] == loss.flow_no


def test_deposit_partial_actions_keep_each_flow_operator(seeded_client, seeded_db, headers):
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=TODAY,
                             actor="pytest", operator_user_ids=[1])
    return_deposit(seeded_db, deposit.id, amount="20", released_on=TODAY,
                   actor="pytest", operator_user_ids=[1])
    return_deposit(seeded_db, deposit.id, amount="30", released_on=TODAY,
                   actor="pytest", operator_user_ids=[2])
    loss = lose_deposit(seeded_db, deposit.id, amount="10", lost_on=TODAY,
                        category="OTHER", reason="损失", actor="pytest", operator_user_ids=[1, 2])

    response = seeded_client.get("/api/deposits/page", headers=headers)
    assert response.status_code == 200, response.text
    item = next(row for row in response.json()["items"] if row["id"] == deposit.id)
    history = item["action_history"]
    assert [(row["action"], row["operator_user_ids"]) for row in history] == [
        ("HOLD", [1]), ("RETURN", [1]), ("RETURN", [2]), ("LOSS", [1, 2]),
    ]
    assert history[-1]["flow_no"] == loss.flow_no
    cashflows = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    recorded = {row["flow_no"]: row["operator_user_ids"] for row in cashflows}
    assert all(recorded[row["flow_no"]] == row["operator_user_ids"] for row in history)


def test_reconciliation_and_snapshots_require_finance_read_even_with_pool_access(seeded_client, seeded_db, headers):
    from app.settings.auth.session import get_current_user

    create_reconciliation(seeded_db, pool_id=1, reconciled_on=TODAY,
                          account_label="权限测试", statement_balance="0", actor="pytest")
    employee = CurrentUser.build(id=6, username="employee", roles=["EMPLOYEE"], pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: employee
    try:
        for path in ("/api/reconciliations/page", "/api/balance-snapshots"):
            response = seeded_client.get(path, headers=headers, params={"pool_id": 1})
            assert response.status_code == 403, (path, response.text)
        response = seeded_client.get("/api/reconciliations/preview", headers=headers, params={"pool_id": 1, "reconciled_on": "2026-10-04"})
        assert response.status_code == 403
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)
    assert seeded_client.get("/api/reconciliations/page", headers=headers, params={"pool_id": 1}).status_code == 200


def test_reconciliation_preview_respects_pool_scope(seeded_client, headers):
    from app.settings.auth.session import get_current_user

    scoped = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="SELF", pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: scoped
    try:
        params = {"pool_id": 2, "reconciled_on": TODAY.isoformat()}
        assert seeded_client.get("/api/reconciliations/preview", headers=headers, params=params).status_code == 404
        params["pool_id"] = 1
        assert seeded_client.get("/api/reconciliations/preview", headers=headers, params=params).status_code == 200
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("kind", ["deposit", "reconciliation"])
def test_finance_lists_batch_operation_operators(seeded_client, seeded_db, headers, kind):
    pool = _pool(seeded_db, "pool_01")
    records = []
    for i in range(3):
        if kind == "deposit":
            item = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("10"),
                                  paid_on=TODAY, actor="pytest", operator_user_ids=[1, 2])
        else:
            item = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=TODAY.replace(day=i + 1),
                                         statement_balance=Decimal("1"), reason="差异",
                                         actor="pytest", operator_user_ids=[1, 2])
        records.append(item)
    if kind == "reconciliation":
        resolve_reconciliation(seeded_db, records[0].id, actor="pytest", reason="已核对", operator_user_ids=[2])
    seeded_db.flush()
    operator_queries = []

    def count_queries(_conn, _cursor, statement, _params, _context, _many):
        if "from business_operation_operators" in statement.lower():
            operator_queries.append(statement)

    engine = seeded_db.get_bind()
    event.listen(engine, "before_cursor_execute", count_queries)
    try:
        response = seeded_client.get(f"/api/{'deposits' if kind == 'deposit' else 'reconciliations'}/page", headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", count_queries)
    assert response.status_code == 200, response.text
    outputs = {row["id"]: row["operation_operators"] for row in response.json()["items"]}
    assert set(outputs) == {item.id for item in records}
    for item in records:
        assert any(op["operation_key"] == "CREATE" and op["operator_user_ids"] == [1, 2] for op in outputs[item.id])
    if kind == "reconciliation":
        assert any(op["operation_key"] == "RESOLVE" and op["operator_user_ids"] == [2] for op in outputs[records[0].id])
    assert len(operator_queries) == 1
    endpoint = "deposits" if kind == "deposit" else "reconciliations"
    first = seeded_client.get(f"/api/{endpoint}/page", headers=headers, params={"limit": 2, "offset": 0})
    second = seeded_client.get(f"/api/{endpoint}/page", headers=headers, params={"limit": 2, "offset": 2})
    assert first.status_code == second.status_code == 200
    assert first.json()["total"] == second.json()["total"] == 3
    assert len(first.json()["items"]) == 2
    assert len(second.json()["items"]) == 1
    assert {row["id"] for row in first.json()["items"] + second.json()["items"]} == set(outputs)
    for row in first.json()["items"] + second.json()["items"]:
        assert row["operation_operators"] == outputs[row["id"]]
    from app.finance.routers import deposits_router, reconciliation_router
    dependency = (deposits_router if kind == "deposit" else reconciliation_router).read_access.dependency
    scoped = CurrentUser(id=1, username="admin", roles=(), permissions=frozenset(),
                         pool_ids=frozenset(), owner_scope="SELF")
    seeded_client.app.dependency_overrides[dependency] = lambda: scoped
    try:
        hidden = seeded_client.get(f"/api/{endpoint}/page", headers=headers, params={"pool_id": pool.id})
        assert hidden.status_code == 200
        assert hidden.json()["items"] == []
        assert hidden.json()["total"] == 0
    finally:
        seeded_client.app.dependency_overrides.pop(dependency, None)


def _pool(seeded_db, code: str) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == code))
    assert pool is not None
    return pool


def _active_order(seeded_db) -> int:
    account = create_account(
        seeded_db,
        game_account=f"finance-active-{uuid4().hex[:10]}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("500"),
        occurred_on=TODAY, actor="pytest",
    )
    return order.id


def test_rebate_receipt_cannot_be_voided_through_generic_cashflow_reversal(seeded_client, seeded_db, headers):
    order_id = _active_order(seeded_db)
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY",
                           amount="50", collected_on=TODAY, actor="pytest")
    from app.domain.trade_models.order import OrderEvent
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))

    response = seeded_client.post(f"/api/cashflows/{flow.id}/reverse", headers=headers,
                                  json={"reversed_on": TODAY.isoformat(), "reason": "尝试作废返点"})
    assert response.status_code == 422, response.text
    assert "返点不可冲销" in response.text
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no)) is None
    assert rebate.amount == Decimal("50.00")


class TestFinanceApi:
    @pytest.mark.parametrize(("action", "scope", "dependency"), [
        ("deposit", "FUNDDEPOSIT", "pool_id"),
        ("deposit-edit", "FUNDDEPOSIT", "pool_id"),
        ("transfer", "FUNDTRANSFER", "source_pool_id"),
        ("reconcile", "FUNDRECON", "account_label"),
        ("resolve", "FUNDCLEAR", "reason"),
        ("return", "FUNDRELEASE", "released_on"),
        ("loss", "FUNDLOSS", "category"),
        ("cancel", "FUNDCANCEL", "reason"),
    ])
    def test_finance_conditional_custom_fields_follow_form_values(
        self, seeded_client, seeded_db, headers, action, scope, dependency,
    ):
        pool = _pool(seeded_db, "pool_01")
        if action == "transfer":
            target = _pool(seeded_db, "pool_02")
            create_cashflow(seeded_db, pool_id=pool.id, occurred_on=TODAY, direction="IN",
                            category="OTHER", amount=Decimal("200"), actor="pytest")
            url = "/api/transfers"
            payload = {"source_pool_id": pool.id, "target_pool_id": target.id,
                       "amount": "10", "occurred_on": TODAY.isoformat()}
        elif action in {"deposit", "deposit-edit"}:
            payload = {"pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(),
                       "counterparty_id": deposit_counterparty(seeded_db)}
            if action == "deposit":
                url = "/api/deposits"
            else:
                deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"),
                                         paid_on=TODAY, actor="pytest")
                url = f"/api/deposits/{deposit.id}"
        elif action == "reconcile":
            url = "/api/reconciliations"
            payload = {"pool_id": pool.id, "reconciled_on": TODAY.isoformat(),
                       "statement_balance": "0", "account_label": "对账账户"}
        elif action == "resolve":
            created = seeded_client.post("/api/reconciliations", headers=headers, json={
                "pool_id": pool.id, "reconciled_on": TODAY.isoformat(),
                "statement_balance": "1", "reason": "差异",
            })
            assert created.status_code == 201, created.text
            url = f"/api/reconciliations/{created.json()['id']}/resolve"
            payload = {"reason": "核对完成"}
        else:
            deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"),
                                     paid_on=TODAY, actor="pytest")
            if action == "return":
                url = f"/api/deposits/{deposit.id}/returns"
                payload = {"amount": "30", "released_on": TODAY.isoformat()}
            elif action == "loss":
                url = f"/api/deposits/{deposit.id}/losses"
                payload = {"amount": "30", "lost_on": TODAY.isoformat(),
                           "category": "违约损失", "reason": "押金未返还"}
            else:
                url = f"/api/deposits/{deposit.id}/cancel"
                payload = {"reason": "登记错误", "cancelled_on": TODAY.isoformat()}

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
        request = seeded_client.put if action == "deposit-edit" else seeded_client.post
        missing = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "条件凭据" in missing.text

        spoofed = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {dependency: ""}})
        assert spoofed.status_code == 422, spoofed.text
        assert "条件凭据" in spoofed.text

        saved = request(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"receipt": "凭据A"}})
        assert saved.status_code == (201 if action in {"deposit", "transfer", "reconcile"} else 200), saved.text
        if action == "transfer":
            assert all(flow["form_extra"]["receipt"] == "凭据A" for flow in saved.json()["cashflows"])
        else:
            assert saved.json()["form_extra"]["receipt"] == "凭据A"

    def test_deposit_edit_preserves_existing_fields_and_validates_clear(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest",
            form_extra={"receipt": "原始凭据", "past_action": "历史信息"},
        )
        core_field = create_order_form_field(seeded_db, order_type_code="FUNDDEPOSIT", field_key="pool_id",
                                             label="资金账户", actor="pytest")
        core_field.is_custom = False
        seeded_db.flush()
        create_order_form_field(
            seeded_db, order_type_code="FUNDDEPOSIT", field_key="receipt", label="条件凭据", actor="pytest",
            required_when={"field": "pool_id", "op": "filled"},
        )
        seeded_db.commit()
        payload = {"pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(),
                   "counterparty_id": deposit.counterparty_id}
        url = f"/api/deposits/{deposit.id}"
        saved = seeded_client.put(url, headers=headers, json=payload)
        assert saved.status_code == 200, saved.text
        assert saved.json()["form_extra"] == {"receipt": "原始凭据", "past_action": "历史信息"}
        changed = seeded_client.put(url, headers=headers, json={**payload, "form_extra": {"receipt": "更新凭据"}})
        assert changed.status_code == 200, changed.text
        assert changed.json()["form_extra"] == {"receipt": "更新凭据", "past_action": "历史信息"}
        cleared = seeded_client.put(url, headers=headers, json={**payload, "form_extra": {"receipt": ""}})
        assert cleared.status_code == 422, cleared.text
        assert "条件凭据" in cleared.text

    def test_deposit_condition_is_optional_when_account_does_not_match(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        other = _pool(seeded_db, "pool_02")
        core_field = create_order_form_field(seeded_db, order_type_code="FUNDDEPOSIT", field_key="pool_id",
                                             label="资金账户", actor="pytest")
        core_field.is_custom = False
        seeded_db.flush()
        create_order_form_field(
            seeded_db, order_type_code="FUNDDEPOSIT", field_key="receipt", label="条件凭据", actor="pytest",
            required_when={"field": "pool_id", "op": "eq", "values": [str(other.id)]},
        )
        seeded_db.commit()
        response = seeded_client.post("/api/deposits", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(),
            "counterparty_id": deposit_counterparty(seeded_db),
        })
        assert response.status_code == 201, response.text

    def test_deposit_edit_can_clear_optional_number(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest",
            form_extra={"optional_number": 17},
        )
        create_order_form_field(seeded_db, order_type_code="FUNDDEPOSIT", field_key="optional_number",
                                label="可选数字", field_type="NUMBER", actor="pytest")
        seeded_db.commit()
        saved = seeded_client.put(f"/api/deposits/{deposit.id}", headers=headers, json={
            "pool_id": pool.id, "amount": "100", "paid_on": TODAY.isoformat(), "form_extra": {},
            "counterparty_id": deposit.counterparty_id,
        })
        assert saved.status_code == 200, saved.text
        assert saved.json()["form_extra"] is None

    @pytest.mark.parametrize(("action", "scope"), [
        ("return", "FUNDRELEASE"), ("cancel", "FUNDCANCEL"), ("resolve", "FUNDCLEAR"),
    ])
    def test_finance_action_requires_its_custom_fields(self, seeded_client, seeded_db, headers, action, scope):
        pool = _pool(seeded_db, "pool_01")
        if action == "resolve":
            created = seeded_client.post("/api/reconciliations", headers=headers, json={
                "pool_id": pool.id, "reconciled_on": TODAY.isoformat(), "statement_balance": "1", "reason": "差异",
            })
            assert created.status_code == 201, created.text
            url = f"/api/reconciliations/{created.json()['id']}/resolve"
            payload = {"reason": "核对完成"}
        else:
            deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, amount=Decimal("100"),
                                     paid_on=TODAY, actor="pytest")
            if action == "return":
                url = f"/api/deposits/{deposit.id}/returns"
                payload = {"amount": "30", "released_on": TODAY.isoformat()}
            else:
                url = f"/api/deposits/{deposit.id}/cancel"
                payload = {"reason": "登记错误", "cancelled_on": TODAY.isoformat()}
        create_order_form_field(seeded_db, order_type_code=scope, field_key="receipt",
                                label="操作凭据", required=True, actor="pytest")
        seeded_db.commit()
        missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
        assert missing.status_code == 422, missing.text
        assert "操作凭据" in missing.text
        saved = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**payload, "form_extra": {"receipt": "凭据A"}})
        assert saved.status_code == 200, saved.text
        assert saved.json()["form_extra"]["receipt"] == "凭据A"

    def test_reconciliation_endpoints_snapshot_and_resolve(
        self, seeded_client, seeded_db, headers
    ):
        invest = _pool(seeded_db, "pool_01")
        flow = Cashflow(
            flow_no="CF-RECON-API-1",
            pool_id=invest.id,
            occurred_on=TODAY,
            category="OTHER",
            direction="IN",
            amount=Decimal("100.00"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(flow)
        seeded_db.flush()

        created = seeded_client.post(
            "/api/reconciliations",
            json={
                "pool_id": 1,
                "reconciled_on": TODAY.isoformat(),
                "account_label": "招商银行卡",
                "statement_balance": "90.00",
                "unmatched_flow_ids": [flow.id],
                "reason": "手续费未入账",
            },
            headers=headers,
        )
        assert created.status_code == 201, created.text
        item = created.json()
        assert item["system_balance"] == "100.00"
        assert item["difference"] == "-10.00"
        assert item["unmatched_flow_ids"] == [flow.id]
        assert item["operator"] == "admin"
        assert item["created_at"]

        listed = seeded_client.get(
            "/api/reconciliations/page",
            params={"pool_id": invest.id},
            headers=headers,
        )
        assert listed.status_code == 200, listed.text
        assert listed.json()["items"][0]["id"] == item["id"]

        resolved = seeded_client.post(
            f"/api/reconciliations/{item['id']}/resolve",
            json={"reason": "已核实银行手续费"},
            headers=headers,
        )
        assert resolved.status_code == 200, resolved.text
        assert resolved.json()["status"] == "RESOLVED"

    def test_balance_snapshot_endpoint(self, seeded_client, seeded_db, headers):
        """FIN-01-05：对账后可从只读端点查到当日固化余额。"""
        invest = _pool(seeded_db, "pool_01")
        seeded_db.add(
            Cashflow(
                flow_no="CF-SNAPSHOT-API-1",
                pool_id=invest.id,
                occurred_on=TODAY,
                category="OTHER",
                direction="IN",
                amount=Decimal("500.00"),
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()
        created = seeded_client.post(
            "/api/reconciliations",
            json={
                "pool_id": invest.id,
                "reconciled_on": TODAY.isoformat(),
                "account_label": "快照端点测试",
                "statement_balance": "500.00",
            },
            headers=headers,
        )
        assert created.status_code == 201, created.text

        snaps = seeded_client.get(
            "/api/balance-snapshots",
            params={"pool_id": invest.id},
            headers=headers,
        )
        assert snaps.status_code == 200, snaps.text
        rows = [s for s in snaps.json() if s["snapshot_on"] == TODAY.isoformat()]
        assert len(rows) == 1
        assert rows[0]["balance"] == "500.00"
        assert rows[0]["reconciliation_id"] == created.json()["id"]

    def test_manual_cashflow_create_and_reverse_endpoints(
        self, seeded_client, seeded_db, headers
    ):
        created = seeded_client.post(
            "/api/cashflows",
            json={
                "pool_id": 1,
                "occurred_on": TODAY.isoformat(),
                "direction": "OUT",
                "category": "OPERATING",
                "amount": "25.00",
                "note": "接口测试费用",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 201, created.text
        flow = created.json()
        assert "status" not in flow

        reversed_flow = seeded_client.post(
            f"/api/cashflows/{flow['id']}/reverse",
            json={"reversed_on": TODAY.isoformat(), "reason": "接口冲销"},
            headers=headers,
        )
        assert reversed_flow.status_code == 200, reversed_flow.text
        assert reversed_flow.json()["source_type"] == CashflowSourceType.REVERSAL.value
        assert reversed_flow.json()["source_id"] == flow["flow_no"]

    def test_order_cashflow_endpoint_links_income_without_creating_event(
        self, seeded_client, seeded_db, headers
    ):
        order_id = _active_order(seeded_db)
        created = seeded_client.post(
            f"/api/orders/{order_id}/cashflows",
            json={
                "pool_id": 1,
                "occurred_on": TODAY.isoformat(),
                "direction": "IN",
                "accounting_attribute": "SELF_REVENUE",
                "category": "OTHER",
                "amount": "100.00",
                "note": "补登记收入",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 201, created.text
        flow = created.json()
        assert flow["order_id"] == order_id
        assert flow["direction"] == "IN"
        assert flow["category"] == "OTHER"
        assert seeded_db.scalar(
            select(Cashflow).where(Cashflow.id == flow["id"])
        ).source_type == CashflowSourceType.MANUAL.value

    def test_order_cashflow_uses_order_cashflow_field_rules(self, seeded_client, seeded_db, headers):
        order_id = _active_order(seeded_db)
        for scope, key, label in [
            ("REFUND", "receipt", "收支凭据"),
            ("FUNDFLOW", "business_note", "资金明细凭据"),
        ]:
            if scope == "FUNDFLOW":
                seeded_db.add(OrderFormField(order_type_code=scope, field_key=key, label=label,
                                             field_type="TEXT", required=True, is_custom=True,
                                             created_by="pytest", updated_by="pytest"))
            else:
                create_order_form_field(seeded_db, order_type_code=scope, field_key=key, label=label,
                                        required=True, actor="pytest")
        seeded_db.commit()
        payload = {
            "pool_id": _pool(seeded_db, "pool_01").id,
            "occurred_on": TODAY.isoformat(), "direction": "OUT",
            "category": "OTHER", "amount": "25.00",
        }

        for url, order_link in [
            (f"/api/orders/{order_id}/cashflows", {}),
            ("/api/cashflows", {"order_id": order_id}),
        ]:
            obsolete = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
                **payload, **order_link, "extra_values": {}, "form_extra": {"receipt": "凭据"},
            })
            assert obsolete.status_code == 422, obsolete.text
            bypass = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
                **payload, **order_link, "form_extra_scope": "FUNDFLOW",
                "form_extra": {"business_note": "凭据"},
            })
            assert bypass.status_code == 422, bypass.text
            assert "form_extra_scope" in bypass.text

            for direction, attribute in [("OUT", "OTHER_EXPENSE"), ("IN", "OTHER_INCOME")]:
                created = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
                    **payload, **order_link, "direction": direction, "form_extra": {"receipt": "凭据1"},
                })
                assert created.status_code == 201, created.text
                assert created.json()["form_extra"] == {"receipt": "凭据1"}
                assert "extra_values" not in created.json()
                assert created.json()["accounting_attribute"] == attribute

        listing = seeded_client.get("/api/cashflows", headers=headers)
        assert listing.status_code == 200, listing.text
        rows = [row for row in listing.json()["items"] if row["order_id"] == order_id]
        assert rows and all("extra_values" not in row for row in rows)

    def test_pool_scoped_finance_user_cannot_transfer_or_read_other_pool(
        self, seeded_client, seeded_db
    ):
        scoped_finance = CurrentUser.build(
            id=3,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        scoped_headers = {"Authorization": f"Bearer {build_access_token(scoped_finance)}"}

        transfer = seeded_client.post(
            "/api/transfers",
            json={
                "source_pool_id": 2,
                "target_pool_id": 1,
                "amount": "10.00",
                "occurred_on": TODAY.isoformat(),
            },
            headers={**scoped_headers, "Idempotency-Key": uuid4().hex},
        )
        assert transfer.status_code == 404

        deposits = seeded_client.get(
            "/api/deposits/page", params={"pool_id": 2}, headers=scoped_headers
        )
        assert deposits.status_code == 200
        assert deposits.json()["items"] == []

    def test_scoped_finance_filters_unqualified_deposits_and_rebates(
        self, seeded_client, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )

        scoped_headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}

        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("10"), paid_on=TODAY, actor="pytest"
        )
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=2, amount=Decimal("20"), paid_on=TODAY, actor="pytest"
        )
        own_account = create_account(
            seeded_db,
            game_account="finance-own-account",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="scoped-finance",
        )
        own_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="scoped-finance",
            owner_id=9,
            account_id=own_account.id,
        )
        other_account = create_account(
            seeded_db,
            game_account="finance-other-account",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="other",
        )
        other_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="other",
            owner_id=8,
            account_id=other_account.id,
        )
        post_event(
            seeded_db, own_order.id, event_type="BUY", amount=Decimal("10"),
            occurred_on=TODAY, actor="pytest",
        )
        post_event(
            seeded_db, other_order.id, event_type="BUY", amount=Decimal("20"),
            occurred_on=TODAY, actor="pytest",
        )
        create_rebate(
            seeded_db, source_order_id=own_order.id, rebate_type="BUY", amount=Decimal("10"),
            collected_on=TODAY, actor="pytest"
        )
        create_rebate(
            seeded_db, source_order_id=other_order.id, rebate_type="BUY", amount=Decimal("20"),
            collected_on=TODAY, actor="pytest"
        )

        deposits = seeded_client.get("/api/deposits/page", headers=scoped_headers)
        assert deposits.status_code == 200, deposits.text
        assert {row["pool_id"] for row in deposits.json()["items"]} == {1}

        rebates = seeded_client.get("/api/rebates", headers=scoped_headers)
        assert rebates.status_code == 200, rebates.text
        assert [row["source_order_id"] for row in rebates.json()] == [own_order.id]

        create_other_pool = seeded_client.post(
            "/api/deposits",
            json={"pool_id": 2, "amount": "5", "paid_on": TODAY.isoformat()},
            headers={**scoped_headers, "Idempotency-Key": uuid4().hex},
        )
        assert create_other_pool.status_code == 404

    def test_scoped_finance_services_enforce_pool_visibility_without_router_filters(
        self, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("10"), paid_on=TODAY, actor="pytest"
        )
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=2, amount=Decimal("20"), paid_on=TODAY, actor="pytest"
        )

        deposits, _ = list_deposits(seeded_db, user=scoped, limit=10)
        cashflows, _ = list_cashflows(seeded_db, user=scoped)

        assert deposits
        assert {item.pool_id for item in deposits} == {1}
        assert cashflows
        assert {item["pool_id"] for item in cashflows} == {1}

    def test_scoped_cashflow_pagination_is_global_across_allowed_pools(
        self, seeded_client, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1, 2}),
        )
        scoped_headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
        seeded_db.add_all(
            [
                Cashflow(
                    flow_no="CF-PAGE-1", pool_id=1, occurred_on=date(2026, 10, 1),
                    category="OTHER", direction="IN", amount=Decimal("1"),
                    created_by="pytest", updated_by="pytest",
                ),
                Cashflow(
                    flow_no="CF-PAGE-2", pool_id=2, occurred_on=date(2026, 10, 2),
                    category="OTHER", direction="IN", amount=Decimal("2"),
                    created_by="pytest", updated_by="pytest",
                ),
                Cashflow(
                    flow_no="CF-PAGE-3", pool_id=1, occurred_on=date(2026, 10, 3),
                    category="OTHER", direction="IN", amount=Decimal("3"),
                    created_by="pytest", updated_by="pytest",
                ),
            ]
        )
        seeded_db.flush()

        response = seeded_client.get(
            "/api/cashflows",
            params={"limit": 2, "offset": 2},
            headers=scoped_headers,
        )
        assert response.status_code == 200, response.text
        assert [row["flow_no"] for row in response.json()["items"]] == ["CF-PAGE-1"]

    def test_cashflow_list_total_counts_all_matching_rows(
        self, seeded_client, seeded_db
    ):
        """分页响应中的 total 必须等于命中总数（而非本页条数），前端据此判断还有更多。"""
        scoped = CurrentUser.build(
            id=11,
            username="scoped-finance-total",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1, 2}),
        )
        scoped_headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
        seeded_db.add_all(
            [
                Cashflow(
                    flow_no="CF-TOTAL-1", pool_id=1, occurred_on=date(2026, 10, 1),
                    category="OTHER", direction="IN", amount=Decimal("1"),
                    created_by="pytest", updated_by="pytest",
                ),
                Cashflow(
                    flow_no="CF-TOTAL-2", pool_id=2, occurred_on=date(2026, 10, 2),
                    category="OTHER", direction="IN", amount=Decimal("2"),
                    created_by="pytest", updated_by="pytest",
                ),
                Cashflow(
                    flow_no="CF-TOTAL-3", pool_id=1, occurred_on=date(2026, 10, 3),
                    category="OTHER", direction="IN", amount=Decimal("3"),
                    created_by="pytest", updated_by="pytest",
                ),
            ]
        )
        seeded_db.flush()

        # 翻完所有页，收集 flow_no，验证 total 一致且不被截断。
        collected: list[str] = []
        offset = 0
        page_total = None
        while True:
            page = seeded_client.get(
                "/api/cashflows",
                params={"limit": 2, "offset": offset},
                headers=scoped_headers,
            )
            assert page.status_code == 200, page.text
            body = page.json()
            if page_total is None:
                page_total = body["total"]
            else:
                assert body["total"] == page_total
            collected.extend(row["flow_no"] for row in body["items"])
            if not body["items"] or len(collected) >= page_total:
                break
            offset += 2
        assert page_total is not None and page_total >= 3
        for expected in ("CF-TOTAL-1", "CF-TOTAL-2", "CF-TOTAL-3"):
            assert expected in collected

    def test_scoped_cashflow_order_filter_respects_order_owner(
        self, seeded_client, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
        own_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="scoped-finance",
            owner_id=9,
        )
        foreign_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="other",
            owner_id=8,
        )
        seeded_db.add_all(
            [
                Cashflow(
                    flow_no="CF-SCOPE-OWN",
                    pool_id=1,
                    occurred_on=TODAY,
                    category="OTHER",
                    direction="IN",
                    amount=Decimal("10"),
                    order_id=own_order.id,
                    created_by="pytest",
                    updated_by="pytest",
                ),
                Cashflow(
                    flow_no="CF-SCOPE-OTHER",
                    pool_id=1,
                    occurred_on=TODAY,
                    category="OTHER",
                    direction="IN",
                    amount=Decimal("20"),
                    order_id=foreign_order.id,
                    created_by="pytest",
                    updated_by="pytest",
                ),
            ]
        )
        seeded_db.flush()

        own = seeded_client.get(
            "/api/cashflows",
            params={"order_id": own_order.id},
            headers=headers,
        )
        foreign = seeded_client.get(
            "/api/cashflows",
            params={"order_id": foreign_order.id},
            headers=headers,
        )

        assert own.status_code == 200, own.text
        assert [row["flow_no"] for row in own.json()["items"]] == ["CF-SCOPE-OWN"]
        assert foreign.status_code == 200, foreign.text
        assert foreign.json()["items"] == []

    def test_scoped_operator_cannot_write_rebate_for_other_order(
        self, seeded_client, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
        other_order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="other", owner_id=8
        )

        response = seeded_client.post(
            "/api/rebates",
            json={
                "source_order_id": other_order.id,
                "amount": "10",
                "collected_on": TODAY.isoformat(),
                "rebate_type": "BUY",
            },
            headers={**headers, "Idempotency-Key": "foreign-order-rebate"},
        )
        assert response.status_code == 404

    def test_rebate_service_respects_order_scope_when_user_is_supplied(
        self, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        foreign_order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="other", owner_id=8
        )
        with pytest.raises(NotFound):
            create_rebate(
                seeded_db,
                source_order_id=foreign_order.id,
                amount=Decimal("10"),
                collected_on=TODAY,
                actor="operator",
                user=scoped,
            )

    def test_scoped_finance_cannot_attach_deposit_to_foreign_order(
        self, seeded_client, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
        foreign_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="other",
            owner_id=8,
        )

        response = seeded_client.post(
            "/api/deposits",
            json={
                "pool_id": 1,
                "amount": "20",
                "paid_on": TODAY.isoformat(),
                "source_order_id": foreign_order.id,
                "counterparty_id": deposit_counterparty(seeded_db),
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )

        assert response.status_code == 404, response.text


    def test_create_transfer_posts_symmetric_internal_cashflows(
        self, seeded_client, seeded_db, headers
    ):
        invest = _pool(seeded_db, "pool_01")
        profit = _pool(seeded_db, "pool_02")
        create_cashflow(
            seeded_db,
            pool_id=invest.id,
            occurred_on=TODAY,
            direction="IN",
            accounting_attribute="SELF_REVENUE",
            category="OTHER",
            amount="200.00",
            actor="pytest",
        )
        source_before = pool_balance(seeded_db, invest.id)
        target_before = pool_balance(seeded_db, profit.id)

        response = seeded_client.post(
            "/api/transfers",
            json={
                "source_pool_id": invest.id,
                "target_pool_id": profit.id,
                "amount": "125.50",
                "occurred_on": TODAY.isoformat(),
                "note": "补充买号资金",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )

        assert response.status_code == 201, response.text
        payload = response.json()
        assert payload["amount"] == "125.50"
        assert payload["operator"] == "admin"
        assert payload["created_at"]
        assert len(payload["cashflows"]) == 2
        assert {row["direction"] for row in payload["cashflows"]} == {"IN", "OUT"}
        assert len({row["source_id"] for row in payload["cashflows"]}) == 1
        source_balance = pool_balance(seeded_db, invest.id)
        target_balance = pool_balance(seeded_db, profit.id)
        assert source_balance["cash_balance"] == source_before["cash_balance"] - Decimal("125.50")
        assert target_balance["cash_balance"] == target_before["cash_balance"] + Decimal("125.50")
        assert source_balance["transfer_in"] == Decimal("0.00")
        assert source_balance["transfer_out"] == Decimal("125.50")
        assert target_balance["transfer_in"] == Decimal("125.50")
        assert target_balance["transfer_out"] == Decimal("0.00")
        assert source_balance["cash_balance"] + target_balance["cash_balance"] == (
            source_before["cash_balance"] + target_before["cash_balance"]
        )

    def test_transfer_service_respects_pool_scope(self, seeded_db):
        scoped_finance = CurrentUser.build(
            id=3,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        with pytest.raises(NotFound, match="资金账户不存在"):
            create_transfer(
                seeded_db,
                source_pool_id=2,
                target_pool_id=1,
                amount=Decimal("10"),
                occurred_on=TODAY,
                actor="scoped-finance",
                user=scoped_finance,
            )

    def test_repair_unpaired_transfer_creates_only_missing_side(
        self, seeded_db
    ):
        invest = _pool(seeded_db, "pool_01")
        profit = _pool(seeded_db, "pool_02")
        seeded_db.add(
            Cashflow(
                flow_no="TR-REPAIR-OUT",
                pool_id=invest.id,
                occurred_on=TODAY,
                category="TRANSFER",
                direction="OUT",
                amount=Decimal("80"),
                source_type=CashflowSourceType.TRANSFER.value,
                source_id="TR-REPAIR",
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()

        result = repair_transfer(
            seeded_db,
            "TR-REPAIR",
            counterpart_pool_id=profit.id,
            actor="finance",
            reason="补齐历史单边划转",
            operator_user_ids=[1],
        )

        assert len(result["cashflows"]) == 2
        rows = seeded_db.scalars(
            select(Cashflow).where(
                Cashflow.source_type == CashflowSourceType.TRANSFER.value,
                Cashflow.source_id == "TR-REPAIR",
            )
        ).all()
        assert {row.pool_id for row in rows} == {invest.id, profit.id}
        assert {row.direction for row in rows} == {"IN", "OUT"}
        assert {row.amount for row in rows} == {Decimal("80.00")}

        with pytest.raises(Validation, match="已完整"):
            repair_transfer(
                seeded_db,
                "TR-REPAIR",
                counterpart_pool_id=profit.id,
                actor="finance",
                reason="重复修复",
            )

    def test_repair_transfer_endpoint(self, seeded_client, seeded_db, headers):
        invest = _pool(seeded_db, "pool_01")
        profit = _pool(seeded_db, "pool_02")
        seeded_db.add(
            Cashflow(
                flow_no="TR-REPAIR-API-OUT",
                pool_id=invest.id,
                occurred_on=TODAY,
                category="TRANSFER",
                direction="OUT",
                amount=Decimal("45"),
                source_type=CashflowSourceType.TRANSFER.value,
                source_id="TR-REPAIR-API",
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()

        rejected = seeded_client.post(
            "/api/transfers/TR-REPAIR-API/repair",
            json={"counterpart_pool_id": profit.id, "reason": "补齐对端流水", "form_extra": {"legacy_note": "旧字段"}},
            headers=headers,
        )
        assert rejected.status_code == 422
        assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == "TR-REPAIR-API")).all()) == 1

        response = seeded_client.post(
            "/api/transfers/TR-REPAIR-API/repair",
            json={
                "counterpart_pool_id": profit.id,
                "reason": "补齐对端流水",
            },
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert len(response.json()["cashflows"]) == 2


    def test_list_deposits_endpoint(self, seeded_client, seeded_db, headers):
        invest = _pool(seeded_db, "pool_01")
        order_id = _active_order(seeded_db)
        create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("1000"), paid_on=TODAY,
            actor="pytest", source_order_id=order_id,
            expected_release_on=TODAY.replace(day=20), note="押金业务备注",
        )
        response = seeded_client.get("/api/deposits/page", headers=headers)
        assert response.status_code == 200, response.text
        assert len(response.json()["items"]) == 1
        assert "deposit_no" not in response.json()["items"][0]
        assert response.json()["items"][0]["source_order_id"] == order_id
        assert response.json()["items"][0]["expected_release_on"] == "2026-10-20"
        assert response.json()["items"][0]["note"] == "押金业务备注"
        assert response.json()["items"][0]["operator"] == "pytest"
        assert response.json()["items"][0]["created_at"]

    def test_deposit_loss_endpoint_returns_operating_cashflow(
        self, seeded_client, seeded_db, headers
    ):
        invest = _pool(seeded_db, "pool_01")
        deposit = create_deposit(
            seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=invest.id, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
        )
        response = seeded_client.post(
            f"/api/deposits/{deposit.id}/losses",
            json={
                "amount": "40",
                "lost_on": TODAY.isoformat(),
                "category": "OPERATING_COST",
                "reason": "对方违约扣除",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 200, response.text
        assert response.json()["category"] == "OPERATING_COST"
        assert response.json()["source"] == "DEPOSIT"

    def test_list_rebates_endpoint(self, seeded_client, seeded_db, headers):
        order_id = _active_order(seeded_db)
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY", amount=Decimal("100"),
            collected_on=TODAY, actor="pytest", channel="买号返点",
            note="回收买号返点",
        )
        response = seeded_client.get("/api/rebates", headers=headers)
        assert response.status_code == 200, response.text
        assert len(response.json()) == 1
        assert response.json()[0]["rebate_no"].startswith("HS")
        assert "rebate_group_no" not in response.json()[0]
        assert response.json()[0]["channel"] == "买号返点"
        assert response.json()[0]["note"] == "回收买号返点"
        assert response.json()[0]["operator"] == "pytest"
        assert response.json()[0]["created_at"]

    def test_rebate_operator_names_match_cashflow_for_multiple_employees(self, seeded_client, seeded_db, headers):
        from app.domain.users import User

        order_id = _active_order(seeded_db)
        first, second = (seeded_db.get(User, uid) for uid in (1, 2))
        first.display_name, second.display_name = "小轩", "小红"
        rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="50",
                               collected_on=TODAY, actor="登记账号", operator_user_ids=[2, 1])
        second.is_active = False
        seeded_db.commit()

        listed = seeded_client.get("/api/rebates", params={"source_order_id": order_id}, headers=headers)
        detail = seeded_client.get(f"/api/rebates/{rebate.id}", headers=headers)
        flows = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
        assert listed.status_code == detail.status_code == flows.status_code == 200
        flow = next(row for row in flows.json() if row["rebate_id"] == rebate.id)
        for row in (listed.json()[0], detail.json(), flow):
            assert row["operator"] == "小红、小轩"
            assert row["operator_user_ids"] == [2, 1]

    def test_create_rebate_endpoint(self, seeded_client, seeded_db, headers):
        order_id = _active_order(seeded_db)
        response = seeded_client.post(
            "/api/rebates",
            json={
                "source_order_id": order_id,
                "amount": "300",
                "collected_on": TODAY.isoformat(),
                "rebate_type": "BUY",
                "channel": "WECHAT",
            },
            headers={**headers, "Idempotency-Key": "create-rebate"},
        )
        assert response.status_code == 201, response.text
        assert response.json()["source_order_id"] == order_id
        assert response.json()["rebate_type"] == "BUY"
        assert response.json()["channel"] == "WECHAT"




def test_order_cashflow_details_requires_supported_scope(seeded_client, seeded_db, headers):
    order_id = _active_order(seeded_db)
    for suffix in ("", "?scope=legacy"):
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details{suffix}", headers=headers)
        assert response.status_code == 422


def test_all_cashflow_details_reads_order_flows_once(seeded_client, seeded_db, headers):
    order_id = _active_order(seeded_db)
    flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                           direction="OUT", category="OTHER", amount="25", note="修图费", actor="pytest")
    seeded_db.commit()
    statements = []
    def track(_conn, _cursor, statement, _params, _context, _many):
        sql = statement.lower()
        if "from cashflow \nwhere cashflow.order_id" in sql:
            statements.append(sql)
    event.listen(seeded_db.bind, "before_cursor_execute", track)
    try:
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    finally:
        event.remove(seeded_db.bind, "before_cursor_execute", track)
    assert response.status_code == 200, response.text
    assert any(row["flow_no"] == flow.flow_no for row in response.json())
    assert len(statements) == 1


def test_manual_cashflow_details_do_not_read_rebate_relations(seeded_client, seeded_db, headers):
    order_id = _active_order(seeded_db)
    manual = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                             direction="OUT", category="OTHER", amount="25", note="修图费", actor="pytest")
    manual.entry_source = "ORDER_CASHFLOW"
    create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="50", collected_on=TODAY, actor="pytest")
    seeded_db.commit()
    statements = []
    def track(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement.lower())
    event.listen(seeded_db.bind, "before_cursor_execute", track)
    try:
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=manual", headers=headers)
    finally:
        event.remove(seeded_db.bind, "before_cursor_execute", track)
    assert response.status_code == 200, response.text
    assert [row["flow_no"] for row in response.json()] == [manual.flow_no]
    assert not any("rebate_records" in sql or "order_events" in sql for sql in statements)
    assert not any("audit_logs" in sql and "rebate" in sql for sql in statements)


def test_order_cashflow_details_show_employee_name_for_legacy_creator(seeded_client, seeded_db, headers):
    from app.domain.users import User

    user = seeded_db.get(User, 1)
    user.display_name = "小轩"
    order_id = _active_order(seeded_db)
    legacy = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                             direction="OUT", category="OTHER", amount="25", actor=user.username)
    selected = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                               direction="OUT", category="OTHER", amount="30", actor="unknown", operator_user_ids=[1])
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    assert response.status_code == 200, response.text
    rows = {row["flow_no"]: row for row in response.json()}
    assert rows[legacy.flow_no]["operator"] == "小轩"
    assert rows[selected.flow_no]["operator"] == "小轩"


def test_order_cashflow_details_scopes_and_business_time(seeded_client, seeded_db, headers):
    from datetime import datetime
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    manual = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                             direction="OUT", category="OTHER", amount="25", note="修图费", actor="pytest", operator_user_ids=[1])
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="50",
                           collected_on=TODAY, actor="pytest", operator_user_ids=[1])
    post_event(seeded_db, order_id, event_type="SELL", amount="700", occurred_on=TODAY, actor="pytest", pool_id=1)
    for source in ("INSTALLMENT", "DEPOSIT", "TRANSFER"):
        create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                        direction="IN", category="OTHER", amount="1", source_type=source, source_id="test-source", actor="pytest")
    # 历史流水可能有不同的发生日期与登记时刻，显示业务日期及记录时分。
    manual.created_at = datetime(2026, 1, 2, 8, 9)
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    assert response.status_code == 200, response.text
    rows = response.json()
    by_kind = {row["kind"]: row for row in rows if row["kind"] in {"MANUAL", "REBATE"}}
    assert set(by_kind) == {"MANUAL", "REBATE"}
    assert by_kind["MANUAL"]["note"] == "修图费"
    assert by_kind["MANUAL"]["created_at"] == "2026-10-04T08:09:00"
    assert by_kind["REBATE"]["note"] == "买号返点"
    assert by_kind["REBATE"]["rebate_id"] == rebate.id
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.source_id == rebate.rebate_no)) is not None

    manual.entry_source = "ORDER_CASHFLOW"
    unrelated = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                                direction="OUT", category="OTHER", amount="2", note="来源不明", actor="pytest")
    loss = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                           direction="OUT", category="DEPOSIT_LOSS", amount="3", source_type="DEPOSIT",
                           source_id="test-deposit", accounting_attribute="DEPOSIT", actor="pytest")
    seeded_db.commit()
    manual_response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=manual", headers=headers)
    assert manual_response.status_code == 200, manual_response.text
    assert [row["flow_no"] for row in manual_response.json()] == [manual.flow_no]

    all_response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    assert all_response.status_code == 200, all_response.text
    all_rows = all_response.json()
    assert {row["flow_no"] for row in all_rows} == set(seeded_db.scalars(
        select(Cashflow.flow_no).where(Cashflow.order_id == order_id)
    )) - {loss.flow_no}
    assert {row["kind"] for row in all_rows} == {"MANUAL", "REBATE", "OTHER"}
    sale = next(row for row in all_rows if row["category"] == "SELL")
    assert sale["direction"] == "IN"
    assert Decimal(str(sale["amount"])) == Decimal("700")

    from app.finance.cashflow.writes.reverse import reverse_cashflow
    reversal = reverse_cashflow(seeded_db, manual.id, reversed_on=TODAY, actor="pytest", reason="误登记")
    seeded_db.commit()
    manual_response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=manual", headers=headers)
    assert manual_response.json() == []
    all_rows = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json()
    by_number = {row["flow_no"]: row for row in all_rows}
    assert by_number[manual.flow_no]["kind"] == "OTHER"
    assert by_number[reversal.flow_no]["category"] == "REVERSAL"
    assert by_number[unrelated.flow_no]["kind"] == "MANUAL"


@pytest.mark.parametrize("kind", ["MANUAL", "REBATE"])
def test_order_cashflow_details_edit_and_delete_are_auditable(seeded_client, seeded_db, headers, kind):
    from datetime import datetime
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.order import OrderEvent
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.shared.order_amounts import order_cashflow_profit

    order_id = _active_order(seeded_db)
    if kind == "MANUAL":
        flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                               direction="OUT", category="OTHER", amount="25", note="旧备注", actor="pytest", operator_user_ids=[1])
        rebate = None
    else:
        rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25",
                               collected_on=TODAY, actor="pytest", operator_user_ids=[1])
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow_id, flow_no = flow.id, flow.flow_no
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    changed = {"amount": "35.50", "created_at": "2026-10-05T12:34:00", "operator_user_ids": [2], "expected": expected}
    if kind == "MANUAL":
        changed["note"] = "新备注"
    else:
        denied = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers,
                                     json={**changed, "note": "试图修改返点类型"})
        assert denied.status_code == 422, denied.text
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json=changed)
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["amount"] == "35.50" and updated["created_at"] == "2026-10-05T12:34:00"
    assert updated["note"] == ("新备注" if kind == "MANUAL" else "买号返点")
    assert updated["operator_user_ids"] == [2]
    seeded_db.expire_all()
    flow = seeded_db.get(Cashflow, flow_id)
    assert flow.created_at == datetime(2026, 10, 5, 12, 34)
    assert flow.occurred_on == datetime(2026, 10, 5).date()
    if rebate is not None:
        assert seeded_db.get(RebateRecord, rebate.id).amount == Decimal("35.50")
        assert seeded_db.get(OrderEvent, event.id).amount == Decimal("35.50")
        assert seeded_db.get(RebateRecord, rebate.id).collected_on == datetime(2026, 10, 5).date()
        assert seeded_db.get(OrderEvent, event.id).posted_at == datetime(2026, 10, 5, 12, 34)
    stale = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json=changed)
    assert stale.status_code == 409, stale.text
    before_delete = order_cashflow_profit(seeded_db, order_id)
    expected = {key: updated[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    removed = seeded_client.request("DELETE", f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json={"expected": expected})
    assert removed.status_code == 204, removed.text
    seeded_db.expire_all()
    reversal = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow_no))
    assert reversal is not None and reversal.amount == Decimal("35.50")
    delta = Decimal("35.50") if kind == "MANUAL" else Decimal("-35.50")
    assert order_cashflow_profit(seeded_db, order_id) == before_delete + delta
    assert not any(item["id"] == flow_id and item["kind"] in {"MANUAL", "REBATE"} for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json())
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_id == flow_no, AuditLog.action == "CASHFLOW_UPDATE"))


@pytest.mark.parametrize("mismatch", ["event", "flow"])
def test_rebate_with_inconsistent_amount_is_visible_but_not_editable(seeded_client, seeded_db, headers, mismatch):
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    (action if mismatch == "event" else flow).amount = Decimal("30")
    flow_id = flow.id
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    assert response.status_code == 200
    row = next(item for item in response.json() if item["id"] == flow_id)
    assert row["kind"] == "OTHER"
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers,
                                   json={"amount": "35.50", "created_at": row["created_at"], "operator_user_ids": row["operator_user_ids"], "expected": expected})
    assert response.status_code == 404


def test_rebate_with_cross_order_duplicate_flow_is_visible_but_not_editable(seeded_client, seeded_db, headers):
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    other_order_id = _active_order(seeded_db)
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    flow_id = flow.id
    seeded_db.add(Cashflow(flow_no="SR-OTHER-REBATE", pool_id=flow.pool_id, occurred_on=TODAY, order_id=other_order_id,
                           direction="IN", category="REBATE", amount=Decimal("25"), source_type="ORDER_EVENT",
                           source_id=action.event_no, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    assert response.status_code == 200
    row = next(item for item in response.json() if item["id"] == flow_id)
    assert row["kind"] == "OTHER"
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers,
                                   json={"amount": "35.50", "created_at": row["created_at"], "operator_user_ids": row["operator_user_ids"], "expected": expected})
    assert response.status_code == 404


def test_rebate_cashflow_edits_lock_rebate_once(seeded_client, seeded_db, headers):
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    flow_id = flow.id
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow_id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    locks = []
    def track(_conn, _cursor, statement, _params, _context, _many):
        sql = statement.lower()
        if "from rebate_records" in sql and "for update" in sql:
            locks.append(sql)
    event.listen(seeded_db.bind, "before_cursor_execute", track)
    try:
        response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers,
                                       json={"amount": "35.50", "created_at": row["created_at"], "operator_user_ids": row["operator_user_ids"], "expected": expected})
        assert response.status_code == 200, response.text
        assert len(locks) == 1
        locks.clear()
        updated = response.json()
        expected = {key: updated[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
        response = seeded_client.request("DELETE", f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json={"expected": expected})
        assert response.status_code == 204, response.text
        assert len(locks) == 1
    finally:
        event.remove(seeded_db.bind, "before_cursor_execute", track)


def test_order_cashflow_details_repair_legacy_rebate_links_from_audit(seeded_client, seeded_db, headers):
    from datetime import datetime
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no))
    event.source_id = None
    flow.source_id = None
    event.posted_at = datetime(2026, 10, 4, 9, 45)
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
    assert response.status_code == 200
    row = next(item for item in response.json() if item["id"] == flow.id)
    assert row["created_at"] == "2026-10-04T09:45:00"
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow.id}", headers=headers,
        json={"amount": "30", "created_at": row["created_at"], "operator_user_ids": [], "expected": expected})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).source_id == rebate.rebate_no
    assert seeded_db.get(Cashflow, flow.id).source_id == event.event_no


@pytest.mark.parametrize("scope", ["all", "manual"])
def test_order_cashflow_details_requires_finance_permission(seeded_client, seeded_db, headers, scope):
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    order_id = _active_order(seeded_db)
    user = CurrentUser.build(id=6, username="employee", roles=["EMPLOYEE"], pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    try:
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope={scope}", headers=headers)
        assert response.status_code == 403
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("scope", ["all", "manual"])
def test_order_cashflow_scopes_honor_order_and_pool_permissions(seeded_client, seeded_db, scope):
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import Order
    from app.settings.auth.session import get_current_user

    order_id = _active_order(seeded_db)
    seeded_db.get(Order, order_id).owner_id = 3
    visible = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                              direction="IN", category="OTHER", amount="5", actor="pytest")
    hidden = create_cashflow(seeded_db, pool_id=2, order_id=order_id, occurred_on=TODAY,
                             direction="OUT", category="OTHER", amount="7", actor="pytest")
    visible.entry_source = hidden.entry_source = "ORDER_CASHFLOW"
    other_order_id = _active_order(seeded_db)
    seeded_db.get(Order, other_order_id).owner_id = 4
    seeded_db.commit()
    user = CurrentUser.build(id=3, username="scoped-finance", roles=["FINANCE"], pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    try:
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope={scope}")
        assert response.status_code == 200, response.text
        numbers = {row["flow_no"] for row in response.json()}
        assert visible.flow_no in numbers
        assert hidden.flow_no not in numbers
        assert seeded_client.get(f"/api/orders/{other_order_id}/cashflow-details?scope={scope}").status_code == 404
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("kind", ["MANUAL", "REBATE"])
def test_order_cashflow_details_preserve_unchanged_inactive_operator(seeded_client, seeded_db, headers, kind):
    from app.domain.users import User
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    if kind == "MANUAL":
        flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY, direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest", operator_user_ids=[2])
    else:
        rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest", operator_user_ids=[2])
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no))
    seeded_db.get(User, 2).is_active = False
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    body = {"amount": "30", "created_at": row["created_at"], "operator_user_ids": [2], "expected": expected}
    if kind == "MANUAL":
        body["note"] = row["note"]
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow.id}", headers=headers, json=body)
    assert response.status_code == 200, response.text
    assert response.json()["operator_user_ids"] == [2]


def test_order_cashflow_details_detects_changed_pool_before_edit_or_delete(seeded_client, seeded_db, headers):
    order_id = _active_order(seeded_db)
    flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                           direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest")
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note", "pool_id", "direction")}
    flow.pool_id = _pool(seeded_db, "pool_02").id
    seeded_db.commit()
    url = f"/api/orders/{order_id}/cashflow-details/{flow.id}"
    updated = seeded_client.patch(url, headers=headers, json={"amount": "30", "created_at": row["created_at"], "operator_user_ids": [], "note": "备注", "expected": expected})
    removed = seeded_client.request("DELETE", url, headers=headers, json={"expected": expected})
    assert updated.status_code == 409 and removed.status_code == 409


def test_order_cashflow_details_cannot_change_another_orders_record(seeded_client, seeded_db, headers):
    own_id = _active_order(seeded_db)
    other_id = _active_order(seeded_db)
    flow = create_cashflow(seeded_db, pool_id=1, order_id=own_id, occurred_on=TODAY,
                           direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest")
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{own_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note", "pool_id", "direction")}
    url = f"/api/orders/{other_id}/cashflow-details/{flow.id}"
    assert seeded_client.patch(url, headers=headers, json={"amount": "30", "created_at": row["created_at"], "operator_user_ids": [], "note": "备注", "expected": expected}).status_code == 404
    assert seeded_client.request("DELETE", url, headers=headers, json={"expected": expected}).status_code == 404
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("25")


@pytest.mark.parametrize("kind", ["MANUAL", "REBATE"])
def test_order_cashflow_details_amount_edit_preserves_unchanged_business_time(seeded_client, seeded_db, headers, kind):
    from datetime import datetime
    from app.domain.trade_models.order import OrderEvent

    order_id = _active_order(seeded_db)
    if kind == "MANUAL":
        flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                               direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest")
        event = None
    else:
        rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no))
        event.posted_at = datetime(2026, 10, 4, 9, 15)
    flow.created_at = datetime(2026, 10, 5, 13, 20)
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    assert row["created_at"] == ("2026-10-04T09:15:00" if kind == "REBATE" else "2026-10-04T13:20:00")
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note", "pool_id", "direction")}
    body = {"amount": "30", "created_at": row["created_at"], "operator_user_ids": [], "expected": expected}
    if kind == "MANUAL":
        body["note"] = row["note"]
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow.id}", headers=headers, json=body)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).created_at == datetime(2026, 10, 5, 13, 20)
    assert seeded_db.get(Cashflow, flow.id).occurred_on == TODAY
    if event is not None:
        assert seeded_db.get(OrderEvent, event.id).posted_at == datetime(2026, 10, 4, 9, 15)


@pytest.mark.parametrize("path", [
    "/api/cashflows", "/api/cashflows/totals", "/api/cashflows/export.csv",
    "/api/deposits/page", "/api/reconciliations/page", "/api/balance-snapshots", "/api/orders",
])
@pytest.mark.parametrize("pool_id", [0, -1, 2147483648])
def test_account_filter_rejects_invalid_database_id(seeded_client, headers, path, pool_id):
    response = seeded_client.get(path, headers=headers, params={"pool_id": pool_id})
    assert response.status_code == 422


@pytest.mark.parametrize("path,field", [
    ("/api/cashflows", "order_id"), ("/api/cashflows/totals", "order_id"),
    ("/api/cashflows/export.csv", "order_id"), ("/api/rebates", "source_order_id"),
    ("/api/orders", "owner_id"),
])
@pytest.mark.parametrize("value", [0, -1, 2147483648])
def test_order_and_owner_filters_reject_invalid_database_ids(seeded_client, headers, path, field, value):
    response = seeded_client.get(path, headers=headers, params={field: value})
    assert response.status_code == 422


@pytest.mark.parametrize("endpoint", ["transfers", "deposits", "returns", "losses"])
def test_retry_funding_draft_books_once(seeded_client, seeded_db, headers, endpoint):
    if endpoint == "transfers":
        url = "/api/transfers"
        payload = {"source_pool_id": 1, "target_pool_id": 2, "occurred_on": TODAY.isoformat()}
    elif endpoint == "deposits":
        url = "/api/deposits"
        payload = {"pool_id": 1, "counterparty_id": deposit_counterparty(seeded_db), "paid_on": TODAY.isoformat()}
    else:
        deposit = create_deposit(seeded_db, pool_id=1, counterparty_id=deposit_counterparty(seeded_db),
                                 amount="100", paid_on=TODAY, actor="pytest")
        url = f"/api/deposits/{deposit.id}/{endpoint}"
        payload = ({"released_on": TODAY.isoformat()} if endpoint == "returns" else
                   {"lost_on": TODAY.isoformat(), "reason": "部分损失", "category": "违约损失"})
    payload["amount"] = "10"
    keyed = {**headers, "Idempotency-Key": uuid4().hex}
    first = seeded_client.post(url, headers=keyed, json=payload)
    assert first.is_success, first.text
    flows = seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all()
    retry = seeded_client.post(url, headers=keyed, json=payload)
    assert retry.status_code == first.status_code and retry.json() == first.json()
    assert seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all() == flows
    assert seeded_client.post(url, headers=keyed, json={**payload, "amount": "11"}).status_code == 409
    again = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert again.is_success and again.json() != first.json()


def test_current_pool_and_reconciliation_share_cutoff(seeded_client, seeded_db, headers):
    from datetime import timedelta
    today = date.today()
    tomorrow = today + timedelta(days=1)
    for day, amount in [(today, "20"), (tomorrow, "500")]:
        create_cashflow(seeded_db, pool_id=1, occurred_on=day, direction="IN", category="OTHER", amount=amount, actor="pytest")
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert pool_balance(seeded_db, 1)["cash_balance"] == 20
    assert Decimal(next(row["cash_balance"] for row in overview["items"] if row["pool_id"] == 1)) == 20
    for day, expected in [(today, 20), (tomorrow, 520)]:
        preview = seeded_client.get("/api/reconciliations/preview", params={"pool_id": 1, "reconciled_on": day}, headers=headers)
        assert Decimal(preview.json()["system_balance"]) == expected
