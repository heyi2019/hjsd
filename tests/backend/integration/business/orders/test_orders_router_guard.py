"""AUTH-01 tests/backend/test_orders_router_guard：orders.router 守卫/权限分支覆盖收口。

直接调用 router 函数（绕过 FastAPI DI 的依赖工厂），触发业务校验与权限拦截分支，
不依赖完整 HTTP 链路，保持与批2-4 守门用例一致的轻量风格。
"""
from __future__ import annotations

import re
from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.enums import AccountStatus
from app.business.orders.creation.create_schema import InitialBuyCreate, InitialCostCreate, OrderCreate
from app.business.orders.creation.create import create_order
from app.business.orders.router_outputs._shared import _order_output
from app.business.orders.router_outputs.list_payload import order_list_payload
from app.business.orders.routers.orders_router import create_order as create_order_endpoint
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_ops.writes import create_customer

TODAY = date(2026, 10, 4)

def _admin() -> CurrentUser:
    return CurrentUser.build(id=1, username="admin", roles=["ADMIN"])

def _auditor() -> CurrentUser:
    return CurrentUser.build(id=3, username="auditor", roles=["AUDITOR"], owner_scope="SELF")

def _finance() -> CurrentUser:
    return CurrentUser.build(id=4, username="finance", roles=["FINANCE"], owner_scope="SELF")

def _new_account(
    seeded_db,
    *,
    game_account: str = "router-acc-001",
    business_mode: str = "SELF",
    inventory_type: str = "RECOVERY",
) -> Account:
    account = Account(
        game_account=game_account,
        pending_order_type={"RECOVERY": "HS", "PICKUP": "TH", "CONSIGNMENT": "DG"}[inventory_type],
        status=AccountStatus.WAITING.value,
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(account)
    seeded_db.commit()
    return account

# ---- create_order 业务校验分支（在 service 调用前即拦截，无需有效账号） ----

@pytest.mark.parametrize(
    "order_type, fields",
    [
        ("TH", {"installment": {
            "contract_type": "PICKUP_SALE", "periods": 1,
            "first_due_on": TODAY, "principal": Decimal("0"),
        }}),
        ("DG", {"form_extra_scope": "CONSIGN"}),
    ],
)
def test_order_create_forbids_operation_fields(order_type, fields):
    with pytest.raises(ValidationError, match="extra_forbidden"):
        OrderCreate(order_type=order_type, trade_date=TODAY, **fields)


def test_create_order_initial_cost_requires_buy_on_hs_th(seeded_db):
    # 373: 初始费用仅适用于同时提交初始买入的回收/提号订单
    payload = OrderCreate(
        order_type="HS",
        trade_date=TODAY,
        initial_costs=[InitialCostCreate(pool_id=1, amount=Decimal("0"), occurred_on=TODAY)],
    )
    with pytest.raises(Validation, match="初始费用仅适用于同时提交初始买入的回收或提号订单"):
        create_order_endpoint(payload, db=seeded_db, user=_admin(), idempotency_key="create-admin")

# ---- create_order 权限拦截分支 ----

def test_create_order_hs_initial_buy_requires_event_perm(seeded_db):
    # 376: HS 初始买入需 order.event.post 或 finance.order.event.post
    payload = OrderCreate(
        order_type="HS",
        trade_date=TODAY,
        initial_buy=InitialBuyCreate(pool_id=1, amount=Decimal("0"), occurred_on=TODAY),
    )
    with pytest.raises(PermissionDenied, match="无权登记买入事件"):
        create_order_endpoint(payload, db=seeded_db, user=_auditor(), idempotency_key="create-auditor")


@pytest.mark.parametrize(("buy", "cost"), [("0", "0"), ("10", "1")])
def test_initial_cost_permission_checked_before_creating_customer(seeded_db, buy, cost):
    from sqlalchemy import select
    from app.domain.parties import Customer

    payload = OrderCreate(
        order_type="HS", trade_date=TODAY,
        customer_input={"display_name": "无权限客户", "role": "SELLER"},
        initial_buy=InitialBuyCreate(pool_id=1, amount=Decimal(buy), occurred_on=TODAY),
        initial_costs=[InitialCostCreate(pool_id=1, amount=Decimal(cost), occurred_on=TODAY)],
    )
    with pytest.raises(PermissionDenied, match="无权登记费用事件"):
        create_order_endpoint(payload, db=seeded_db, user=_finance(), idempotency_key="create-finance")
    seeded_db.flush()
    assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == "无权限客户")) is None

# ---- _order_output：写入回执不回传密码 ----

def test_order_write_response_excludes_game_password(seeded_db):
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_snapshot={"game_account": "x", "game_password": "secret"},
        user=_admin(),
    )
    seeded_db.commit()
    out = _order_output(order)
    assert out.account_snapshot is not None
    assert "game_password" not in out.account_snapshot
    assert order.account_snapshot["game_password"] == "secret"

# ---- order_list_payload：客户/对手方角色回写（249 / 255） ----

def test_order_list_batches_customer_and_counterparty_roles_without_secrets(seeded_db):
    from sqlalchemy import event

    account = _new_account(seeded_db)
    customer = create_customer(seeded_db, display_name="甲", actor="pytest")
    seller = create_customer(seeded_db, display_name="乙", actor="pytest")
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_id=account.id,
        customer_roles=[(customer.id, "BUYER"), (seller.id, "SELLER"), (customer.id, "INSTALLMENT_CUSTOMER")],
        user=_admin(),
    )
    pickup_account = _new_account(
        seeded_db,
        game_account="router-th-acc",
        business_mode="DISTRIBUTION",
        inventory_type="PICKUP",
    )
    cp = create_counterparty(
        seeded_db, display_name="同行乙", type="PEER", actor="pytest"
    )
    pickup = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="TH",
        trade_date=TODAY,
        actor="pytest",
        account_id=pickup_account.id,
        counterparty_roles=[(cp.id, "PEER")],
        user=_admin(),
    )
    seeded_db.commit()
    queries = []
    account_queries = []

    def record_sql(_conn, _cursor, statement, _params, _context, _many):
        sql = " ".join(statement.lower().split())
        if "from order_customer_roles join customers" in sql or "from order_counterparty_roles join counterparties" in sql:
            queries.append(sql)
        # 订单分页元数据通过 JOIN 批量读取库存，也统计独立查询，防止逐单补查。
        if re.search(r"\b(?:from|join) stocks\b", sql):
            account_queries.append(sql)

    connection = seeded_db.connection()
    event.listen(connection, "after_cursor_execute", record_sql)
    try:
        payloads = order_list_payload(seeded_db, [order, pickup])
    finally:
        event.remove(connection, "after_cursor_execute", record_sql)
    assert payloads[1]["party_name"] == "同行乙"
    assert payloads[1]["party_type"] == "counterparty"
    assert payloads[1]["counterparties"] == [{"id": cp.id, "name": "同行乙", "role": "PEER"}]
    assert payloads[0]["party_type"] == "customer"
    assert {(item["name"], item["role"]) for item in payloads[0]["customers"]} == {("甲", "BUYER"), ("乙", "SELLER"), ("甲", "INSTALLMENT_CUSTOMER")}
    assert all(isinstance(item["id"], int) and item["id"] > 0 for item in payloads[0]["customers"])
    assert payloads[0]["party_name"] in {"甲", "乙"}
    assert all({"party_role", "party_created_by", "party_created_at"}.isdisjoint(row) for row in payloads)
    assert len(queries) == 1
    assert "from order_customer_roles join customers" in queries[0]
    assert "from order_counterparty_roles join counterparties" in queries[0]
    assert all(".phone" not in query and ".wechat" not in query and ".note" not in query for query in queries)
    assert payloads[0]["account_game_account"] == account.game_account
    assert payloads[1]["account_game_account"] == pickup_account.game_account
    assert len(account_queries) == 1
    assert ".game_account" in account_queries[0]
    for field in ("game_password", "secondary_images", "wallet_realname_images", "account_images"):
        assert f".{field}" not in account_queries[0]
