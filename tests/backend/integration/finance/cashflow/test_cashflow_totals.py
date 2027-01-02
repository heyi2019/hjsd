"""CASHFLOW-01 资金流水列表合计（total_in / total_out）契约（FIN-04）。

背景：合计原先由前端对当页（`limit` 上限 2000）求和，流水超过上限就静默少算，
且用浮点累加金额。现改为服务端按**同一套筛选条件**聚合，本文件锁住四件事：

1. 合计不受 `limit` / `offset` 影响；
2. 合计随筛选参数变化（方向）；
3. 关键字覆盖摘要 / 流水号，且合计跟随关键字；
4. 关键字里的 `%` `_` 被转义，不当通配符用。
"""
from __future__ import annotations

import csv
import io
from datetime import date
from decimal import Decimal
from uuid import uuid4
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select, update
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.business.orders.creation.create import create_order
from app.domain.base import Base
from app.domain.foundation import Pool
from app.domain.parties import Counterparty, Customer, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.cashflow import Cashflow
from app.domain.users import User
from app.finance.cashflow.reads.page import cashflow_page
from app.settings.field_definitions.seeds import seed_foundation

pytestmark = pytest.mark.db

TODAY = date(2026, 10, 4)


def test_team_cashflow_empty_and_out_of_range_keep_totals(seeded_db, seeded_client, headers):
    from app.settings.users.teams.writes import create_team
    from app.finance.cashflow.writes.create import create_cashflow
    from app.shared.team_scope import bind_team

    team = create_team(seeded_db, name="资金测试工作室", description=None, actor="pytest")
    scoped = {**headers, "X-Team-Id": str(team.id)}
    empty = seeded_client.get("/api/cashflows/studio-summary", headers=scoped)
    assert empty.status_code == 200, empty.text
    assert empty.json()["count"] == 0 and empty.json()["items"] == []
    bind_team(seeded_db, team.id)
    create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY, ledger_type="STUDIO", direction="IN",
                    amount="15", category="其他", actor="pytest")
    seeded_db.flush()
    page = seeded_client.get("/api/cashflows/studio-summary", headers=scoped, params={"offset": 10})
    assert page.status_code == 200, page.text
    assert page.json()["count"] == 1 and page.json()["items"] == []
    assert Decimal(page.json()["income"]) == Decimal("15")


def test_cashflow_shared_filter_never_exposes_unauthorized_pool(seeded_db):
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import Order
    from app.finance.shared.cashflow_filters import _apply_cashflow_filters

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    flow = Cashflow(flow_no="SR99990", pool_id=pool.id, occurred_on=TODAY, direction="IN", category="OTHER",
                    accounting_attribute="OTHER_INCOME", source_type="MANUAL", amount=Decimal("10"),
                    created_by="pytest", updated_by="pytest")
    seeded_db.add(flow)
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="scope-test", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset())
    stmt = select(Cashflow).outerjoin(Order, Order.id == Cashflow.order_id)
    assert seeded_db.scalars(_apply_cashflow_filters(stmt, session=seeded_db, pool_id=pool.id, user=user)).all() == []
    assert seeded_db.scalars(_apply_cashflow_filters(stmt, session=seeded_db, pool_ids=[pool.id], user=user)).all() == []
    allowed = CurrentUser.build(id=1, username="scope-test", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({pool.id}))
    assert flow in seeded_db.scalars(_apply_cashflow_filters(stmt, session=seeded_db, pool_id=pool.id, user=allowed)).all()
    for pools, expected in (([], 0), ([pool.id], 10)):
        viewer = CurrentUser.build(id=1, username="scope-test", roles=["OPERATOR"],
                                   owner_scope="ALL", pool_ids=frozenset(pools))
        page = cashflow_page(seeded_db, sort_desc=True, limit=1, offset=0, user=viewer)
        assert page["income"] == expected
        assert page["count"] == len(pools)


def test_postgresql_cashflow_retains_cents_at_decimal_precision_limit(seeded_db):
    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    amount = Decimal("9007199254740991.99")
    flow = Cashflow(flow_no="SR99991", pool_id=pool.id, occurred_on=TODAY, direction="IN", category="OTHER",
                    accounting_attribute="OTHER_INCOME", source_type="MANUAL", amount=amount,
                    created_by="pytest", updated_by="pytest")
    seeded_db.add(flow)
    seeded_db.flush()
    seeded_db.refresh(flow)
    assert flow.amount == amount


@pytest.fixture
def committed_finance_client(v1_engine, app):
    """导出使用独立连接；用独立测试库模拟真实请求边界与已提交数据。"""
    database = f"heijin_export_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=5)
    try:
        Base.metadata.create_all(engine)
        with Session(engine, autoflush=False) as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add_all([
                User(id=1, username="seeduser1", display_name="种子用户1", password_hash="unused"),
                User(id=2, username="seeduser2", display_name="种子用户2", password_hash="unused"),
            ])
            session.commit()

        def request_db():
            with Session(engine, autoflush=False) as session:
                try:
                    yield session
                    session.commit()
                except Exception:
                    session.rollback()
                    raise

        app.dependency_overrides[get_db] = request_db
        with TestClient(app) as client:
            yield client, engine
    finally:
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()


def _create(client, headers, *, direction: str, amount: str, note: str, occurred_on: date = TODAY) -> dict:
    payload = {
        "pool_id": 1,
        "occurred_on": occurred_on.isoformat(),
        "direction": direction,
        "category": "OPERATING",
        "amount": amount,
        "note": note,
    }
    response = client.post("/api/cashflows", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    return response.json()


def _totals(client, headers, **params):
    """取一次列表响应里的合计；默认 limit=1，用来证明合计不吃分页。"""
    response = client.get(
        "/api/cashflows", params={"limit": 1, **params}, headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    return Decimal(str(body["total_in"])), Decimal(str(body["total_out"])), body


def test_deposit_loss_keeps_ledger_rows_without_duplicate_expense(committed_finance_client, headers):
    """押金损失保留明细、笔数和导出金额，不重复计入现金支出。"""
    client, engine = committed_finance_client
    with Session(engine) as db:
        for number, direction, category, amount in (
            ("ZC99981", "OUT", "DEPOSIT_HOLD", "200.00"),
            ("SR99981", "IN", "DEPOSIT_RELEASE", "75.00"),
            ("ZC99982", "OUT", "日用", "25.00"),
            ("ZC99983", "OUT", "DEPOSIT_LOSS", "100.00"),
        ):
            db.add(Cashflow(flow_no=number, pool_id=1, occurred_on=TODAY, direction=direction,
                            category=category, accounting_attribute="DEPOSIT", source_type="DEPOSIT",
                            amount=Decimal(amount), note="押金合计验证", created_by="pytest", updated_by="pytest"))
        db.commit()

    # 无关键字的首屏也须计入重分类笔数，翻到空页仍保留整期合计。
    income, expense, empty = _totals(client, headers, occurred_from=TODAY, occurred_to=TODAY, offset=10)
    assert (income, expense, empty["count_in"], empty["count_out"], empty["items"]) == (75, 200, 1, 3, [])

    for filters, expected in (({}, (4, 75, 200)), ({"direction": "OUT"}, (3, 0, 200)),
                              ({"category": "日用"}, (1, 0, 0))):
        params = {"keyword": "押金合计验证", **filters}
        income, expense, page = _totals(client, headers, **params)
        assert (page["total"], income, expense) == expected
        result = client.get("/api/cashflows/totals", headers=headers, params=params)
        assert result.status_code == 200, result.text
        assert (Decimal(result.json()["total_in"]), Decimal(result.json()["total_out"])) == (income, expense)
        if filters.get("category") == "日用":
            assert page["items"][0]["is_reclassification"] is True
            assert page["items"][0]["flow_no"] == "ZC99982"
            assert Decimal(page["items"][0]["amount"]) == 25
    exported = client.get("/api/cashflows/export.csv", headers=headers, params={"keyword": "押金合计验证"})
    assert exported.status_code == 200, exported.text
    rows = csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff")))
    amounts = {row["流水号"]: Decimal(row["金额"]) for row in rows}
    assert amounts == {"ZC99981": 200, "SR99981": 75, "ZC99982": 25, "ZC99983": 100}


@pytest.mark.parametrize("endpoint", ["/api/cashflows", "/api/cashflows/studio-summary"], ids=["ledger", "studio"])
def test_cashflow_page_uses_one_snapshot_during_correction(committed_finance_client, headers, endpoint):
    from app.finance.cashflow.writes.create import create_cashflow
    from integration.shared.historical_reversal import historical_reversal as reverse_cashflow
    from app.finance.cashflow.writes.studio import delete_cashflow
    from app.finance.cashflow.cashflow_schemas import StudioCashflowDeleteExpected

    client, engine = committed_finance_client
    with Session(engine) as setup:
        income_id, duplicate_id, expense_id = [
            create_cashflow(setup, pool_id=1, occurred_on=TODAY, ledger_type="STUDIO", direction=direction,
                            amount=amount, category="其他", actor="pytest").id
            for direction, amount in [("IN", "150"), ("IN", "100"), ("OUT", "30")]
        ]
        setup.commit()

    # 写事务已完成变更，读取首条流水 SQL 返回后才提交，确定性跨越读快照边界。
    with Session(engine) as writer:
        for flow_id, direction, amount in [(duplicate_id, "IN", "100"), (expense_id, "OUT", "30")]:
            expected = StudioCashflowDeleteExpected(pool_id=1, occurred_on=TODAY, direction=direction, amount=amount)
            delete_cashflow(writer, flow_id, expected=expected, actor="pytest")
        reversal_id = reverse_cashflow(writer, income_id, reversed_on=TODAY, reason="误录", actor="pytest").id
        committed = False

        def correct_after_first_read(_conn, _cursor, statement, _params, _context, _many):
            nonlocal committed
            sql = statement.lstrip().lower()
            if not committed and "matched_flows" in sql and sql.startswith(("select", "with")):
                writer.commit()
                committed = True

        event.listen(engine, "after_cursor_execute", correct_after_first_read)
        try:
            response = client.get(endpoint, headers=headers)
        finally:
            event.remove(engine, "after_cursor_execute", correct_after_first_read)
        assert committed

    studio = endpoint.endswith("/studio-summary")

    def snapshot(response):
        assert response.status_code == 200, response.text
        body = response.json()
        rows = [(row["id"], row["is_reversed"]) for row in body["items"]]
        if studio:
            return rows, (body["count"], Decimal(body["income"]), Decimal(body["expense"]), Decimal(body["net"]))
        return rows, (body["total"], Decimal(body["total_in"]), Decimal(body["total_out"]))

    old_totals = (3, 250, 30, 220) if studio else (3, 250, 30)
    new_totals = (2, 0, 0, 0) if studio else (2, 150, 150)
    assert snapshot(response) == ([(expense_id, False), (duplicate_id, False), (income_id, False)], old_totals)
    assert snapshot(client.get(endpoint, headers=headers)) == ([(reversal_id, False), (income_id, True)], new_totals)
    assert snapshot(client.get(endpoint, headers=headers, params={"offset": 2})) == ([], new_totals)


def test_totals_cover_all_rows_while_items_respect_limit(seeded_client, headers):
    base_in, base_out, base = _totals(seeded_client, headers)

    _create(seeded_client, headers, direction="IN", amount="100.00", note="合计-入1")
    _create(seeded_client, headers, direction="IN", amount="250.50", note="合计-入2")
    _create(seeded_client, headers, direction="OUT", amount="30.00", note="合计-出1")

    total_in, total_out, body = _totals(seeded_client, headers)

    # limit=1 只回 1 条明细，合计仍覆盖全部命中行。
    assert len(body["items"]) == 1
    assert body["total"] >= 3
    assert body["count_in"] - base["count_in"] == 2
    assert body["count_out"] - base["count_out"] == 1
    assert total_in - base_in == Decimal("350.50")
    assert total_out - base_out == Decimal("30.00")

    filtered_in, filtered_out, filtered = _totals(seeded_client, headers, direction="IN")
    assert filtered["total"] >= 2
    assert filtered["count_in"] == body["count_in"]
    assert filtered["count_out"] == 0
    assert filtered_out == Decimal("0")
    assert filtered_in == total_in

    _, _, empty_page = _totals(seeded_client, headers, offset=body["total"])
    assert empty_page["items"] == []
    assert empty_page["count_in"] == body["count_in"]
    assert empty_page["count_out"] == body["count_out"]


def test_keyword_matches_note_and_flow_no_and_totals_follow(seeded_client, headers):
    marker = f"探针{uuid4().hex[:8]}"
    created = _create(seeded_client, headers, direction="IN", amount="66.60", note=marker)

    total_in, total_out, body = _totals(seeded_client, headers, keyword=marker)
    assert body["total"] == 1
    assert total_in == Decimal("66.60")
    assert total_out == Decimal("0")

    # 流水号也能搜到，大小写不敏感。
    by_flow_no = seeded_client.get(
        "/api/cashflows",
        params={"limit": 10, "keyword": created["flow_no"].lower()},
        headers=headers,
    )
    assert by_flow_no.status_code == 200, by_flow_no.text
    assert by_flow_no.json()["total"] == 1
    _create(seeded_client, headers, direction="OUT", amount="1.00", note=created["flow_no"])
    exact = seeded_client.get("/api/cashflows", params={"flow_no": created["flow_no"], "pool_id": created["pool_id"]}, headers=headers)
    assert exact.status_code == 200
    assert [row["id"] for row in exact.json()["items"]] == [created["id"]]
    assert exact.json()["total"] == 1


def test_cashflow_keyword_matches_visible_order_parties(seeded_db, seeded_client, headers):
    order = create_order(seeded_db, order_type="TH", trade_date=TODAY, actor="pytest", form_extra={"business_responsible_ids": [9]})
    customer = Customer(customer_no="KH-SEARCH-81", display_name="搜索客户甲", owner_id=9, created_by="pytest", updated_by="pytest")
    partner = Counterparty(counterparty_no="CP-SEARCH-29", display_name="搜索合作方乙", type="PEER", created_by="pytest", updated_by="pytest")
    customer.source = "客户渠道_甲"
    partner.source = "合作来源_乙"
    seeded_db.add_all([customer, partner])
    seeded_db.flush()
    seeded_db.add_all([
        OrderCustomerRole(order_id=order.id, customer_id=customer.id, role="BUYER"),
        OrderCustomerRole(order_id=order.id, customer_id=customer.id, role="SELLER"),
        OrderCounterpartyRole(order_id=order.id, counterparty_id=partner.id, role="PEER"),
        Cashflow(flow_no="SR-PARTY-SEARCH", order_id=order.id, pool_id=1, occurred_on=TODAY,
                 amount=Decimal("12.25"), direction="IN", category="OTHER", note="甲乙核对备注",
                 created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.flush()

    for keyword in ("搜索客户甲", "kh-search-81", "搜索合作方乙", "cp-search-29", order.order_no, "甲乙核对备注"):
        result = seeded_client.get("/api/cashflows", headers=headers, params={"keyword": keyword})
        assert result.status_code == 200, result.text
        data = result.json()
        assert data["total"] == 1
        assert [item["flow_no"] for item in data["items"]] == ["SR-PARTY-SEARCH"]
        assert Decimal(data["total_in"]) == Decimal("12.25")

    # 业务台账支持按来源搜索，资金流水只匹配名称和编号。
    for term in (customer.source, partner.source):
        orders = seeded_client.get("/api/orders", headers=headers, params={"keyword": term})
        assert [row["id"] for row in orders.json()["items"]] == [order.id]
        flows = seeded_client.get("/api/cashflows", headers=headers, params={"keyword": term})
        assert flows.json()["total"] == 0

    no_order = CurrentUser.build(id=9, username="flow-no-order", roles=[], owner_scope="SELF", pool_ids=frozenset({1}),
                                 custom_permissions=frozenset({"cashflow.read", "customer.read", "counterparty.read"}))
    for term in (customer.customer_no, partner.counterparty_no):
        assert cashflow_page(seeded_db, sort_desc=True, limit=10, offset=0, keyword=term, user=no_order)["count"] == 0

    limited = CurrentUser.build(id=9, username="flow-search", roles=[], owner_scope="SELF", pool_ids=frozenset({1}),
                                custom_permissions=frozenset({"cashflow.read", "order.read"}))
    for keyword in ("搜索客户甲", "搜索合作方乙"):
        result = cashflow_page(seeded_db, sort_desc=True, limit=10, offset=0, keyword=keyword, user=limited)
        assert result["count"] == 0
    result = cashflow_page(seeded_db, sort_desc=True, limit=10, offset=0, keyword=order.order_no, user=limited)
    assert result["count"] == 1


def test_keyword_wildcards_are_escaped(seeded_client, headers):
    _create(seeded_client, headers, direction="IN", amount="9.99", note="普通摘要")

    # 未转义时 "%" 会匹配全部行，这里必须 0 命中。
    _, _, body = _totals(seeded_client, headers, keyword="%")
    assert body["total"] == 0
    assert Decimal(str(body["total_in"])) == Decimal("0")

    _create(seeded_client, headers, direction="IN", amount="12.34", note=r"引用_A\50%")
    _create(seeded_client, headers, direction="IN", amount="50.00", note="引用XA 50")
    for keyword in ("_A", "\\", "50%"):
        total_in, _, body = _totals(seeded_client, headers, keyword=keyword)
        assert body["total"] == 1
        assert total_in == Decimal("12.34")


def test_cashflow_list_and_export_display_selected_operator_names(committed_finance_client, headers):
    seeded_client, _engine = committed_finance_client
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "ledger_type": "STUDIO",
               "direction": "OUT", "accounting_attribute": "OPERATING_EXPENSE",
               "category": "房租", "amount": "100", "operator_user_ids": [1, 2]}
    created = seeded_client.post("/api/cashflows", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert created.status_code == 201, created.text
    flow_no = created.json()["flow_no"]
    assert created.json()["operator"] == "种子用户1、种子用户2"
    listing = seeded_client.get("/api/cashflows", params={"keyword": flow_no}, headers=headers)
    assert listing.status_code == 200, listing.text
    assert listing.json()["items"][0]["operator"] == "种子用户1、种子用户2"
    exported = seeded_client.get("/api/cashflows/export.csv", params={"keyword": flow_no}, headers=headers)
    assert exported.status_code == 200, exported.text
    assert "种子用户1、种子用户2" in exported.text
    updated = seeded_client.put(f"/api/cashflows/{created.json()['id']}", json={**payload, "operator_user_ids": [2]}, headers=headers)
    assert updated.status_code == 200, updated.text
    listing = seeded_client.get("/api/cashflows", params={"keyword": flow_no}, headers=headers)
    assert listing.json()["items"][0]["operator"] == "种子用户2"
    legacy = _create(seeded_client, headers, direction="IN", amount="10", note="未选操作人")
    assert legacy["operator"] == "admin"


def test_export_accepts_keyword_instead_of_leaking_query_object(committed_finance_client, headers):
    """导出路由曾漏传 keyword：路由默认值 `Query(None)` 被原样带进 SQL 条件 → 500。

    关键字加在列表接口后，导出（直接调用 `list_cashflows`）也必须显式传，
    否则 `keyword.strip()` 作用在 Query 对象上。这里同时锁住「导出按关键字过滤」。
    """
    seeded_client, _engine = committed_finance_client
    created = _create(seeded_client, headers, direction="IN", amount="12.34", note="导出关键字-甲")

    hit = seeded_client.get(
        "/api/cashflows/export.csv",
        params={"keyword": created["flow_no"]},
        headers=headers,
    )
    assert hit.status_code == 200, hit.text
    assert created["flow_no"] in hit.text

    miss = seeded_client.get(
        "/api/cashflows/export.csv",
        params={"keyword": "绝不可能命中的关键字-zzz"},
        headers=headers,
    )
    assert miss.status_code == 200, miss.text
    assert created["flow_no"] not in miss.text

    # 导出与列表使用相同的账户权限，不能通过指定账户绕过范围。
    from app.core.security import CurrentUser
    from app.finance.cashflow.cashflows_read_router import read_access

    scoped = CurrentUser(id=1, username="admin", roles=(), permissions=frozenset({"cashflow.read"}),
                         pool_ids=frozenset({2}), owner_scope="SELF")
    seeded_client.app.dependency_overrides[read_access.dependency] = lambda: scoped
    try:
        hidden = seeded_client.get("/api/cashflows/export.csv", headers=headers,
                                   params={"pool_id": 1, "keyword": created["flow_no"]})
        assert hidden.status_code == 200, hidden.text
        assert created["flow_no"] not in hidden.text
    finally:
        seeded_client.app.dependency_overrides.pop(read_access.dependency, None)


def test_cashflow_export_translates_studio_dictionary_code(committed_finance_client, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from scripts.test_example_seed import seed_example_catalog

    client, engine = committed_finance_client
    with Session(engine) as session:
        seed_catalog(session, actor="pytest")
        seed_example_catalog(session)
        session.commit()
    response = client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "OUT", "ledger_type": "STUDIO",
        "accounting_attribute": "OPERATING_EXPENSE", "category": "studio_expense_item_01", "amount": "120",
    })
    assert response.status_code == 201, response.text
    exported = client.get("/api/cashflows/export.csv", headers=headers)
    assert exported.status_code == 200, exported.text
    assert "房租" in exported.text
    assert "studio_expense_item_01" not in exported.text


def test_cashflow_export_displays_chinese_labels_like_list(committed_finance_client, headers):
    seeded_client, engine = committed_finance_client
    with Session(engine) as session:
        pool_name = session.scalar(select(Pool.name).where(Pool.id == 1))
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "ledger_type": "STUDIO",
               "direction": "OUT", "accounting_attribute": "OPERATING_EXPENSE",
               "category": "房租", "amount": "100"}
    created = seeded_client.post("/api/cashflows", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert created.status_code == 201, created.text
    response = seeded_client.get("/api/cashflows/export.csv", headers=headers,
                                 params={"keyword": created.json()["flow_no"]})
    assert response.status_code == 200, response.text
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    assert len(rows) == 1
    assert rows[0]["账簿"] == "工作室运营"
    assert rows[0]["收支"] == "支出"
    assert rows[0]["核算属性"] == "工作室运营支出"
    assert rows[0]["来源"] == "手工登记"
    assert rows[0]["类别"] == "房租"
    assert rows[0]["资金账户"] == pool_name
    business = seeded_client.post("/api/cashflows", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        **payload, "ledger_type": "BUSINESS", "accounting_attribute": "SELF_DIRECT_COST", "category": "BUY",
    })
    assert business.status_code == 201, business.text
    response = seeded_client.get("/api/cashflows/export.csv", headers=headers,
                                 params={"keyword": business.json()["flow_no"]})
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    assert rows[0]["账簿"] == "业务资金"
    assert rows[0]["资金账户"] == pool_name
    assert rows[0]["类别"] == "买入"
    assert rows[0]["核算属性"] == "回收成本"


def test_export_has_no_row_cap_and_respects_date_range(committed_finance_client, headers, monkeypatch):
    from app.finance.cashflow import cashflows_read_router as cashflows_router

    seeded_client, engine = committed_finance_client
    monkeypatch.setattr(cashflows_router, "CASHFLOW_EXPORT_BATCH_SIZE", 3)
    for index in range(3):
        _create(seeded_client, headers, direction="IN", amount=str(10 + index), note=f"导出测试{index}\n第二行")
    _create(seeded_client, headers, direction="IN", amount="10", note="范围外流水", occurred_on=date(2026, 10, 5))
    totals_queries = []
    batch_counts = []

    def record_totals(_conn, _cursor, statement, _params, _context, _many):
        sql = statement.lower()
        if "count(*) over ()" in sql and "from cashflow" in sql:
            batch_counts.append(sql)
        if "from cashflow" in sql and ("sum(" in sql or ("count(" in sql and " over (" not in sql)):
            totals_queries.append(statement)

    event.listen(engine, "before_cursor_execute", record_totals)
    try:
        response = seeded_client.get("/api/cashflows/export.csv", headers=headers)
    finally:
        event.remove(engine, "before_cursor_execute", record_totals)
    assert response.status_code == 200, response.text
    assert totals_queries == []
    assert len(batch_counts) == 1
    assert all(f"导出测试{index}" in response.text for index in range(3))
    assert "范围外流水" in response.text
    ascending = seeded_client.get("/api/cashflows/export.csv", headers=headers, params={"sort_desc": False})
    assert ascending.status_code == 200, ascending.text
    assert ascending.text.index("导出测试0") < ascending.text.index("范围外流水")
    csv_rows = list(csv.reader(io.StringIO(response.text.lstrip("\ufeff"))))
    assert len(csv_rows) == 5
    assert sum(row[0] == "行类型" for row in csv_rows) == 1
    assert any("导出测试0\n第二行" in row for row in csv_rows)
    narrowed = seeded_client.get("/api/cashflows/export.csv", headers=headers, params={"occurred_from": "2026-10-04", "occurred_to": "2026-10-04"})
    assert narrowed.status_code == 200, narrowed.text
    assert all(f"导出测试{index}" in narrowed.text for index in range(3))
    assert "范围外流水" not in narrowed.text


@pytest.mark.parametrize("change", ["insert", "move"])
def test_export_uses_one_snapshot_when_rows_change_between_batches(committed_finance_client, headers, monkeypatch, change):
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.cashflow import cashflows_read_router as cashflows_router

    seeded_client, engine = committed_finance_client
    original_numbers = [
        _create(seeded_client, headers, direction="IN", amount=str(10 + index), note=f"导出快照-{index}")["flow_no"]
        for index in range(4)
    ]
    monkeypatch.setattr(cashflows_router, "CASHFLOW_EXPORT_BATCH_SIZE", 2)
    original_list = cashflows_router.finance_list_cashflows
    injected = []

    def insert_after_first_batch(session, **kwargs):
        items, total = original_list(session, **kwargs)
        if kwargs["offset"] == 0 and not injected:
            with Session(engine) as writer:
                if change == "insert":
                    new_flow = create_cashflow(writer, pool_id=1, occurred_on=date(2026, 10, 5), direction="IN",
                                               category="OTHER", amount="20", note="导出期间新增", actor="pytest")
                    injected.append(new_flow.flow_no)
                else:
                    writer.execute(update(Cashflow).where(Cashflow.flow_no == original_numbers[0]).values(
                        occurred_on=date(2026, 10, 5), note="导出期间修改",
                    ))
                    injected.append(original_numbers[0])
                writer.commit()
        return items, total

    monkeypatch.setattr(cashflows_router, "finance_list_cashflows", insert_after_first_batch)
    response = seeded_client.get("/api/cashflows/export.csv", headers=headers)
    assert response.status_code == 200, response.text
    rows = list(csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))))
    numbers = [row["流水号"] for row in rows]
    assert len(injected) == 1
    assert len(numbers) == len(original_numbers)
    assert set(numbers) == set(original_numbers)
    assert "导出期间修改" not in response.text


def test_cashflow_idempotency_conflict_distinct_keys_and_missing_key(committed_finance_client, headers):
    client, engine = committed_finance_client
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN",
               "category": "OPERATING", "amount": "17.25", "note": "独立提交"}
    one = {**headers, "Idempotency-Key": "submission-one"}
    first = client.post("/api/cashflows", json=payload, headers=one)
    replay = client.post("/api/cashflows", json=payload, headers=one)
    assert replay.status_code == 201 and replay.json() == first.json()
    balance = client.get("/api/pools/1/balance", headers=headers)
    assert balance.status_code == 200 and balance.json()["available"] == "17.25"
    confirmed = client.post("/api/cashflows/confirmation", json=payload, headers=one)
    assert confirmed.status_code == 200 and confirmed.json() == first.json()
    unmatched = client.post("/api/cashflows/confirmation", json={**payload, "amount": "99"}, headers=one)
    assert unmatched.status_code == 200 and unmatched.json() is None
    conflict = client.post("/api/cashflows", json={**payload, "amount": "18"}, headers=one)
    two = {**headers, "Idempotency-Key": "submission-two"}
    equivalent = {**payload, "direction": " in ", "amount": "17.250"}
    warning = client.post("/api/cashflows", json=equivalent, headers=two)
    assert warning.status_code == 409 and warning.json()["code"] == "POSSIBLE_DUPLICATE"
    other = client.post("/api/cashflows", json=equivalent, headers={
        **two, "X-Duplicate-Confirmation": warning.json()["details"]["confirmation"],
    })
    missing = client.post("/api/cashflows", json=payload, headers=headers)
    assert first.status_code == other.status_code == 201
    assert missing.status_code == 422
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "IDEMPOTENCY_KEY_CONFLICT"
    assert first.json()["id"] != other.json()["id"]
    with Session(engine) as session:
        assert len(session.scalars(select(Cashflow).where(Cashflow.note == "独立提交")).all()) == 2


def test_cashflow_failed_request_does_not_consume_key(committed_finance_client, headers):
    client, engine = committed_finance_client
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN",
               "category": "OPERATING", "amount": "0", "note": "失败重试"}
    request_headers = {**headers, "Idempotency-Key": "failed-submission"}
    assert client.post("/api/cashflows", json=payload, headers=request_headers).status_code == 422
    unconfirmed = client.post("/api/cashflows/confirmation", json=payload, headers=request_headers)
    assert unconfirmed.status_code == 200 and unconfirmed.json() is None
    success = client.post("/api/cashflows", json={**payload, "amount": "12"}, headers=request_headers)
    assert success.status_code == 201, success.text
    with Session(engine) as session:
        assert len(session.scalars(select(Cashflow).where(Cashflow.note == "失败重试")).all()) == 1


def test_cashflow_concurrent_retries_commit_once(committed_finance_client, headers):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    client, engine = committed_finance_client
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN",
               "category": "OPERATING", "amount": "25", "note": "并发重试"}
    request_headers = {**headers, "Idempotency-Key": "concurrent-submission"}
    barrier = Barrier(2, timeout=10)

    def synchronize_inserts(_conn, _cursor, statement, _params, _context, _many):
        # 仅同步两次业务提交。保存最近收款摘要的系统记录只由成功获得幂等键的请求写入。
        if statement.startswith("INSERT INTO idempotency_records") and _params.get("key") == "concurrent-submission":
            barrier.wait()

    event.listen(engine, "before_cursor_execute", synchronize_inserts)
    try:
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda _: client.post("/api/cashflows", json=payload, headers=request_headers), range(2)))
    finally:
        event.remove(engine, "before_cursor_execute", synchronize_inserts)
    assert [result.status_code for result in results] == [201, 201]
    assert results[0].json() == results[1].json()
    with Session(engine) as session:
        assert len(session.scalars(select(Cashflow).where(Cashflow.note == "并发重试")).all()) == 1
    balance = client.get("/api/pools/1/balance", headers=headers)
    assert balance.status_code == 200, balance.text
    assert balance.json()["available"] == "25.00"


def test_cashflow_idempotency_scopes_user_and_rechecks_current_pool_access(seeded_client, seeded_db):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token

    def token(user_id, pools):
        user = CurrentUser.build(id=user_id, username=f"test-idem-{user_id}", roles=["FINANCE"],
                                 pool_ids=frozenset(pools), owner_scope="SELF")
        return {"Authorization": f"Bearer {build_access_token(user)}", "Idempotency-Key": "shared-key"}

    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN",
               "category": "OPERATING", "amount": "17", "note": "用户隔离"}
    first = seeded_client.post("/api/cashflows", json=payload, headers=token(101, [1]))
    seeded_db.flush()
    check = "/api/cashflows/confirmation"
    foreign = seeded_client.post(check, json=payload, headers=token(102, [1]))
    assert foreign.status_code == 200 and foreign.json() is None
    assert seeded_client.post(check, json=payload, headers=token(101, [])).status_code == 404
    other = seeded_client.post("/api/cashflows", json={**payload, "amount": "18"}, headers=token(102, [1]))
    revoked = seeded_client.post("/api/cashflows", json=payload, headers=token(101, []))
    assert first.status_code == other.status_code == 201
    assert first.json()["id"] != other.json()["id"]
    assert revoked.status_code == 404
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.note == "用户隔离")).all()) == 2


def test_cashflow_retry_rechecks_current_account_after_edit(seeded_client, seeded_db):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token

    user = CurrentUser.build(id=101, username="retry-pool-user", roles=["FINANCE"],
                             pool_ids=frozenset({1}), owner_scope="SELF")
    headers = {"Authorization": f"Bearer {build_access_token(user)}", "Idempotency-Key": "moved-pool"}
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN",
               "category": "OPERATING", "amount": "17", "note": "账户变更"}
    first = seeded_client.post("/api/cashflows", json=payload, headers=headers)
    assert first.status_code == 201, first.text
    flow = seeded_db.get(Cashflow, first.json()["id"])
    flow.pool_id = 2
    seeded_db.flush()
    replay = seeded_client.post("/api/cashflows", json=payload, headers=headers)
    assert replay.status_code == 404


def test_cashflow_post_write_failure_rolls_back_key_and_business_write(committed_finance_client, headers, monkeypatch):
    from app.finance.cashflow import cashflows_write_router as cashflows_router

    client, engine = committed_finance_client
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "IN",
               "category": "OPERATING", "amount": "17", "note": "事务回滚"}
    request_headers = {**headers, "Idempotency-Key": "transaction-retry"}
    original = cashflows_router.complete_idempotency

    def fail_before_completion(record, response):
        raise RuntimeError("injected failure after business write")

    monkeypatch.setattr(cashflows_router, "complete_idempotency", fail_before_completion)
    with pytest.raises(RuntimeError, match="injected failure"):
        client.post("/api/cashflows", json=payload, headers=request_headers)
    with Session(engine) as session:
        assert not session.scalars(select(Cashflow).where(Cashflow.note == "事务回滚")).all()
    monkeypatch.setattr(cashflows_router, "complete_idempotency", original)
    retry = client.post("/api/cashflows", json=payload, headers=request_headers)
    assert retry.status_code == 201, retry.text
    with Session(engine) as session:
        assert len(session.scalars(select(Cashflow).where(Cashflow.note == "事务回滚")).all()) == 1


class TestCashflowListScope:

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

        last_page = seeded_client.get(
            "/api/cashflows", params={"keyword": "CF-TOTAL-", "limit": 2, "offset": 2},
            headers=scoped_headers,
        )
        assert last_page.status_code == 200, last_page.text
        assert [row["flow_no"] for row in last_page.json()["items"]] == ["CF-TOTAL-1"]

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
            form_extra={"business_responsible_ids": [9]},
        )
        foreign_order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="other",
            form_extra={"business_responsible_ids": [8]},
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


def test_cashflow_export_matches_visible_ledger_and_pool(committed_finance_client, headers):
    """列表、合计和导出同时遵守账户及账簿权限，指定不可见账户不扩大范围。"""
    from app.finance.cashflow.writes.create import create_cashflow
    from app.settings.auth.session import get_current_user

    client, engine = committed_finance_client
    with Session(engine) as db:
        other = Pool(code="OTHER_POOL", name="其他账户", created_by="pytest", updated_by="pytest")
        db.add(other)
        db.flush()
        other_id = other.id
        for pool_id, ledger, amount in ((1, "BUSINESS", "12.34"), (1, "STUDIO", "56.78"),
                                        (other_id, "BUSINESS", "90.12")):
            create_cashflow(db, pool_id=pool_id, ledger_type=ledger, direction="IN", amount=amount,
                            category="其他", occurred_on=TODAY, actor="pytest")
        db.commit()

    user = CurrentUser.build(id=1, username="seeduser1", roles=[], pool_ids=frozenset({1}),
                             custom_permissions=frozenset({"cashflow.read", "cashflow.export"}))
    client.app.dependency_overrides[get_current_user] = lambda: user
    try:
        for filters, expected in (({}, Decimal("12.34")), ({"pool_id": other_id}, Decimal("0"))):
            income, expense, page = _totals(client, headers, **filters)
            assert (income, expense) == (expected, 0)
            totals = client.get("/api/cashflows/totals", headers=headers, params=filters).json()
            assert (Decimal(totals["total_in"]), Decimal(totals["total_out"])) == (expected, 0)
            export = client.get("/api/cashflows/export.csv", headers=headers, params=filters)
            assert export.status_code == 200, export.text
            rows = list(csv.DictReader(io.StringIO(export.text.lstrip("\ufeff"))))
            assert len(rows) == page["total"] == int(bool(expected))
            assert [row["流水号"] for row in rows] == [row["flow_no"] for row in page["items"]]
            assert sum(Decimal(row["金额"]) for row in rows) == expected
        for endpoint in ("", "/totals", "/export.csv"):
            denied = client.get("/api/cashflows" + endpoint, headers=headers, params={"ledger_type": "STUDIO"})
            assert denied.status_code == 403
    finally:
        client.app.dependency_overrides.pop(get_current_user, None)
