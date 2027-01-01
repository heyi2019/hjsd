"""REPORT-01 报表功能契约：月度损益、分润对账、业务损益 与订单利润口径。"""

from __future__ import annotations


import csv

import io

from datetime import date, datetime

from decimal import Decimal


from uuid import uuid4

import pytest

from sqlalchemy import select

from app.business.inventory.account_create import create_account

from app.core.errors import PermissionDenied


from app.core.security import CurrentUser

from app.core.tokens import build_access_token

from app.domain.enums import (
    OrderStatus,
)

from app.domain.foundation import Pool

from app.domain.trade_models.account import Account


from app.domain.users import User

from app.finance.cashflow.writes.create import create_cashflow




from app.business.orders.creation.create import create_order

from app.business.orders.event_processing.events import post_event

from app.business.profit_allocation import write as policy_allocations



from app.operations.reports.commission import commission_reconciliation


from app.shared.orders.order_amounts import order_amounts

D = date(2026, 10, 4)        # 主测试日（与 m4 一致）

EARLY = date(2026, 9, 15)    # 月初侧样本（用于 from 过滤）

MID_GATE = date(2026, 10, 1)  # 月份闸门

def _order(seeded_db, *, trade_date: date = D, account_id: int | None = None):
    if account_id is None:
        account_id = create_account(
            seeded_db,
            game_account=f"report-{uuid4().hex[:12]}",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        ).id
    return create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=trade_date, actor="pytest",
        account_id=account_id,
    )

def _month_item(data: dict, month: str) -> dict:
    matched = [item for item in data["items"] if item["month"] == month]
    assert matched, f"月份 {month} 不在报表中: {[i['month'] for i in data['items']]}"
    return matched[0]

def _commission_details(data: dict) -> list[dict]:
    return [
        detail
        for order in data["order_groups"]
        for detail in order["orders"]
    ]

def _direct_cost(seeded_db, order_id: int, amount: str, occurred_on: date) -> None:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    create_cashflow(
        seeded_db,
        pool_id=pool.id,
        occurred_on=occurred_on,
        direction="OUT",
        accounting_attribute="SELF_DIRECT_COST",
        category="OTHER",
        amount=Decimal(amount),
        actor="pytest",
        order_id=order_id,
        note="订单直接支出",
    )

def _set_equal_allocations(seeded_db, order) -> None:
    profit = order_amounts(seeded_db, order.id)["PROFIT"]
    company_rate = Decimal("50") if profit < 0 else Decimal("40")
    person_rate = (Decimal("100") - company_rate) / 2
    policy_allocations.set_allocations(seeded_db, order.id, items=[
        {"user_id": 7, "role": "OWNER", "allocation_rate": person_rate},
        {"user_id": 8, "role": "OWNER", "allocation_rate": person_rate},
        {"user_id": None, "role": "OWNER", "allocation_rate": company_rate},
    ], actor="pytest")




def _pool1_user(seeded_db) -> CurrentUser:
    """真实 User 行 + 仅授权池 1 的 CurrentUser。"""
    from app.core.tokens import hash_password
    from app.domain.users import User

    row = User(
        username=f"r2scope-{uuid4().hex[:8]}",
        display_name="月度损益 Scope",
        password_hash=hash_password("scope-pass-123"),
        role="OPERATOR",
        owner_scope="SELF",
        pool_ids=[1],
        team_ids=[],
        is_active=True,
    )
    seeded_db.add(row)
    seeded_db.flush()
    return CurrentUser(
        id=row.id,
        username=row.username,
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset({1}),
        owner_scope="SELF",
    )

def test_commission_pages_keep_filtered_totals_people_and_export(seeded_db, seeded_client, headers):
    from app.settings.users.teams.writes import create_team
    orders = []
    for trade_day in (EARLY, D, D):
        order = _order(seeded_db, trade_date=trade_day)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=trade_day, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=trade_day, actor="pytest")
        _set_equal_allocations(seeded_db, order)
        orders.append(order)
    seeded_db.flush()
    team = create_team(seeded_db, name="排行团队", description=None, actor="pytest")
    params = {"all_people": "true", "user_id": 7, "limit": 1, "offset": 1, "sort_desc": "true"}
    page = seeded_client.get("/api/reports/commission", params=params, headers=headers)
    assert page.status_code == 200, page.text
    result = page.json()
    assert [group["order_id"] for group in result["order_groups"]] == [orders[1].id]
    assert result["total"] == {"order_count": 3, "profit_base": "54.00"}
    scope = {"all_people": "true", "user_id": 7}
    for sort, expected in (({}, orders[::-1]), ({"sort_desc": False}, orders)):
        query = {**scope, **sort}
        full = seeded_client.get("/api/reports/commission", params=query, headers=headers).json()
        assert [group["order_id"] for group in full["order_groups"]] == [order.id for order in expected]
        tail = seeded_client.get("/api/reports/commission", params={**query, "offset": 1}, headers=headers).json()
        assert tail["order_groups"] == full["order_groups"][1:]
        assert tail["total"] == full["total"] == result["total"]
        assert tail["people_summary"] == result["people_summary"]
        csv_file = seeded_client.get("/api/reports/commission/export.csv", params=query, headers=headers)
        details = [row for row in csv.DictReader(io.StringIO(csv_file.text.lstrip("\ufeff"))) if row["行类型"] == "明细"]
        assert [row["订单号"] for row in details] == [order.order_no for order in expected]
    assert [(person["user_id"], person["order_count"], person["profit_base"]) for person in result["people_summary"]] == [(7, 3, "54.00")]
    for status, expected in (("confirmed", 3), ("pending", 0), ("unconfigured", 0)):
        query = {**params, "allocation_status": status}
        filtered = seeded_client.get("/api/reports/commission", params=query, headers=headers)
        assert filtered.json()["total"]["order_count"] == expected
        exported = seeded_client.get("/api/reports/commission/export.csv", params=query, headers=headers)
        assert exported.status_code == 200
        from app.domain.foundation import AuditLog
        record = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REPORT_EXPORT").order_by(AuditLog.id.desc()).limit(1))
        assert record.after_json["allocation_status"] == status
        for order in orders:
            assert (order.order_no in exported.text) == bool(expected)
    assert result["pending_order_count"] == 0
    assert result["unconfigured_order_count"] == 0
    assert {person["user_id"] for person in result["people"]} == {7, 8}
    assert all(row["user_id"] == 7 for row in _commission_details(result))
    policy_allocations.set_allocations(seeded_db, orders[0].id, items=[
        {"user_id": 7, "role": "OWNER", "allocation_rate": Decimal("20")},
        {"user_id": 8, "role": "OWNER", "allocation_rate": Decimal("40")},
        {"user_id": None, "role": "OWNER", "allocation_rate": Decimal("40")},
    ], actor="pytest")
    ranking = seeded_client.get("/api/reports/commission", params={"all_people": "true", "limit": 1}, headers=headers).json()["people_summary"]
    assert [(person["user_id"], person["profit_base"]) for person in ranking] == [(8, "60.00"), (7, "48.00")]
    for dimension in ("ranking", "performance"):
        response = seeded_client.get("/api/reports/analysis", params={"dimension": dimension}, headers=headers)
        assert response.status_code == 200, response.text
        performance = response.json()
        assert [(row["profit"], row["count"]) for row in performance] == [("100.00", 3), ("80.00", 3)]
        assert all(row["kind"] == ("HS" if dimension == "performance" else None) for row in performance)
    page = seeded_client.get("/api/reports/analysis", params={"dimension": "ranking", "limit": 1}, headers=headers)
    assert page.status_code == 200, page.text
    assert page.json()["coverage"] == {"orders": 3, "profit": "180.00", "pending": 0, "unconfigured": 0}
    for dimension, captions in (
        ("ranking", ["分润人员", "个人业绩", "参与订单数", "单均业绩"]),
        ("performance", ["分润人员", "业务类型", "个人业绩", "参与订单数", "单均业绩", "分摊收入", "分摊支出", "亏损单数", "利润率（%）"]),
        ("risk", ["亏损业务", "亏损单数", "亏损总额", "单均亏损"]),
    ):
        csv_response = seeded_client.get(f"/api/reports/analysis/{dimension}/export.csv", headers=headers)
        assert csv_response.status_code == 200, csv_response.text
        assert next(csv.reader(io.StringIO(csv_response.text.lstrip("\ufeff")))) == captions
    detail = seeded_client.get("/api/reports/performance-orders", params={
        "view": "assigned", "user_id": 7, "from": EARLY.isoformat(), "to": EARLY.isoformat(),
    }, headers=headers)
    assert detail.status_code == 200, detail.text
    row, = detail.json()["items"]
    assert (row["order_no"], row["profit"], row["rate"], row["staff_rate"], row["performance"]) == (
        orders[0].order_no, "60.00", "20.00", "60.00", "20.00",
    )
    seeded_db.get(User, 8).team_ids = []
    seeded_db.flush()
    team_performance = seeded_client.get("/api/reports/analysis", params={
        "dimension": "ranking", "team_id": team.id, "from": EARLY.isoformat(), "to": EARLY.isoformat(),
    }, headers=headers)
    assert team_performance.status_code == 200, team_performance.text
    assert [(r["key"], r["count"], r["profit"]) for r in team_performance.json()] == [("7", 1, "20.00")]
    team_ranking = seeded_client.get("/api/reports/commission", params={"all_people": "true", "limit": 1, "team_id": team.id}, headers=headers).json()["people_summary"]
    assert [(person["user_id"], person["profit_base"]) for person in team_ranking] == [(7, "48.00")]
    monthly = seeded_client.get("/api/reports/performance-orders", params={
        "view": "assigned", "user_id": 7, "order_type": "HS", "team_id": team.id, "limit": 1,
    }, headers=headers).json()
    assert monthly["total"] == sum(point["count"] for point in monthly["months"]) == 3
    assert sum(Decimal(point["amount"]) for point in monthly["months"]) == Decimal("80.00")
    assert detail.json()["months"] == [{"month": EARLY.isoformat()[:7], "amount": "20.00", "count": 1}]
    ascending = seeded_client.get("/api/reports/commission", params={**params, "offset": 0, "limit": 2, "sort_desc": "false"}, headers=headers)
    assert [group["order_id"] for group in ascending.json()["order_groups"]] == [orders[0].id, orders[1].id]
    exported = seeded_client.get("/api/reports/commission/export.csv", params={"all_people": "true", "user_id": 7, "sort_desc": "true"}, headers=headers)
    all_rows = list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))
    assert "订单数" in all_rows[0] and "order_count" not in all_rows[0]
    assert next(row for row in all_rows if row["行类型"] == "合计")["订单数"] == "3"
    rows = [row for row in all_rows if row["行类型"] == "明细"]
    assert [row["订单号"] for row in rows] == [order.order_no for order in reversed(orders)]

class TestCommission:
    def test_personal_commission_total_reuses_rounding_without_detail_queries(self, seeded_db):
        from sqlalchemy import event
        from app.workbench.overview.service import workbench_summary

        for sale in ("100.01", "90.00"):
            order = _order(seeded_db)
            post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100.00", occurred_on=D, actor="pytest")
            post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=sale, occurred_on=D, actor="pytest")
            _set_equal_allocations(seeded_db, order)

        user = CurrentUser.build(id=7, username="seeduser7", roles=["OPERATOR"], owner_scope="SELF")
        report = commission_reconciliation(seeded_db, user=user, mine=True, from_date=MID_GATE, to_date=D)
        statements = []
        connection = seeded_db.connection()

        def record(_connection, _cursor, statement, _params, _context, _executemany):
            if statement.lstrip().upper().startswith(("SELECT", "WITH")):
                statements.append(" ".join(statement.lower().split()))

        event.listen(connection, "before_cursor_execute", record)
        try:
            summary = workbench_summary(seeded_db, user=user, from_date=MID_GATE, to_date=D)
        finally:
            event.remove(connection, "before_cursor_execute", record)
        # 盈利一分钱时，人员池四舍五入为一分钱；先配置的 30% 取整为零，
        # 最后配置的人员取得一分钱。亏损单本人承担 2.50 元。
        assert summary["personal_earnings"] == report["total"]["profit_base"] == Decimal("-2.50")
        assert not any("from accounts where accounts.id in" in sql for sql in statements)
        earnings = [sql for sql in statements if "period_orders as" in sql and "order_profit_allocations" in sql]
        assert len(earnings) == 1
        assert "distinct on (orders.id)" in earnings[0]
        assert "left outer join order_events" in earnings[0]
        # personal_commission_total 只取本人分润总额，不得装配 commission_reconciliation
        # 那种「两列 + join orders」逐单查最新售出日期的报表明细 SQL（N+1 风险）。
        # 注意：order_amounts.cashflow_totals_by_order 算「回收收入」会发一条三列批量查询
        # （order_id, occurred_on, amount ... where order_id in (...)）——它是口径必需的
        # 单条批量查询，不是逐单明细，故此处只匹配「occurred_on 后直接 from」的明细形态，放行它。
        assert not any(
            "select order_events.order_id, order_events.occurred_on from" in sql
            for sql in statements
        ), [sql for sql in statements if "order_events.order_id, order_events.occurred_on" in sql]

    def test_commission_limits_profit_calculation_to_order_date_range(self, seeded_db, monkeypatch):
        import app.operations.reports.commission as commission_service

        orders = []
        for trade_day in (EARLY, D, date(2026, 11, 4)):
            order = _order(seeded_db, trade_date=trade_day)
            post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00", occurred_on=trade_day, actor="pytest")
            post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00", occurred_on=trade_day, actor="pytest")
            _set_equal_allocations(seeded_db, order)
            orders.append(order)

        user = CurrentUser.build(id=7, username="seeduser7", roles=["OPERATOR"], owner_scope="SELF")
        calculate = commission_service.cashflow_totals_by_order
        calculated_ids = []

        def track_calculation(session, *, order_ids):
            calculated_ids.append(set(order_ids))
            return calculate(session, order_ids=order_ids)

        monkeypatch.setattr(commission_service, "cashflow_totals_by_order", track_calculation)
        result = commission_reconciliation(seeded_db, user=user, mine=True, from_date=MID_GATE, to_date=D)
        assert calculated_ids == [{orders[1].id}]
        assert result["total"] == {"order_count": 1, "profit_base": Decimal("90.00")}
        assert {item["user_id"] for item in _commission_details(result)} == {7}

        calculated_ids.clear()
        all_time = commission_reconciliation(seeded_db, user=user, mine=True)
        assert calculated_ids == [{order.id for order in orders}]
        assert all_time["total"] == {"order_count": 3, "profit_base": Decimal("270.00")}

    def test_my_commission_only_returns_the_logged_in_users_allocations(self, seeded_db):
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=date.today(),
            actor="seeduser7",
            form_extra={"business_responsible_ids": [8]},
            account_snapshot={"game_account": "my-commission-account"},
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="seeduser7",
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="seeduser7",
        )
        _set_equal_allocations(seeded_db, order)

        user = CurrentUser.build(
            id=7,
            username="seeduser7",
            roles=["OPERATOR"],
            owner_scope="SELF",
            display_name="种子用户7",
        )
        data = commission_reconciliation(
            seeded_db, user=user, mine=True
        )

        assert {item["user_id"] for item in _commission_details(data)} == {7}
        assert data["total"]["order_count"] == 1
        assert data["total"]["profit_base"] == Decimal("90.00")
        assert commission_reconciliation(seeded_db, user=user)["total"]["order_count"] == 0
        assert commission_reconciliation(seeded_db, user=user, mine=True, user_id=8)["total"]["order_count"] == 0
        from app.workbench.overview.service import workbench_summary
        assert workbench_summary(seeded_db, user=user, from_date=D, to_date=D)["personal_earnings"] == Decimal("90.00")

    def test_all_people_commission_can_be_filtered_back_to_one_person(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="seeduser1",
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="seeduser1",
        )
        _set_equal_allocations(seeded_db, order)
        former_employee = seeded_db.get(User, 7)
        assert former_employee is not None
        former_employee.display_name = "离职同事"
        former_employee.is_active = False
        seeded_db.flush()
        # 全员分润需全量数据范围（2026-11-29 收紧门槛）：本用例验证的是历史离职
        # 分润可筛选，不是权限拒绝，故用 ALL 范围用户承载业务断言。
        scoped_user = CurrentUser.build(
            id=7, username="seeduser7", roles=["VIEWER"], owner_scope="ALL"
        )

        all_people = commission_reconciliation(
            seeded_db, user=scoped_user, all_people=True
        )
        assert {item["user_id"] for item in _commission_details(all_people)} == {7, 8, None}
        assert next(item for item in _commission_details(all_people) if item["user_id"] == 7)["user_name"] == "离职同事"
        assert next(person for person in all_people["people"] if person["user_id"] == 7) == {
            "user_id": 7, "user_name": "离职同事", "is_active": False,
        }

        one_person = commission_reconciliation(
            seeded_db, user=scoped_user, all_people=True, user_id=8
        )
        assert {item["user_id"] for item in _commission_details(one_person)} == {8}
        assert {person["user_id"] for person in one_person["people"]} == {7, 8}
        confirmed = commission_reconciliation(seeded_db, user=scoped_user, all_people=True, user_id=8,
                                               allocation_status="confirmed", limit=1, from_date=D, to_date=D)
        ranked = next(person for person in all_people["people_summary"] if person["user_id"] == 8)
        assert ranked["months"] == [{"month": D.isoformat()[:7], "count": 1, "amount": confirmed["total"]["profit_base"]}]
        assert confirmed["total"]["order_count"] == ranked["order_count"]
        assert confirmed["total"]["profit_base"] == confirmed["order_groups"][0]["profit_base"] == ranked["profit_base"]


        personal = commission_reconciliation(seeded_db, user=scoped_user, mine=True)
        assert {person["user_id"] for person in personal["people"]} == {7}
        response = seeded_client.get("/api/reports/commission", params={"all_people": "true", "user_id": 7}, headers=headers)
        assert response.status_code == 200, response.text
        assert _commission_details(response.json())[0]["user_name"] == "离职同事"
        assert {person["user_id"] for person in response.json()["people"]} == {7, 8}
        options = seeded_client.get("/api/users/options", headers=headers)
        assert options.status_code == 200
        assert 7 not in {person["id"] for person in options.json()}

    def test_commission_read_and_csv_require_the_same_full_scope(self, seeded_client, monkeypatch):
        """本人、团队均不得查看或导出全员分润，全部范围也不能省略导出授权。"""
        from app.settings.auth.session import get_current_user

        listing = "/api/reports/commission"
        export = listing + "/export.csv"
        for scope in ("SELF", "TEAM", "ALL"):
            user = CurrentUser(id=7, username="seeduser7", owner_scope=scope, team_ids=frozenset({1}),
                               permissions=frozenset({"report.read", "report.export"}))
            monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
            for path in (listing, export):
                assert seeded_client.get(path, params={"mine": True}).status_code == 200
                result = seeded_client.get(path, params={"all_people": True, "user_id": 8})
                assert result.status_code == (200 if scope == "ALL" else 403)

        viewer = CurrentUser(id=7, username="seeduser7", owner_scope="ALL", permissions=frozenset({"report.read"}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: viewer)
        assert seeded_client.get(listing, params={"all_people": True}).status_code == 200
        assert seeded_client.get(export, params={"all_people": True}).status_code == 403

    def test_all_people_commission_requires_full_data_scope(self, seeded_db):
        """全员分润门槛（2026-11-29 收紧）：SELF/TEAM 用户不得解除 owner_scope。"""
        scoped = CurrentUser.build(
            id=7, username="seeduser7", roles=["VIEWER"], owner_scope="SELF"
        )
        with pytest.raises(PermissionDenied, match="当前数据范围无权查看全员分润"):
            commission_reconciliation(seeded_db, user=scoped, all_people=True)
        with pytest.raises(PermissionDenied, match="当前数据范围无权查看全员分润"):
            commission_reconciliation(seeded_db, user=scoped, all_people=True, team_id=1)
        # 同为 VIEWER 但全量范围：放行，证明门槛按数据范围而非角色收紧。
        full = CurrentUser.build(
            id=7, username="seeduser7", roles=["VIEWER"], owner_scope="ALL"
        )
        commission_reconciliation(seeded_db, user=full, all_people=True)

    def test_allocations_drill_down_and_date_filters(self, seeded_db):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="seeduser1", operator_user_ids=[1],
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="seeduser1", operator_user_ids=[1],
        )
        policy_allocations.set_allocations(
            seeded_db, order.id,
            items=[{"allocation_type": kind, "user_id": 7 if kind == "OPERATION" else None, "role": "OWNER", "allocation_rate": 60 if kind == "OPERATION" else 0} for kind in ("BUY", "SELL", "OPERATION", "COMPANY")],
            actor="pytest",
        )

        data = commission_reconciliation(seeded_db)
        assert set(data["total"]) == {"order_count", "profit_base"}
        assert data["total"]["order_count"] == len(data["order_groups"]) == 1
        for group in data["order_groups"]:
            assert group["orders"]
            assert sum(item["profit_base"] for item in group["orders"]) == group["profit_base"]
        assert len(data["order_groups"]) == 1
        assert data["order_groups"][0]["order_no"] == order.order_no
        assert len(data["order_groups"][0]["orders"]) == 4
        assert all(item["user_name"] == "公司" for item in _commission_details(data) if item["user_id"] is None)
        account = seeded_db.get(Account, order.account_id)
        assert account is not None
        account.inventory_entry_at = datetime(2026, 10, 2, 9, 30)
        seeded_db.flush()
        data = commission_reconciliation(seeded_db)
        assert data["order_groups"][0]["inventory_date"] == date(2026, 10, 2)
        assert data["order_groups"][0]["outbound_date"] == D
        person = next(item for item in _commission_details(data) if item["user_id"] == 7)
        assert person["profit_base"] == 180
        assert person["rate"] == 60

        # 已完成订单与进行中订单都属于有效提成对账范围。
        completed = _order(seeded_db)
        post_event(
            seeded_db, completed.id, pool_id=1, event_type="BUY", amount="500.00",
            occurred_on=D, actor="seeduser1", operator_user_ids=[1],
        )
        post_event(
            seeded_db, completed.id, pool_id=1, event_type="SELL", amount="800.00",
            occurred_on=D, actor="seeduser1", operator_user_ids=[1],
        )
        completed.status = OrderStatus.COMPLETED.value
        policy_allocations.set_allocations(
            seeded_db, completed.id,
            items=[{"allocation_type": kind, "user_id": 7 if kind == "OPERATION" else None, "role": "OWNER", "allocation_rate": 60 if kind == "OPERATION" else 0} for kind in ("BUY", "SELL", "OPERATION", "COMPANY")],
            actor="pytest",
        )

        data = commission_reconciliation(seeded_db)
        person_orders = [item for item in _commission_details(data) if item["user_id"] == 7]
        assert len(person_orders) == 2
        assert {item["order_id"] for item in person_orders} == {
            order.id,
            completed.id,
        }

        # 日期过滤：交易日在区间外 → continue，无数据
        assert (
            commission_reconciliation(
                seeded_db, to_date=date(2026, 10, 1)
            )["order_groups"]
            == []
        )
        assert (
            commission_reconciliation(
                seeded_db, from_date=date(2026, 10, 10)
            )["order_groups"]
            == []
        )

    def test_commission_export_honors_mine_and_user_id(self, seeded_db, seeded_client, headers):
        """分润对账 导出必须跟随页面的「我的收益/指定员工」，不能恒定默认全员口径。"""
        import csv
        import io

        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="pytest",
        )
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="pytest",
        )
        _set_equal_allocations(seeded_db, order)

        def exported_user_ids(query: dict, auth: dict) -> set[int]:
            response = seeded_client.get(
                "/api/reports/commission/export.csv", params=query, headers=auth
            )
            assert response.status_code == 200, response.text
            rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
            person_index = rows[0].index("人员 ID")
            return {int(row[person_index]) for row in rows[1:] if row[0] == "明细" and row[person_index]}

        assert exported_user_ids({"all_people": "true"}, headers) == {7, 8}
        # 指定员工：修复前 user_id 被导出接口忽略，仍导出两人。
        assert exported_user_ids({"all_people": "true", "user_id": "8"}, headers) == {8}

        mine_user = CurrentUser.build(
            id=7, username="seeduser7", roles=["ADMIN"], display_name="种子用户7"
        )
        mine_headers = {"Authorization": f"Bearer {build_access_token(mine_user)}"}
        # 我的收益：修复前 mine 被导出接口忽略，仍导出两人。
        assert exported_user_ids({"mine": "true"}, mine_headers) == {7}

        former_employee = seeded_db.get(User, 7)
        assert former_employee is not None
        former_employee.display_name = "离职同事"
        former_employee.is_active = False
        seeded_db.flush()
        response = seeded_client.get(
            "/api/reports/commission/export.csv", params={"all_people": "true", "user_id": 7}, headers=headers,
        )
        assert response.status_code == 200, response.text
        rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
        name_index = rows[0].index("分润人员")
        assert [row[name_index] for row in rows[1:] if row[0] == "明细"] == ["离职同事"]
