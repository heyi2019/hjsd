"""API-01 库存台账筛选、分类、权限及导出一致性。"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.security import CurrentUser
from app.domain.foundation import Pool
from app.domain.trade_models.order import Order
from app.domain.users import Team, User
from app.business.inventory.inventory import inventory_ledger
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 4)


def test_inventory_ledger_applies_saved_age_limits_without_changing_days(seeded_client, seeded_db, headers):
    from app.domain.options import OptionSet

    code = "BUSINESS_OVERVIEW_REMINDERS"
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == code))
    if setting is None:
        seeded_db.add(OptionSet(code=code, label="业务提醒", options=[]))
    for days in (3, 4, 6, 7):
        account = _account(seeded_db, f"age-limit-{days}")
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
        account.inventory_entry_at = datetime.combine(date.today() - timedelta(days=days), datetime.min.time())
    seeded_db.commit()
    url = f"/api/option-sets/{code}"
    current = seeded_client.get(url, headers=headers).json()["options"] or []
    options = [item for item in current if not item["value"].startswith("inventory_age_")]
    options.extend([{"value": "inventory_age_green_max", "label": "3"}, {"value": "inventory_age_yellow_max", "label": "6"}])
    saved = seeded_client.put(url, headers=headers, json={"options": options, "expected_options": current})
    assert saved.status_code == 200, saved.text
    result = seeded_client.get("/api/stocks/inventory/ledger", headers=headers, params={"keyword": "age-limit-"})
    assert result.status_code == 200, result.text
    assert {row["account"]["inventory_age_days"]: row["account"]["inventory_age_level"]
            for row in result.json()["items"]} == {3: "NORMAL", 4: "WARNING", 6: "WARNING", 7: "OVERDUE"}


def test_inventory_sorts_by_entry_time_before_pagination_and_export(seeded_client, seeded_db, headers):
    import csv
    from io import StringIO

    accounts = [_account(seeded_db, f"entry-sort-{index}") for index in range(4)]
    orders = [create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id) for account in accounts]
    for account, entry in zip(accounts, [datetime(2026, 10, 3, 8), datetime(2026, 10, 1, 12), datetime(2026, 10, 3, 8), datetime(2026, 10, 2, 9)], strict=True):
        account.inventory_entry_at = entry
    seeded_db.commit()
    for descending, expected in ((True, [2, 0, 3, 1]), (False, [1, 3, 0, 2])):
        params = {"sort_desc": descending, "keyword": "entry-sort-"}
        first = seeded_client.get("/api/stocks/inventory/ledger", params={**params, "limit": 2}, headers=headers)
        second = seeded_client.get("/api/stocks/inventory/ledger", params={**params, "limit": 2, "offset": 2}, headers=headers)
        assert first.status_code == second.status_code == 200
        rows = first.json()["items"] + second.json()["items"]
        assert [row["order"]["id"] for row in rows] == [orders[index].id for index in expected]
        exported = seeded_client.get("/api/stocks/inventory/ledger/export.csv", params={**params, "mode": "visible"}, headers=headers)
        assert exported.status_code == 200, exported.text
        output = list(csv.DictReader(StringIO(exported.content.decode("utf-8-sig"))))
        assert [row["订单号"] for row in output] == [orders[index].order_no for index in expected]

def _account(seeded_db, game_account: str, **kwargs):
    inventory_type = kwargs.get("inventory_type", "RECOVERY")
    kwargs.setdefault(
        "business_mode",
        "DISTRIBUTION" if inventory_type in {"PICKUP", "CONSIGNMENT"} else "SELF",
    )
    kwargs.setdefault("inventory_type", inventory_type)
    return create_account(
        seeded_db, game_account=game_account, actor="pytest", **kwargs
    )

def _invest_pool(seeded_db) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    return pool

def _buy(seeded_db, account, amount="500"):
    order = create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal(amount),
        occurred_on=TODAY, actor="pytest",
    )
    return order


@pytest.mark.parametrize(("order_type", "business_type"), [
    ("HS", "RECOVERY"), ("TH", "PICKUP"), ("DG", "CONSIGNMENT"),
])
def test_inventory_ledger_supplies_business_type_for_unclassified_stock(seeded_client, seeded_db, headers, order_type, business_type):
    account = _account(seeded_db, f"unclassified-{order_type}", inventory_type=business_type)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=TODAY, actor="pytest", account_id=account.id)
    seeded_db.commit()

    response = seeded_client.get("/api/stocks/inventory/ledger", params={"keyword": account.game_account}, headers=headers)
    assert response.status_code == 200, response.text
    rows = response.json()["items"]
    assert len(rows) == 1
    assert rows[0]["account"]["inventory_type"] == business_type
    assert rows[0]["order"]["id"] == order.id
    assert rows[0]["order"]["business_type"] == business_type


def test_inventory_filter_uses_shared_order_classification(seeded_db, monkeypatch):
    from app.domain.order_classification import BUSINESS_CLASSIFICATION

    account = _account(seeded_db, "classification-single-source")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
    seeded_db.flush()
    monkeypatch.setitem(BUSINESS_CLASSIFICATION, "HS", {**BUSINESS_CLASSIFICATION["HS"], "business_type": "PICKUP"})

    result = inventory_ledger(seeded_db, inventory_type="PICKUP", keyword="classification-single-source")
    assert [row.id for _account_row, row in result["items"]] == [order.id]
    assert result["type_counts"] == {"PICKUP": 1}


@pytest.mark.parametrize("stock_mode", [None, "DISTRIBUTION"])
def test_inventory_ledger_filters_and_exports_order_mode(seeded_client, seeded_db, headers, stock_mode):
    import csv
    from io import StringIO

    account = _account(seeded_db, "order-mode-stock")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
    assert account.pending_order_type is None
    order.account_snapshot = {**(order.account_snapshot or {}), "business_mode": stock_mode}
    seeded_db.commit()

    params = {"keyword": "order-mode-stock", "business_mode": "SELF"}
    response = seeded_client.get("/api/stocks/inventory/ledger", params=params, headers=headers)
    assert response.status_code == 200, response.text
    assert [item["order"]["id"] for item in response.json()["items"]] == [order.id]
    exported = seeded_client.get("/api/stocks/inventory/ledger/export.csv", params={**params, "mode": "visible"}, headers=headers)
    assert exported.status_code == 200, exported.text
    row = next(csv.DictReader(StringIO(exported.content.decode("utf-8-sig"))))
    assert row["业务模式"] == "自营"
    order_export = seeded_client.get("/api/orders/export.csv", params={"mode": "full", **{"keyword": "order-mode-stock"}}, headers=headers)
    assert order_export.status_code == 200, order_export.text
    order_row = next(csv.DictReader(StringIO(order_export.content.decode("utf-8-sig"))))
    assert order_row["业务模式"] == "自营"
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, data={"existing": "update"},
                                 files={"file": ("订单.csv", order_export.content, "text/csv")})
    assert preview.status_code == 200, preview.text
    assert preview.json()["rows"][0]["action"] == "update", preview.json()


class TestCreateAccountGuards:
    def test_inventory_search_matches_order_and_stock_numbers_before_pagination(self, seeded_db):
        target = _account(seeded_db, "target-game-account")
        order = _buy(seeded_db, target)
        _buy(seeded_db, _account(seeded_db, "newer-game-account"))

        for keyword in (order.order_no.lower(), target.stock_no.lower()):
            result = inventory_ledger(seeded_db, keyword=keyword, limit=1)
            assert result["total"] == 1
            assert [item.id for _, item in result["items"]] == [order.id]


    def test_inventory_search_matches_cost_amount(self, seeded_db):
        account = _account(seeded_db, "amount-search-inventory")
        _buy(seeded_db, account, amount="5432.10")
        other = _account(seeded_db, "amount-search-other")
        _buy(seeded_db, other, amount="54321.00")
        result = inventory_ledger(seeded_db, keyword="5,432.10")
        assert result["total"] == 1
        assert result["items"][0][0].id == account.id
        account.cost_amount = Decimal("5500.00")
        seeded_db.flush()
        assert inventory_ledger(seeded_db, keyword="5432.10")["items"][0][0].id == account.id
        assert inventory_ledger(seeded_db, keyword="5500")["items"][0][0].id == account.id


    def test_inventory_ledger_reuses_visible_source_order(self, seeded_client, seeded_db, headers):
        from sqlalchemy import event

        account = _account(seeded_db, "source-order-reuse")
        account.form_extra = {"account_tag": "当前库存值"}
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
        post_event(seeded_db, order.id, event_type="BUY", amount="123.45", occurred_on=TODAY,
                   actor="pytest", pool_id=1)
        seeded_db.flush()
        source_queries = []
        extra_queries = []
        cost_queries = []
        allocation_queries = []

        def record_sql(_conn, _cursor, statement, _params, _context, _many):
            sql = " ".join(statement.lower().split())
            if "from orders where orders.account_id in" in sql:
                source_queries.append(sql)
            if sql.startswith("select stocks.id, stocks.form_extra"):
                extra_queries.append(sql)
            if "from cashflow " in sql and "as cost" in sql:
                cost_queries.append(sql)
            if any(f"from {table} " in sql for table in (
                "profit_allocation_rules", "payroll_order_locks", "order_profit_allocations",
            )):
                allocation_queries.append(sql)

        engine = seeded_db.get_bind()
        event.listen(engine, "after_cursor_execute", record_sql)
        try:
            response = seeded_client.get("/api/stocks/inventory/ledger", headers=headers)
        finally:
            event.remove(engine, "after_cursor_execute", record_sql)

        assert response.status_code == 200, response.text
        row = next(item for item in response.json()["items"] if item["account"]["id"] == account.id)
        assert row["account"]["source_order_id"] == order.id
        assert row["account"]["source_order_no"] == order.order_no
        assert row["account"]["extra_values"] == {"account_tag": "当前库存值"}
        assert source_queries == []
        assert extra_queries == []
        assert len(cost_queries) == 1
        assert allocation_queries == []
        assert row["order"]["allocation_status"] is None
        assert row["order"]["outbound_at"] is None
        assert Decimal(row["account"]["actual_cost"]) == Decimal("123.45")

        from app.business.inventory.router_output import _account_outputs
        admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        normal = _account_outputs(seeded_db, [account], admin)[0]
        reused = _account_outputs(seeded_db, [account], admin, loaded_orders=[order])[0]
        assert reused.model_dump() == normal.model_dump()
        restricted = CurrentUser.build(id=999999, username="limited", roles=["VIEWER"], owner_scope="SELF")
        assert order.business_operator_ids[0] != restricted.id
        limited = _account_outputs(
            seeded_db, [account], restricted, loaded_orders=[order], page_costs={order.id: Decimal("123.45")},
        )[0]
        assert limited.actual_cost is None
        assert limited.source_order_id is None
        assert limited.source_order_no is None

        from app.business.inventory_ledger.inventory_ledger_router import inventory_ledger as ledger_response
        from integration.shared.query_counts import count_selects

        for pool_id, expected_cost in ((1, Decimal("123.45")), (2, None)):
            viewer = CurrentUser(
                id=9, username="scoped", owner_scope="ALL", pool_ids=frozenset({pool_id}),
                permissions=frozenset({"inventory.read", "order.read", "finance.read"}),
            )
            with count_selects(seeded_db) as reads:
                page = ledger_response(db=seeded_db, user=viewer, filters={}, limit=10, offset=0, include_images=False)
            entry = next(item for item in page.items if item.account.id == account.id)
            assert entry.account.actual_cost == expected_cost
            assert (entry.order["cost_amount"] is None) == (expected_cost is None)
            assert sum(n for (sql, _), n in reads.items()
                       if "SELECT orders.id " in sql and "SELECT cashflow.order_id" in sql
                       and "cashflow.pool_id NOT IN" in sql) == 1

        owner = seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id)).first()
        team = Team(code="ledger", name="库存组")
        other_team = Team(code="other", name="其他组")
        seeded_db.add_all([team, other_team])
        seeded_db.flush()
        owner.team_ids = [team.id]
        order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [owner.id]}
        seeded_db.flush()
        scoped_users = [
            CurrentUser.build(id=owner.id, username=owner.username, roles=["VIEWER"], owner_scope="SELF"),
            CurrentUser.build(id=999999, username="team", roles=["VIEWER"], owner_scope="TEAM", team_ids=frozenset({team.id})),
            restricted,
            CurrentUser.build(id=999999, username="other-team", roles=["VIEWER"], owner_scope="TEAM", team_ids=frozenset({other_team.id})),
        ]
        for scoped_user, visible in zip(scoped_users, [True, True, False, False], strict=True):
            expected = _account_outputs(seeded_db, [account], scoped_user)[0]
            source_queries.clear()
            event.listen(engine, "after_cursor_execute", record_sql)
            try:
                actual = _account_outputs(seeded_db, [account], scoped_user, loaded_orders=[order])[0]
            finally:
                event.remove(engine, "after_cursor_execute", record_sql)
            assert actual.source_order_id == (order.id if visible else None)
            assert actual.source_order_no == (order.order_no if visible else None)
            assert actual.model_dump() == expected.model_dump()
            assert source_queries == []


    def test_inventory_ledger_reuses_facet_counts_for_total(self, seeded_db):
        from sqlalchemy import event

        for name in ("facet-query-hit", "facet-query-other"):
            account = _account(seeded_db, name)
            create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
        unclassified = _account(seeded_db, "facet-query-unclassified")
        legacy_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=unclassified.id)
        legacy_order.order_type = "OTHER"
        legacy_order.account_snapshot = None
        seeded_db.flush()
        statements = []

        def record_sql(_conn, _cursor, statement, _params, _context, _many):
            if statement.lstrip().lower().startswith(("select", "with")):
                statements.append(statement)

        connection = seeded_db.connection()
        event.listen(connection, "before_cursor_execute", record_sql)
        try:
            result = inventory_ledger(seeded_db, keyword="facet-query-hit")
        finally:
            event.remove(connection, "before_cursor_execute", record_sql)

        assert result["total"] == 1
        assert result["facet_total"] == 3
        assert result["type_counts"] == {"RECOVERY": 2}
        assert result["total"] == result["stats"]["account_count"]
        assert len(statements) == 4
        assert sum(" from option_sets " in f" {' '.join(sql.lower().split())} " for sql in statements) == 2
        assert sum(" from game_type_options " in f" {' '.join(sql.lower().split())} " for sql in statements) == 1
        date_filtered = inventory_ledger(seeded_db, date_from=date.today() + timedelta(days=1))
        assert date_filtered["total"] == 0
        assert date_filtered["facet_total"] == 3
        assert date_filtered["type_counts"] == {"RECOVERY": 2}

        owner = seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id)).first()
        team = Team(code="facet", name="库存统计组")
        for order in seeded_db.scalars(select(Order)).all():
            order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [owner.id]}
        hidden_account = _account(seeded_db, "facet-query-hit-hidden")
        create_order(seeded_db, form_extra={"business_responsible_ids": [2]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=hidden_account.id)
        seeded_db.flush()
        seeded_db.add(team)
        seeded_db.flush()
        owner.team_ids = [team.id]
        seeded_db.flush()
        team_user = CurrentUser.build(id=999999, username="team-viewer", roles=["VIEWER"], owner_scope="TEAM", team_ids=frozenset({team.id}))
        statements.clear()
        event.listen(connection, "before_cursor_execute", record_sql)
        try:
            scoped = inventory_ledger(seeded_db, keyword="facet-query-hit", user=team_user)
        finally:
            event.remove(connection, "before_cursor_execute", record_sql)
        assert scoped["total"] == 1
        assert scoped["facet_total"] == 3
        assert scoped["type_counts"] == {"RECOVERY": 2}
        assert scoped["stats"] == result["stats"]
        assert sum("users.team_ids" in sql.lower() for sql in statements) == 1
        assert sum(" from audit_logs " in f" {' '.join(sql.lower().split())} " for sql in statements) == 1


    def test_inventory_order_summary_reuses_loaded_accounts(self, seeded_db):
        from sqlalchemy import event
        from app.business.orders.router_outputs.list_payload import order_list_payload

        account = _account(seeded_db, "inventory-summary-reuse")
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id)
        expected = order_list_payload(seeded_db, [order])
        statements = []

        def record_sql(_conn, _cursor, statement, _params, _context, _many):
            statements.append(" ".join(statement.lower().split()))

        connection = seeded_db.connection()
        event.listen(connection, "before_cursor_execute", record_sql)
        try:
            actual = order_list_payload(seeded_db, [order], accounts=[account])
        finally:
            event.remove(connection, "before_cursor_execute", record_sql)

        assert actual == expected
        assert not any(" from stocks " in sql for sql in statements)
        assert sum("order_customer_roles" in sql or "order_counterparty_roles" in sql for sql in statements) == 1
        assert sum("from installments" in sql and "order_customer_roles" in sql for sql in statements) == 1
        event_queries = [sql for sql in statements if "order_events.operator_user_ids" in sql]
        assert len(event_queries) == 1
        assert "direct_cost" in event_queries[0]
        assert "order_events.reason" not in event_queries[0]


    def test_inventory_ledger_filters_by_inventory_operator(self, seeded_db):
        users = list(seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id)).all())
        hit = _account(seeded_db, "inventory-operator-hit")
        miss = _account(seeded_db, "inventory-operator-miss")
        hit_order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=hit.id, form_extra={"business_responsible_ids": [users[0].id]})
        create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=miss.id, form_extra={"business_responsible_ids": [users[1].id]})

        result = inventory_ledger(seeded_db, inventory_operator_ids=[users[0].id])

        assert [order.id for _account_row, order in result["items"]] == [hit_order.id]


    def test_dashboard_inventory_cards_match_ledger_and_age_filter(self, seeded_client, seeded_db, headers):
        old = _account(seeded_db, "dashboard-inventory-old")
        recent = _account(seeded_db, "dashboard-inventory-recent")
        boundary = _account(seeded_db, "dashboard-inventory-boundary")
        unlinked = _account(seeded_db, "dashboard-inventory-unlinked")
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=old.id)
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=recent.id)
        create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest", account_id=boundary.id)
        old.inventory_entry_at = datetime.combine(date.today() - timedelta(days=45), datetime.min.time())
        recent.inventory_entry_at = datetime.combine(date.today() - timedelta(days=10), datetime.min.time())
        boundary.inventory_entry_at = datetime.combine(date.today() - timedelta(days=30), datetime.min.time())
        unlinked.inventory_entry_at = datetime.combine(date.today() - timedelta(days=45), datetime.min.time())
        seeded_db.flush()
        dashboard = seeded_client.get("/api/workbench/summary", headers=headers).json()["inventory"]
        ledger = seeded_client.get("/api/stocks/inventory/ledger", headers=headers).json()
        overdue = seeded_client.get("/api/stocks/inventory/ledger", params={"age_gt_days": 30}, headers=headers).json()
        aging = seeded_client.get("/api/stocks/inventory/ledger", params={"age_gt_days": 7}, headers=headers).json()
        invalid = seeded_client.get("/api/stocks/inventory/ledger", params={"age_gt_days": 1000000}, headers=headers)
        assert invalid.status_code == 422 and "age_gt_days" in invalid.text
        assert dashboard["account_count"] == ledger["total"] == 3
        assert dashboard["overdue_count"] == overdue["total"] == 1
        assert dashboard["aging_count"] == aging["total"] == 3
        assert [item["account"]["id"] for item in overdue["items"]] == [old.id]
        assert {item["account"]["id"] for item in aging["items"]} == {old.id, recent.id, boundary.id}


def test_inventory_ledger_reads_operator_names_once(seeded_db, seeded_client, headers):
    """库存账号与订单复用同一批负责人姓名，顺序与登记一致。"""
    from integration.shared.query_counts import count_selects

    account = _account(seeded_db, "shared-operators")
    for uid, name in ((1, "甲"), (2, "乙")):
        seeded_db.get(User, uid).display_name = name
    seeded_db.flush()
    create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", account_id=account.id,
                 form_extra={"business_responsible_ids": [2, 1]})
    seeded_db.flush()
    with count_selects(seeded_db) as reads:
        response = seeded_client.get("/api/stocks/inventory/ledger?include_images=false", headers=headers)
    assert response.status_code == 200
    row = next(item for item in response.json()["items"] if item["account"]["id"] == account.id)
    assert row["account"]["inventory_operator"] == row["order"]["inventory_operator"] == "乙、甲"
    assert sum(n for (sql, _), n in reads.items() if "FROM users " in sql and "users.id IN" in sql) == 1
