"""DEPOSIT-01 finance HTTP API 契约：TestFinanceApi 拆出（20 tests）。"""

from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import event, select

from app.business.inventory.account_create import create_account
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.form_config import OrderFormField
from app.finance.cashflow.reads.list import list_cashflows
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.deposits.writes import create_deposit
from app.finance.deposits.reads import list_deposits
from app.finance.rebate.rebate_create import create_rebate
from app.finance.reconciliation.create import create_reconciliation
from app.finance.reconciliation.resolve import resolve_reconciliation
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.finance.overview.balances import pool_balance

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
        "/api/reconciliations": {"pool_id": 1, "reconciled_on": TODAY.isoformat(), "statement_balance": "200"},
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
    from app.business.orders.editing.schemas import ExecutionCashflowEditItem
    from app.finance.cashflow.cashflow_schemas import CashflowUpdate, OrderCashflowDetailSnapshot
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
    from app.finance.deposits import deposits_router
    from app.finance.reconciliation import reconciliation_router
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
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("500"),
        occurred_on=TODAY, actor="pytest",
    )
    return order.id




class TestFinanceApi:
    @pytest.mark.parametrize(("action", "scope", "dependency"), [
        ("deposit", "FUNDDEPOSIT", "pool_id"),
        ("deposit-edit", "FUNDDEPOSIT", "pool_id"),
        ("transfer", "FUNDTRANSFER", "source_pool_id"),
        ("reconcile", "FUNDRECON", "account_label"),
        ("resolve", "FUNDCLEAR", "reason"),
        ("return", "FUNDRELEASE", "released_on"),
        ("loss", "FUNDLOSS", "category"),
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
                       "statement_balance": "0"}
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




    @pytest.mark.parametrize(("action", "scope"), [
        ("return", "FUNDRELEASE"), ("resolve", "FUNDCLEAR"),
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
        assert reversed_flow.status_code == 404, reversed_flow.text
        assert seeded_db.get(Cashflow, flow["id"]) is not None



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
        assert set(deposits.json()["totals"].values()) == {"0.00"}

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
            seeded_db, own_order.id, pool_id=1, event_type="BUY", amount=Decimal("10"),
            occurred_on=TODAY, actor="pytest",
        )
        post_event(
            seeded_db, other_order.id, pool_id=1, event_type="BUY", amount=Decimal("20"),
            occurred_on=TODAY, actor="pytest",
        )
        visible = create_rebate(
            seeded_db, pool_id=1, source_order_id=own_order.id, rebate_type="BUY", amount=Decimal("10"),
            collected_on=TODAY, actor="pytest"
        )
        create_rebate(
            seeded_db, pool_id=1, source_order_id=other_order.id, rebate_type="BUY", amount=Decimal("20"),
            collected_on=TODAY, actor="pytest"
        )

        deposits = seeded_client.get("/api/deposits/page", headers=scoped_headers)
        assert deposits.status_code == 200, deposits.text
        assert {row["pool_id"] for row in deposits.json()["items"]} == {1}
        assert deposits.json()["totals"]["held"] == "10.00"

        rebates = seeded_client.get("/api/rebates", headers=scoped_headers)
        assert rebates.status_code == 200, rebates.text
        assert [row["source_order_id"] for row in rebates.json()] == [own_order.id]
        assert seeded_client.get(f"/api/rebates/{visible.id}", headers=scoped_headers).status_code == 200
        audit = seeded_client.get("/api/audit-logs", params={"entity_id": visible.rebate_no}, headers=scoped_headers)
        assert audit.status_code == 200, audit.text
        assert "REBATE_CREATE" in {row["action"] for row in audit.json()["items"]}
        other = CurrentUser.build(id=9, username="scoped-finance", roles=["FINANCE"],
                                  owner_scope="SELF", pool_ids=frozenset({2}))
        other_headers = {"Authorization": f"Bearer {build_access_token(other)}"}
        assert seeded_client.get(f"/api/rebates/{visible.id}", headers=other_headers).status_code == 404
        hidden = seeded_client.get("/api/audit-logs", params={"entity_id": visible.rebate_no}, headers=other_headers)
        assert hidden.status_code == 200 and hidden.json()["items"] == []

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
    seeded_db.flush()
    confirmed = seeded_client.post(url + "/confirmation", json=payload, headers=keyed)
    assert confirmed.status_code == 200 and confirmed.json() == first.json()
    changed = seeded_client.post(url + "/confirmation", json={**payload, "amount": "99"}, headers=keyed)
    assert changed.status_code == 200 and changed.json() is None
    assert first.is_success, first.text
    flows = seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all()
    retry = seeded_client.post(url, headers=keyed, json=payload)
    assert retry.status_code == first.status_code and retry.json() == first.json()
    assert seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all() == flows
    assert seeded_client.post(url, headers=keyed, json={**payload, "amount": "11"}).status_code == 409
    another_key = {**headers, "Idempotency-Key": uuid4().hex}
    # seeded_client 共用事务，按真实请求边界回滚未确认的登记。
    with seeded_db.begin_nested() as request:
        again = seeded_client.post(url, headers=another_key, json=payload)
        if endpoint in {"transfers", "deposits"}:
            assert again.status_code == 409 and again.json()["code"] == "POSSIBLE_DUPLICATE"
            request.rollback()
    if endpoint in {"transfers", "deposits"}:
        assert seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all() == flows
        again = seeded_client.post(url, headers={
            **another_key, "X-Duplicate-Confirmation": again.json()["details"]["confirmation"],
        }, json=payload)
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


def test_transfer_confirmation_matches_committed_draft_without_writing(seeded_client, seeded_db, headers):
    from app.domain.foundation import IdempotencyRecord

    key = uuid4().hex
    keyed = {**headers, "Idempotency-Key": key}
    payload = {"source_pool_id": 1, "target_pool_id": 2, "amount": "10", "occurred_on": TODAY.isoformat()}
    check = "/api/transfers/confirmation"
    before = seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all()
    missing = seeded_client.post(check, headers=keyed, json=payload)
    assert missing.status_code == 200 and missing.json() is None
    assert seeded_db.scalar(select(IdempotencyRecord.id).where(IdempotencyRecord.key == key)) is None
    assert seeded_db.scalars(select(Cashflow.id).order_by(Cashflow.id)).all() == before
    created = seeded_client.post("/api/transfers", headers=keyed, json=payload)
    assert created.status_code == 201
    # seeded_client 共用禁用 autoflush 的测试会话，模拟生产请求结束时的落库。
    seeded_db.flush()
    seeded_db.expire_all()
    denied = seeded_client.post(check, headers={**keyed, "X-Dev-User": "viewer"}, json=payload)
    assert denied.status_code == 403
    other = seeded_client.post(check, headers={**keyed, "X-Dev-User": "finance"}, json=payload)
    assert other.status_code == 404  # 财务角色无权查看这对资金账户
    for _ in range(2):
        confirmed = seeded_client.post(check, headers=keyed, json=payload)
        assert confirmed.status_code == 200 and confirmed.json() == created.json()
    changed = seeded_client.post(check, headers=keyed, json={**payload, "amount": "11"})
    assert changed.status_code == 200 and changed.json() is None
    assert len(seeded_db.scalars(select(Cashflow.id)).all()) == len(before) + 2
