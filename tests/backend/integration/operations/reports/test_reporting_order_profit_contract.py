"""REPORT-01 报表功能契约：月度损益、分润对账、业务损益 与订单利润口径。"""

from __future__ import annotations


import csv

import io

from datetime import date

from decimal import Decimal


from uuid import uuid4


from sqlalchemy import select

from app.business.inventory.account_create import create_account



from app.core.security import CurrentUser



from app.domain.foundation import Pool

from app.domain.trade_models.account import Account



from app.finance.cashflow.writes.create import create_cashflow




from app.business.orders.creation.create import create_order

from app.business.orders.event_processing.event_scenarios import HistoricalEvent
from app.business.orders.event_processing.events import post_event

from app.business.profit_allocation import write as policy_allocations

from app.operations.reports.profit import order_profit_detail

from app.operations.reports.monthly_pnl import monthly_pnl_report


from app.operations.reports.business_pnl import business_pnl_report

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

def test_order_profit_pages_keep_full_totals_and_export(seeded_db, seeded_client, headers):
    orders = []
    for trade_day in (EARLY, D, D):
        order = _order(seeded_db, trade_date=trade_day)
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=trade_day, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=trade_day, actor="pytest")
        orders.append(order)
    params = {"limit": 1, "offset": 1, "sort_desc": True}
    page = seeded_client.get("/api/reports/order-profit", params=params, headers=headers)
    assert page.status_code == 200, page.text
    data = page.json()
    assert data["count"] == 3
    assert [row["order_id"] for row in data["items"]] == [orders[1].id]
    assert data["total"] == {"income": "480.00", "cost": "300.00", "rebate": "0", "net_profit": "180.00"}
    ascending = seeded_client.get("/api/reports/order-profit", params={"limit": 2, "offset": 0, "sort_desc": False}, headers=headers)
    assert [row["order_id"] for row in ascending.json()["items"]] == [orders[0].id, orders[1].id]
    empty = seeded_client.get("/api/reports/order-profit", params={"limit": 1, "offset": 20}, headers=headers).json()
    assert empty["items"] == [] and empty["count"] == 3 and empty["total"] == data["total"]
    for sort, expected in (({}, orders[::-1]), ({"sort_desc": False}, orders)):
        full = seeded_client.get("/api/reports/order-profit", params=sort, headers=headers).json()
        assert [row["order_id"] for row in full["items"]] == [order.id for order in expected]
        tail = seeded_client.get("/api/reports/order-profit", params={**sort, "offset": 1}, headers=headers).json()
        assert tail["items"] == full["items"][1:]
        assert tail["total"] == full["total"] == data["total"]
        assert tail["count"] == full["count"] == 3
        csv_file = seeded_client.get("/api/reports/order-profit/export.csv", params=sort, headers=headers)
        details = [row for row in csv.DictReader(io.StringIO(csv_file.text.lstrip("\ufeff"))) if row["行类型"] == "明细"]
        assert [row["订单号"] for row in details] == [order.order_no for order in expected]
    exported = seeded_client.get("/api/reports/order-profit/export.csv", params={"sort_desc": "true"}, headers=headers)
    rows = [row for row in csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))) if row["行类型"] == "明细"]
    assert [row["订单号"] for row in rows] == [order.order_no for order in reversed(orders)]
    search = {"keyword": " " + orders[1].order_no.lower() + " ", "from": D, "to": D, "order_type": orders[1].order_type}
    matched = seeded_client.get("/api/reports/order-profit", params={**search, "limit": 1}, headers=headers).json()
    assert [row["order_id"] for row in matched["items"]] == [orders[1].id]
    assert matched["count"] == 1 and Decimal(matched["total"]["net_profit"]) == 60
    exported = seeded_client.get("/api/reports/order-profit/export.csv", params=search, headers=headers)
    rows = list(csv.DictReader(io.StringIO(exported.text.lstrip("\ufeff"))))
    assert [row["订单号"] for row in rows if row["行类型"] == "明细"] == [orders[1].order_no]
    for keyword in ("%", "_", "UNKNOWN"):
        empty = seeded_client.get("/api/reports/order-profit", params={**search, "keyword": keyword}, headers=headers).json()
        assert empty["count"] == 0 and Decimal(empty["total"]["net_profit"]) == 0


def test_order_profit_custom_columns_use_order_and_current_account_fields(seeded_db, seeded_client, headers):
    from app.domain.lists import ListCustomColumn

    order = _order(seeded_db)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D, actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=D, actor="pytest")
    order.form_extra = {**(order.form_extra or {}), "profit_note": "订单编码", "shared_tag": "订单旧值"}
    order.option_label_snapshot = {"profit_note": "订单历史名称", "shared_tag": "订单旧名称"}
    account = seeded_db.get(Account, order.account_id)
    account.form_extra = {"shared_tag": "当前库存值"}
    seeded_db.add_all([
        ListCustomColumn(scope="RPT_ORDER_PROFIT", column_key="extra:profit_note", source_key="profit_note", label="订单字段", field_type="TEXT"),
        ListCustomColumn(scope="RPT_ORDER_PROFIT", column_key="extra:shared_tag", source_key="shared_tag", label="库存字段", field_type="TEXT"),
    ])
    seeded_db.commit()
    response = seeded_client.get("/api/reports/order-profit", headers=headers)
    assert response.status_code == 200, response.text
    row = next(item for item in response.json()["items"] if item["order_id"] == order.id)
    assert {key: row["extra_values"][key] for key in ("profit_note", "shared_tag")} == {
        "profit_note": "订单编码", "shared_tag": "当前库存值",
    }
    assert row["option_label_snapshot"] == {"profit_note": "订单历史名称"}
    assert (row["income"], row["cost"], row["net_profit"]) == ("160.00", "100.00", "60.00")
    export = seeded_client.get("/api/reports/order-profit/export.csv", headers=headers)
    assert export.status_code == 200, export.text
    record = next(item for item in csv.DictReader(io.StringIO(export.text.lstrip("\ufeff"))) if item["订单号"] == order.order_no)
    assert (record["订单字段"], record["库存字段"]) == ("订单历史名称", "当前库存值")
    unbound = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest", bind_inventory=False,
                           imported_order_no="DG0997")
    post_event(seeded_db, unbound.id, pool_id=1, event_type="SELL", amount="30", occurred_on=D, actor="pytest", history=HistoricalEvent())
    unbound.account_snapshot = {"game_account": "历史账号", "extra_values": {"shared_tag": "账号快照值"}}
    seeded_db.commit()
    response = seeded_client.get("/api/reports/order-profit", headers=headers)
    row = next(item for item in response.json()["items"] if item["order_id"] == unbound.id)
    assert row["extra_values"]["shared_tag"] == "账号快照值"

def test_order_profit_scopes_downstream_reads_to_requested_sale_dates(seeded_db, monkeypatch):
    in_range = _order(seeded_db, trade_date=D)
    outside = _order(seeded_db, trade_date=EARLY)
    for order, day in ((in_range, D), (outside, EARLY)):
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=day, actor="pytest")
    captured_order_ids: list[list[int]] = []

    def capture_cashflow_order_ids(session, *, order_ids=None, from_date=None, to_date=None):
        captured_order_ids.append(list(order_ids or []))
        return {}

    monkeypatch.setattr(
        "app.operations.reports.profit.cashflow_totals_by_order",
        capture_cashflow_order_ids,
    )

    report = order_profit_detail(seeded_db, from_date=MID_GATE)

    assert [item["order_id"] for item in report["items"]] == [in_range.id]
    assert captured_order_ids == [[in_range.id]]

def test_visible_order_profit_is_complete_while_studio_amounts_follow_pool_scope(seeded_db):
    from app.operations.data_center import data_center_summary

    user = _pool1_user(seeded_db)
    order = _order(seeded_db, trade_date=D)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [user.id]}
    seeded_db.flush()
    post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D, pool_id=1, actor="pytest")
    post_event(seeded_db, order.id, event_type="SELL", amount="300", occurred_on=D, pool_id=2, actor="pytest")
    for pool_id, amount in ((1, "20"), (2, "90")):
        create_cashflow(seeded_db, pool_id=pool_id, occurred_on=D, direction="IN", ledger_type="STUDIO",
            accounting_attribute="SELF_REVENUE", category="OTHER", amount=amount, actor="pytest")

    from dataclasses import replace
    user = replace(user, permissions=frozenset({"finance.read", "report.read"}))
    # 仅能看一个账户时，不能披露另一账户收支，也不能核算为 -100 的亏损。
    assert order_profit_detail(seeded_db, user=user)["items"] == []
    assert business_pnl_report(seeded_db, user=user)["total"]["main_profit"] == 0
    monthly = _month_item(monthly_pnl_report(seeded_db, from_date=D, to_date=D, user=user), "2026-10")
    assert monthly["sales_income"] == 0
    assert monthly["studio_other_income"] == Decimal("20.00")
    assert monthly["operating_profit"] == Decimal("20.00")
    summary = data_center_summary(seeded_db, from_date=D, to_date=D, user=user)
    assert summary["account_sale_profit"] == 0
    assert summary["studio_other_income"] == Decimal("20.00")
    assert summary["profit"] == Decimal("20.00")
    authorized = replace(user, pool_ids=frozenset({1, 2}))
    assert order_profit_detail(seeded_db, user=authorized)["total"]["net_profit"] == Decimal("200.00")
    assert business_pnl_report(seeded_db, user=authorized)["total"]["main_profit"] == Decimal("200.00")
    assert data_center_summary(seeded_db, from_date=D, to_date=D, user=authorized)["profit"] == Decimal("310.00")
