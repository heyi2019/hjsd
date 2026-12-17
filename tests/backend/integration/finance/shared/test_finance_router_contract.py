"""API-01 finance.router 直接契约测试：覆盖受限用户可见性分支与端点主路径。

直接调用 router 模块里的端点函数（绕过 FastAPI 依赖注入），用受限 CurrentUser
触发池可见性拦截，用全范围用户走通主路径，从而把 router.py 的行覆盖推满。
"""
from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal

import pytest

from app.business.inventory.account_create import create_account
from app.core.errors import NotFound
from app.core.security import CurrentUser, PERM_CASHFLOW_READ
from app.finance.deposits.writes import create_deposit
from app.finance.rebate.rebate_create import create_rebate
from app.finance.deposits.deposit_schemas import DepositLoss, DepositReturn, DepositUpdate
from app.finance.cashflow.cashflow_schemas import CashflowCreate, CashflowUpdate
from app.finance.reconciliation.reconciliation_schemas import ReconciliationCreate
from app.finance.transfers.transfer_schemas import TransferRepair
from app.finance.rebate.rebate_schemas import RebateUpdate
from app.finance.cashflow.cashflows_read_router import list_cashflows
from app.finance.deposits.deposits_router import lose_deposit, return_deposit
from app.finance.rebate.rebates_router import get_rebate
from app.finance.reconciliation.reconciliation_router import (
    create_reconciliation,
    page_reconciliations,
    repair_transfer,
)
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event


TODAY = date(2026, 10, 17)


def test_reversal_endpoints_are_not_available():
    from app.main import app

    retired = {
        ("POST", "/api/cashflows/{cashflow_id}/reverse"),
        ("DELETE", "/api/rebates/{rebate_id}"),
        ("DELETE", "/api/orders/{order_id}/cashflow-details/{cashflow_id}"),
        ("POST", "/api/payroll/payments/{payment_id}/void"),
        ("POST", "/api/deposits/{deposit_id}/cancel"),
    }
    routes = {(method, route.path) for route in app.routes for method in getattr(route, "methods", set())}
    assert retired.isdisjoint(routes)


def test_cancel_deposit_endpoint_rejects_unknown_deposit(seeded_client):
    assert "/api/deposits/{deposit_id}/cancel" not in seeded_client.app.openapi()["paths"]


def _restricted_user() -> CurrentUser:
    return CurrentUser(
        id=999,
        username="restricted",
        roles=(),
        permissions=frozenset({PERM_CASHFLOW_READ, "reconciliation.create"}),
        pool_ids=frozenset(),
        owner_scope="SELF",
    )


def _all_scope_user() -> CurrentUser:
    return CurrentUser(
        id=1,
        username="allscope",
        roles=(),
        owner_scope="ALL",
        permissions=frozenset({PERM_CASHFLOW_READ, "finance.read", "reconciliation.create", "reconciliation.resolve"}),
        pool_ids=frozenset({1}),
    )


def _order_with_buy(seeded_db) -> int:
    account = create_account(
        seeded_db,
        game_account="router-rebate-account",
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
        seeded_db,
        order.id,
        event_type="BUY",
        amount=Decimal("1000"),
        occurred_on=TODAY,
        actor="pytest",
        pool_id=1,
    )
    return order.id


# ----------------------------------------------------- list_cashflows 可见性
def test_router_list_cashflows_pool_id_not_visible(seeded_db):
    result = list_cashflows(pool_id=1, ledger_type=None, accounting_attribute=None, category=None,
                            db=seeded_db, user=_restricted_user())
    assert result.items == []
    assert result.total == 0


def test_router_list_cashflows_empty_pool_ids(seeded_db):
    result = list_cashflows(pool_id=None, ledger_type=None, accounting_attribute=None, category=None,
                            db=seeded_db, user=_restricted_user())
    assert result.items == []
    assert result.total == 0


# ----------------------------------------------------- list_reconciliations 可见性
def test_router_list_reconciliations_pool_id_not_visible(seeded_db):
    assert page_reconciliations(pool_id=1, limit=10, offset=0, db=seeded_db, user=_restricted_user()).items == []


# ----------------------------------------------------- create_reconciliation 可见性
def test_router_create_reconciliation_pool_not_visible(seeded_db):
    with pytest.raises(NotFound):
        create_reconciliation(
            payload=ReconciliationCreate(
                pool_id=1,
                reconciled_on=TODAY,
                statement_balance=Decimal("0"),
            ),
            db=seeded_db,
            user=_restricted_user(),
        )


# ----------------------------------------------------- repair_transfer 对端池不可见
def test_router_repair_transfer_counterpart_not_visible(seeded_db):
    with pytest.raises(NotFound):
        repair_transfer(
            "NOSUCH",
            payload=TransferRepair(counterpart_pool_id=1, reason="x"),
            db=seeded_db,
            user=_restricted_user(),
        )


# ----------------------------------------------------- return/lose_deposit 不存在与越权
def test_router_return_deposit_not_found(seeded_db):
    with pytest.raises(NotFound):
        return_deposit(
            999999,
            payload=DepositReturn(amount=Decimal("1"), released_on=TODAY),
            idempotency_key="deposit-access-contract",
            db=seeded_db,
            user=_all_scope_user(),
        )


def test_router_return_deposit_not_visible(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(NotFound):
        return_deposit(
            deposit.id,
            payload=DepositReturn(amount=Decimal("1"), released_on=TODAY),
            idempotency_key="deposit-access-contract",
            db=seeded_db,
            user=_restricted_user(),
        )


def test_router_lose_deposit_not_found(seeded_db):
    with pytest.raises(NotFound):
        lose_deposit(
            999999,
            payload=DepositLoss(
                amount=Decimal("1"), lost_on=TODAY, category="OTHER", reason="x"
            ),
            idempotency_key="deposit-access-contract",
            db=seeded_db,
            user=_all_scope_user(),
        )


def test_router_lose_deposit_not_visible(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(NotFound):
        lose_deposit(
            deposit.id,
            payload=DepositLoss(
                amount=Decimal("1"), lost_on=TODAY, category="OTHER", reason="x"
            ),
            idempotency_key="deposit-access-contract",
            db=seeded_db,
            user=_restricted_user(),
        )


# ----------------------------------------------------- get_rebate 主路径
def test_router_get_rebate_endpoint(seeded_db):
    record = create_rebate(
        seeded_db,
        pool_id=1, source_order_id=_order_with_buy(seeded_db),
        rebate_type="BUY",
        amount=Decimal("1000"),
        collected_on=TODAY,
        operator_user_ids=[1],
        actor="pytest",
    )
    result = get_rebate(record.id, db=seeded_db, user=_all_scope_user())
    assert result.rebate_no == record.rebate_no
    assert result.operator_user_ids == [1]


# ----------------------------------------------------- settle_rebate 记录不存在


# ----------------------------------------------------- cashflows_router 补口
from app.core.errors import Validation  # noqa: E402
from app.domain.enums import CashflowLedgerType  # noqa: E402
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.cashflows_read_router import list_cashflow_totals  # noqa: E402
from app.finance.cashflow.cashflows_write_router import (  # noqa: E402
    create_order_cashflow,
    update_cashflow as update_cashflow_endpoint,
)


def _pool1_user() -> CurrentUser:
    return CurrentUser(
        id=888,
        username="pool1only",
        roles=(),
        permissions=frozenset({PERM_CASHFLOW_READ}),
        pool_ids=frozenset({1}),
        owner_scope="SELF",
    )


def test_router_list_cashflow_totals_pool_not_visible(seeded_db):
    totals = list_cashflow_totals(pool_id=1, ledger_type=None, accounting_attribute=None, category=None,
                                  db=seeded_db, user=_restricted_user())
    assert totals.total_in == Decimal("0")
    assert totals.total_out == Decimal("0")


def test_router_list_cashflow_totals_empty_pool_ids(seeded_db):
    totals = list_cashflow_totals(pool_id=None, ledger_type=None, accounting_attribute=None, category=None,
                                  db=seeded_db, user=_restricted_user())
    assert totals.total_in == Decimal("0")
    assert totals.total_out == Decimal("0")


def test_router_list_cashflow_totals_scoped_pool_ids(seeded_db):
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction="IN", category="客户收款",
        amount=Decimal("80"), actor="pytest", note="合计可见性",
    )
    totals = list_cashflow_totals(
        pool_id=None, db=seeded_db, user=_pool1_user(),
        order_id=None, direction=None, occurred_from=None, occurred_to=None,
        ledger_type=None, accounting_attribute=None, category=None,
        created_by=None, keyword=None,
    )
    assert totals.total_in == Decimal("80")


def test_router_list_cashflow_totals_main_path(seeded_db):
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction="IN", category="客户收款",
        amount=Decimal("100"), actor="pytest", note="端点合计",
    )
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction="OUT", category="OTHER",
        amount=Decimal("30"), actor="pytest",
    )
    totals = list_cashflow_totals(
        pool_id=None, db=seeded_db, user=_all_scope_user(),
        order_id=None, direction=None, occurred_from=None, occurred_to=None,
        ledger_type=None, accounting_attribute=None, category=None,
        created_by=None, keyword=None,
    )
    assert totals.total_in == Decimal("100")
    assert totals.total_out == Decimal("30")


def test_router_create_order_cashflow_rejects_order_mismatch(seeded_db):
    with pytest.raises(Validation, match="资金明细关联订单与路径订单不一致"):
        create_order_cashflow(
            1,
            CashflowCreate(
                pool_id=1, occurred_on=TODAY, direction="OUT",
                category="OTHER", amount=Decimal("10"), order_id=2,
            ),
            db=seeded_db, user=_all_scope_user(), idempotency_key="order-mismatch",
        )


def _studio_flow(seeded_db, *, direction="OUT", category="房租", amount="20"):
    return create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction=direction,
        category=category, amount=Decimal(amount), actor="pytest",
        ledger_type=CashflowLedgerType.STUDIO.value,
    )


def test_router_update_cashflow_endpoint(seeded_db):
    flow = _studio_flow(seeded_db)
    out = update_cashflow_endpoint(
        flow.id,
        CashflowUpdate(
            pool_id=1, occurred_on=TODAY, direction="OUT",
            category="房租", amount=Decimal("35"), note="端点编辑",
        ),
        db=seeded_db, user=_all_scope_user(),
    )
    assert out.amount == Decimal("35.00")
    assert out.note == "端点编辑"


def test_router_delete_cashflow_endpoint(seeded_client, seeded_db, headers, viewer_headers):
    flow = _studio_flow(seeded_db, direction="IN", category="货款")
    path = f"/api/cashflows/{flow.id}"
    body = {"expected": {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN", "amount": "20"}}
    assert seeded_client.request("DELETE", path, headers=viewer_headers, json=body).status_code == 403
    assert seeded_client.request("DELETE", path, headers=headers, json=body).status_code == 204
    assert seeded_client.request("DELETE", path, headers=headers, json=body).status_code == 404
    response = seeded_client.post(f"{path}/reverse", headers=headers, json={
        "reversed_on": TODAY.isoformat(), "reason": "重复处理",
    })
    assert response.status_code == 404


# ----------------------------------------------------- 查询层与零头端点补口
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.overview.balances import pool_balances  # noqa: E402
from app.finance.cashflow.reads.totals import cashflow_totals
from app.finance.cashflow.reads.studio import studio_summary
from app.finance.deposits.deposits_router import (  # noqa: E402
    delete_deposit as delete_deposit_endpoint,
    update_deposit as update_deposit_endpoint,
)
from app.finance.rebate.rebates_router import (  # noqa: E402
    update_rebate as update_rebate_endpoint,
)
from app.finance.reconciliation.resolve import resolve_reconciliation  # noqa: E402


def test_query_list_cashflows_rejects_bad_ledger_type(seeded_db):
    from app.finance.cashflow.reads.list import list_cashflows as query_list

    with pytest.raises(Validation, match="ledger_type 必须为"):
        query_list(seeded_db, ledger_type="NOPE")


def test_cashflow_totals_pool_not_visible(seeded_db):
    total_in, total_out = cashflow_totals(
        seeded_db, pool_id=1, user=_restricted_user(),
    )
    assert total_in == Decimal("0")
    assert total_out == Decimal("0")


def test_studio_summary_filters_pool_scope(seeded_db):
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction="OUT", category="房租",
        amount=Decimal("20"), actor="pytest",
        ledger_type=CashflowLedgerType.STUDIO.value,
    )
    visible = studio_summary(seeded_db, pool_ids=[1, 2], user=_pool1_user())
    assert visible["count"] == 1
    hidden = studio_summary(seeded_db, pool_ids=[9], user=_pool1_user())
    assert hidden["count"] == 0
    assert hidden["income"] == Decimal("0")
    assert hidden["expense"] == Decimal("0")


def test_pool_balances_rejects_unknown_pool(seeded_db):
    # 空 ids 直接返回空表，不查库
    assert pool_balances(seeded_db, []) == {}
    with pytest.raises(NotFound, match="资金账户 999999 不存在"):
        pool_balances(seeded_db, [999999])
    # 池真实存在但用户无权可见：同样拒答
    with pytest.raises(NotFound, match="资金账户 1 不存在"):
        pool_balances(seeded_db, [1], user=_restricted_user())


def test_router_update_rebate_endpoint(seeded_db):
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(
        seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY",
        amount=Decimal("800"), collected_on=TODAY, actor="pytest",
    )
    out = update_rebate_endpoint(
        record.id, RebateUpdate(amount=Decimal("500")),
        db=seeded_db, user=_all_scope_user(),
    )
    assert out.amount == Decimal("500.00")


def test_resolve_reconciliation_with_form_extra(seeded_db):
    from app.finance.reconciliation.reconciliation_router import create_reconciliation

    item = create_reconciliation(
        payload=ReconciliationCreate(
            pool_id=1, reconciled_on=TODAY,
            statement_balance=Decimal("100"),
            reason="对账差异待核销", operator_user_ids=[1],
        ),
        db=seeded_db, user=_all_scope_user(),
    )
    resolved = resolve_reconciliation(
        seeded_db, item.id, actor="pytest", reason="已对平",
        form_extra={"差异说明": "无"}, operator_user_ids=[1],
    )
    assert resolved.status == "RESOLVED"
    assert (resolved.form_extra or {}).get("差异说明") == "无"


def test_router_update_deposit_endpoint(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    out = update_deposit_endpoint(
        deposit.id,
        DepositUpdate(
            pool_id=1, amount=Decimal("120"), paid_on=TODAY,
            operator_user_ids=[1], counterparty_id=deposit.counterparty_id,
        ),
        db=seeded_db, user=_all_scope_user(),
    )
    assert out.paid_amount == Decimal("120.00")


def test_router_delete_deposit_endpoint(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(Validation, match="押金不能删除，请使用取消"):
        delete_deposit_endpoint(deposit.id, db=seeded_db, user=_all_scope_user())
    assert seeded_db.get(Deposit, deposit.id) is not None
