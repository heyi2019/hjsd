"""REPORT-01 报表功能契约：月度损益、分润对账、业务损益 与订单利润口径。"""
from __future__ import annotations


import csv
import io
from datetime import date
from decimal import Decimal
from itertools import groupby
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.foundation import Pool
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.finance.cashflow.writes.create import create_cashflow
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations
from app.operations.reports.business_pnl import business_pnl_report
from app.shared.orders.order_amounts import order_amounts


@pytest.mark.parametrize("report", [
    {"items": [], "total": "invalid"},
    {"items": None, "total": {}},
    {"total": {}},
    {"items": []},
])
def test_report_export_rejects_invalid_internal_report(seeded_client, headers, monkeypatch, report):
    from importlib import import_module

    router = import_module("app.operations.router")
    monkeypatch.setattr(router, "report_for_export", lambda *args, **kwargs: report)
    with pytest.raises((KeyError, TypeError)):
        seeded_client.get("/api/reports/monthly-pnl/export.csv", headers=headers)


@pytest.mark.parametrize(("listing", "export", "prefix"), [
    ("monthly-pnl", "monthly-pnl", "report.pnl"),
    ("order-profit", "order-profit", "report.profit"),
    ("analysis?dimension=ranking", "analysis/ranking", "report.performance"),
    ("analysis?dimension=performance", "analysis/performance", "report.performance"),
])
def test_independent_report_grants_for_read_and_export(seeded_client, monkeypatch, listing, export, prefix):
    """分项报表可独立查看和导出，通用报表权限不能替代任何一项授权。"""
    from app.settings.auth.session import get_current_user

    def request(path, grants):
        user = CurrentUser(id=2, username="test", permissions=frozenset(grants), pool_ids=frozenset({1}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
        return seeded_client.get(f"/api/reports/{path}")

    read = {"finance.read", prefix + ".read"}
    write_csv = read | {prefix + ".export"}
    generic = {"report.read", "report.export"}
    assert request(listing, read).status_code == 200
    csv_path = export + "/export.csv"
    result = request(csv_path, write_csv)
    assert result.status_code == 200
    assert result.headers["content-type"].startswith("text/csv")
    for missing in read:
        assert request(listing, (read - {missing}) | generic).status_code == 403
    for missing in write_csv:
        assert request(csv_path, (write_csv - {missing}) | generic).status_code == 403


def test_report_viewer_can_read_employee_options_for_operations_filter(
    seeded_client, viewer_headers
):
    response = seeded_client.get("/api/users/options", headers=viewer_headers)
    assert response.status_code == 200, response.text
    assert all(item["is_active"] for item in response.json())
    # VIEWER 按自身范围可读分润报表；全员查看（all_people）需全量范围，见门槛测试。
    report = seeded_client.get(
        "/api/reports/commission",
        headers=viewer_headers,
    )
    assert report.status_code == 200, report.text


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


@pytest.mark.parametrize("report_name", ["monthly-pnl", "order-profit", "commission"])
@pytest.mark.parametrize("descending", [False, True])
def test_report_export_matches_page_order(seeded_db, seeded_client, headers, report_name, descending):
    orders = []
    for occurred_on in (EARLY, D, D):
        order = _order(seeded_db, trade_date=occurred_on)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=occurred_on, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=occurred_on, actor="pytest")
        _set_equal_allocations(seeded_db, order)
        orders.append(order)
    response = seeded_client.get(f"/api/reports/{report_name}/export.csv", headers=headers,
        params={"sort_desc": str(descending).lower(), "all_people": "true"})
    assert response.status_code == 200, response.text
    rows = [row for row in csv.DictReader(io.StringIO(response.text.lstrip("\ufeff"))) if row["行类型"] == "明细"]
    if report_name == "monthly-pnl":
        period = {"from": D, "to": D}
        monthly = seeded_client.get("/api/reports/monthly-pnl", params=period, headers=headers).json()
        detail = seeded_client.get("/api/reports/order-profit", params=period, headers=headers).json()
        exported = seeded_client.get("/api/reports/monthly-pnl/export.csv", params=period, headers=headers)
        assert exported.status_code == 200, exported.text
        for record in csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))):
            amount = Decimal(record["订单利润"])
            assert amount == Decimal(record["订单收入"]) - Decimal(record["订单支出"])
            assert amount == Decimal(monthly["total"]["order_profit"]) == Decimal(detail["total"]["net_profit"]) == 120
        assert [row["月份"] for row in rows] == (["2026-10", "2026-09"] if descending else ["2026-09", "2026-10"])
    else:
        order_numbers = [order_no for order_no, _rows in groupby(row["订单号"] for row in rows)]
        expected = [order.order_no for order in orders]
        assert order_numbers == (list(reversed(expected)) if descending else expected)
        if report_name == "commission":
            assert len(rows) > len(order_numbers)  # one group expands to several people, kept together


# --------------------------------------------------------------------- 月度损益 月度


# --------------------------------------------------------------------- 分润对账 提成


# --------------------------------------------------------------------- 业务损益 业务
# --------------------------------------------------------------------- 订单利润明细
# --------------------------------------------------------------------- API 日期参数
class TestReportsApiDateParams:
    def test_from_to_query_aliases(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="1000.00",
            occurred_on=D, actor="pytest",
        )
        _direct_cost(seeded_db, order.id, "200.00", EARLY)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount="1300.00",
            occurred_on=D, actor="pytest",
        )

        pnl = seeded_client.get(
            "/api/reports/monthly-pnl?from=2026-10-01&to=2026-10-31",
            headers=headers,
        )
        assert pnl.status_code == 200, pnl.text
        months = [item["month"] for item in pnl.json()["items"]]
        assert months == ["2026-10"]

        profit = seeded_client.get(
            "/api/reports/order-profit?from=2026-10-01&to=2026-10-31",
            headers=headers,
        )
        assert profit.status_code == 200, profit.text
        assert [item["trade_date"] for item in profit.json()["items"]] == ["2026-10-04"]

        business = seeded_client.get(
            "/api/reports/business-pnl?from=2026-10-01&to=2026-10-31", headers=headers,
        )
        assert business.status_code == 200, business.text
        data = business.json()
        assert [item["order_type"] for item in data["items"]] == [order.order_type]
        for row in (data["items"][0], data["total"]):
            assert {"main_income", "cost", "main_profit"} <= row.keys()
            assert not {"settled_rebate", "uncollected_rebate", "full_income"} & row.keys()
            assert Decimal(row["main_income"]) == Decimal("1300.00")
            assert Decimal(row["cost"]) == Decimal("1200.00")
            assert Decimal(row["main_profit"]) == Decimal("100.00")

    def test_reports_follow_owner_and_pool_scope(self, seeded_client, seeded_db):
        mine = _order(seeded_db)
        mine.form_extra = {"business_responsible_ids": [9]}
        other = _order(seeded_db)
        other.form_extra = {"business_responsible_ids": [8]}
        seeded_db.flush()
        for order, amount in ((mine, "100"), (other, "200")):
            post_event(
                seeded_db, order.id, pool_id=1, event_type="BUY", amount=amount,
                occurred_on=D, actor="pytest",
            )
            post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=amount, occurred_on=D, actor="pytest")

        operator = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({1})
        )
        operator_headers = {"Authorization": f"Bearer {build_access_token(operator)}"}
        profit = seeded_client.get("/api/reports/order-profit", headers=operator_headers)
        assert profit.status_code == 200, profit.text
        assert [row["order_no"] for row in profit.json()["items"]] == [mine.order_no]

        finance = CurrentUser.build(
            id=9,
            username="finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        finance_headers = {"Authorization": f"Bearer {build_access_token(finance)}"}
        funds = seeded_client.get("/api/reports/daily-funds", headers=finance_headers)
        assert funds.status_code == 404

    def test_analysis_page_matches_the_full_ranking_order(self, seeded_client, seeded_db, headers):
        for uid, amount in ((1, "150"), (2, "100")):
            order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [uid]}, trade_date=D, actor="pytest")
            post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("20"), occurred_on=D, actor="pytest")
            post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal(amount), occurred_on=D, actor="pytest")
            _set_equal_allocations(seeded_db, order)
        url = "/api/reports/analysis"
        params = {"dimension": "ranking", "from": D.isoformat(), "to": D.isoformat()}
        whole = seeded_client.get(url, params=params, headers=headers)
        page = seeded_client.get(url, params={**params, "limit": 1, "offset": 1}, headers=headers)
        assert page.status_code == 200, page.text
        assert whole.status_code == 200, whole.text
        assert len(whole.json()) >= 2
        assert page.json()["items"] == whole.json()[1:2]
        assert page.json()["total"] == len(whole.json())
        person = whole.json()[0]
        for kind, expected in [("HS", Decimal(person["profit"])), ("DG", Decimal("0"))]:
            orders = seeded_client.get("/api/reports/performance-orders", headers=headers,
                                       params={"view": "assigned", "user_id": person["key"], "order_type": kind})
            assert orders.status_code == 200, orders.text
            assert sum(Decimal(row["performance"]) for row in orders.json()["items"]) == expected

    @pytest.mark.parametrize(("path", "first_column"), [
        ("/api/reports/order-profit/export.csv", "行类型"),
        ("/api/reports/analysis/customer/export.csv", "购买频次"),
    ])
    def test_report_export_is_csv_and_viewer_cannot_export(
        self, seeded_client, headers, viewer_headers, path, first_column
    ):
        exported = seeded_client.get(
            path,
            params={"from": "2026-10-01", "to": "2026-10-31"},
            headers=headers,
        )
        assert exported.status_code == 200, exported.text
        assert exported.headers["content-type"].startswith("text/csv")
        assert "attachment" in exported.headers["content-disposition"]
        header = next(csv.reader(io.StringIO(exported.content.decode("utf-8-sig"))))
        assert header[0] == first_column
        assert "收入" in header
        assert "income" not in header

        denied = seeded_client.get(path, headers=viewer_headers)
        assert denied.status_code == 403

    def test_scoped_business_pnl_hides_foreign_rebates(self, seeded_db):
        foreign_order = _order(seeded_db)
        foreign_order.form_extra = {**(foreign_order.form_extra or {}), "business_responsible_ids": [8]}
        seeded_db.flush()
        seeded_db.add(
            RebateRecord(
                rebate_no="RB-R5-SCOPE",
                source_order_id=foreign_order.id,
                rebate_type="SELL",
                amount=to_money("500"),
                collected_on=D,
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()
        scoped = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )

        data = business_pnl_report(seeded_db, user=scoped)
        assert all(row["order_type"] != foreign_order.order_type for row in data["items"])


# ----------------------------------------------------- 覆盖补口：池作用域与日期窗口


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


def test_report_reads_use_one_transaction_snapshot(app, v1_engine):
    from fastapi.testclient import TestClient
    from sqlalchemy import event
    from sqlalchemy.orm import Session
    from app.core.database import get_db
    from app.settings.auth.session import get_current_user

    from app.shared.report_snapshot import report_snapshot

    # 同一物理连接在报表事务结束后恢复原设置，外部已开启的事务不受影响。
    with v1_engine.connect() as conn:
        original = conn.exec_driver_sql("SHOW jit").scalar_one()
        conn.rollback()
        with Session(conn) as db:
            report_snapshot(db)
            assert conn.exec_driver_sql("SHOW jit").scalar_one() == "off"
            db.commit()
        assert conn.exec_driver_sql("SHOW jit").scalar_one() == original
        with Session(conn) as db:
            report_snapshot(db)
            assert conn.exec_driver_sql("SHOW jit").scalar_one() == original
        conn.rollback()

    levels = []
    def session():
        with Session(v1_engine) as db:
            event.listen(db, "after_begin", lambda _db, _tx, conn: levels.append(conn.get_isolation_level()))
            yield db

    app.dependency_overrides[get_db] = session
    app.dependency_overrides[get_current_user] = lambda: CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    try:
        with TestClient(app) as client:
            result = client.get("/api/reports/monthly-pnl")
        assert result.status_code == 200, result.text
        assert levels == ["REPEATABLE READ"]
    finally:
        app.dependency_overrides.pop(get_db)
        app.dependency_overrides.pop(get_current_user)
