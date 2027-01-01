"""PROFIT-01 分润两种录入口径的契约测试。

口径（2026-10-26 用户裁决「不止可以填比例，也可以填金额，两个都选填」）：

- **按人模式**（items 不带 allocation_type）：每行一个姓名（user_id，空=公司归属），
  比例与金额都选填、同一行只能填一个。
  - 2026 年 10 月及之后的订单：公司占固定比例，未分配部分归最后一名人员。
- **按动作模式**（items 都带 allocation_type）：入库、售出、运营和公司四项。
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations
from app.core.errors import Validation
from app.domain.foundation import AuditLog
from app.domain.trade_models.order import Order, OrderEvent
from app.operations.reports.commission import commission_reconciliation


D = date(2026, 10, 17)


def _order_with_profit(seeded_db, *, buy: str = "1000", sell: str = "1500", sale_date: date = D) -> int:
    """造一单有已过账 BUY/SELL 的订单，利润 = sell - buy。"""
    account = create_account(
        seeded_db,
        game_account=f"alloc-{buy}-{sell}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        form_extra={"business_responsible_ids": [1]},
        trade_date=D,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(buy),
        occurred_on=D, actor="pytest", pool_id=1,
    )
    post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal(sell),
        occurred_on=sale_date, actor="pytest", pool_id=1, operator_user_ids=[1],
    )
    return order.id


def test_fallback_action_actors_use_latest_posted_events_in_one_query(seeded_db):
    from sqlalchemy import event
    from app.business.profit_allocation.candidates import resolve_action_actor_ids
    from app.domain.users import User

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {}
    for item in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)):
        if item.event_type in {"BUY", "SELL"}:
            item.operator_user_ids = [1 if item.event_type == "BUY" else 2]
    seeded_db.add_all([
        OrderEvent(order_id=order_id, event_no="LATEST-BUY", event_type="BUY", amount=0, occurred_on=D,
                   is_posted=True, operator_user_ids=[2], created_by="pytest", updated_by="pytest"),
        OrderEvent(order_id=order_id, event_no="UNPOSTED-BUY", event_type="BUY", amount=0, occurred_on=D,
                   is_posted=False, operator_user_ids=[1], created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.get(User, 2).is_active = False
    seeded_db.flush()
    statements = []
    user_statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        if "from order_events" in statement.lower():
            statements.append(statement)
        if "from users" in statement.lower():
            user_statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert resolve_action_actor_ids(seeded_db, order) == {"BUY": [2], "SELL": [2]}
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert len(statements) == 1
    assert len(user_statements) == 1


def test_action_actors_load_with_bounded_user_queries(seeded_db):
    from sqlalchemy import event
    from app.business.profit_allocation.candidates import resolve_action_actor_ids

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    # BUY 走表单负责人；SELL 无表单字段，直接取 SELL 事件 operator_user_ids（[1]）。
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [1]}
    seeded_db.flush()
    statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        if "from users" in statement.lower():
            statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert resolve_action_actor_ids(seeded_db, order) == {"BUY": [1], "SELL": [1]}
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    # 表单负责人和历史操作人共用一次查询，只有表单负责人要求在职。
    assert len(statements) == 1
    from app.domain.users import User
    seeded_db.get(User, 1).is_active = False
    seeded_db.flush()
    with pytest.raises(Validation, match="BUY 动作操作人不存在或已停用"):
        resolve_action_actor_ids(seeded_db, order)
    assert resolve_action_actor_ids(seeded_db, order, strict=False) == {"BUY": [], "SELL": [1]}


def test_action_save_resolves_operators_once_and_respects_cleared_fields(seeded_db, monkeypatch):
    """逐行分润保存只解析一次操作人，明确清空后展示和保存均不查历史动作。"""
    from sqlalchemy import event
    from app.business.profit_allocation.candidates import allocation_candidates, resolve_action_actor_ids
    from app.business.profit_allocation.writes import action

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {"business_responsible_ids": [1]}
    seeded_db.flush()
    calls = []

    def resolve(*args, **kwargs):
        calls.append(order_id)
        return resolve_action_actor_ids(*args, **kwargs)

    monkeypatch.setattr(action, "resolve_action_actor_ids", resolve)
    rows = policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "role": "BUYER", "allocation_rate": "30"},
        {"allocation_type": "SELL", "role": "SALES", "allocation_rate": "30"},
        {"allocation_type": "OPERATION", "role": "SERVICE", "allocation_rate": "0"},
    ])
    assert calls == [order_id]
    assert [row["user_id"] for row in rows if row["allocation_type"] in {"BUY", "SELL"}] == [1, 1]
    order.form_extra = {"business_responsible_ids": [], "sell_responsible_ids": [], "operation_responsible_ids": [2]}
    seeded_db.flush()
    queries = []

    def capture(_conn, _cursor, statement, _parameters, _context, _many):
        if "from order_events" in statement.lower():
            queries.append(statement)

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert resolve_action_actor_ids(seeded_db, order) == {"BUY": [], "SELL": []}
        assert allocation_candidates(seeded_db, order) == {"BUY": [], "SELL": [], "OPERATION": [2], "COMPANY": []}
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert not queries


def test_action_allocation_rejects_stale_draft_then_recovers_after_expense(seeded_db, seeded_client, headers):
    """按动作配置的固定分润超额后，可通过分润表单重新配置并恢复对账。"""
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    url = f"/api/orders/{order_id}/profit-allocations"
    before = seeded_client.get(url, headers=headers).json()
    draft = {"expected_revision": before["revision"], "amounts_changed": True, "items": [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "275"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "25"},
        {"allocation_type": "OPERATION", "employee_ids": [], "role": "SERVICE", "allocation_amount": "0"},
    ]}
    saved = seeded_client.put(url, headers=headers, json=draft)
    assert saved.status_code == 200, saved.text
    assert before["order_profit"] == saved.json()["order_profit"]
    draft["items"][0]["allocation_amount"] = "270"
    stale = seeded_client.put(url, headers=headers, json=draft)
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"

    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER", amount="300", actor="pytest", order_id=order_id)
    view = seeded_client.get(url, headers=headers).json()
    assert view["needs_adjustment"] is True
    rows = view["form_rows"]
    next(row for row in rows if row["allocation_type"] == "BUY")["allocation_rate"] = "40"
    rows = [{**row, "allocation_rate": row["allocation_rate"] or None,
             "allocation_amount": row["allocation_amount"] or None} for row in rows]
    response = seeded_client.put(url, headers=headers, json={
        "items": rows, "amounts_changed": False, "rates_changed": True, "expected_order_profit": "200.00",
        "remainder_recipient": {"allocation_type": "SELL", "user_id": 1},
    })
    assert response.status_code == 200, response.text
    assert response.json()["needs_adjustment"] is False
    assert commission_reconciliation(seeded_db, order_id=order_id)["total"]["profit_base"] == Decimal("200")


def test_action_rows_can_omit_company_when_company_rate_is_configured(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    assert order is not None
    order.form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [1]}

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "30"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "30"},
            {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "0"},
        ],
    )

    company = next(row for row in rows if row["allocation_type"] == "COMPANY")
    assert company["allocation_rate"] == "40.00"


def test_action_amount_audit_keeps_each_final_split_in_order(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    for buy_amount in ("100.01", "120.50"):
        policy_allocations.set_allocations(seeded_db, order_id, actor="pytest", items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": buy_amount},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "100"},
            {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_amount": "0"},
        ])

    entries = seeded_db.scalars(select(AuditLog).where(
        AuditLog.entity_type == "order", AuditLog.entity_id == order.order_no,
        AuditLog.action == "PROFIT_ALLOCATION_SET",
    ).order_by(AuditLog.id)).all()
    # 500 元利润，公司按 40% 保存。运营收取人员 300 元中的余数，两次保存的人员比例均为零。
    assert len(entries) == 2
    assert entries[0].before_json["allocations"] == []
    assert entries[1].before_json["allocations"] == entries[0].after_json["allocations"]
    assert entries[1].reason == "修改分润"
    for entry, buy, remainder in zip(entries, ("100.01", "120.50"), ("99.99", "79.50")):
        assert entry.actor == "pytest"
        assert all(line["name"] and line["name"] in line["detail"] for line in entry.after_json["allocations"])
        assert [{key: line[key] for key in ("user_id", "role", "allocation_type", "rate", "amount", "resolved_amount")}
                for line in entry.after_json["allocations"]] == [
            {"user_id": 1, "role": "BUYER", "allocation_type": "BUY", "rate": "0.00", "amount": buy, "resolved_amount": buy},
            {"user_id": 1, "role": "SALES", "allocation_type": "SELL", "rate": "0.00", "amount": "100.00", "resolved_amount": "100.00"},
            {"user_id": 2, "role": "SERVICE", "allocation_type": "OPERATION", "rate": "0.00", "amount": remainder, "resolved_amount": remainder},
            {"user_id": None, "role": "OWNER", "allocation_type": "COMPANY", "rate": "40.00", "amount": "0.00", "resolved_amount": "200.00"},
        ]


def test_action_amount_rows_keep_configured_company_share(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    assert order is not None
    order.form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [1]}

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "33.33", "allocation_amount": "100"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "33.33", "allocation_amount": "100"},
            {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "0", "allocation_amount": "0"},
        ],
    )

    company = next(row for row in rows if row["allocation_type"] == "COMPANY")
    assert company["allocation_rate"] == "40.00"
    assert company["allocation_amount"] == "0.00"
    for negative_amount in ("-100", "-600"):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"allocation_type": "BUY", "user_id": 1, "role": "BUYER", "allocation_amount": "600"},
                {"allocation_type": "SELL", "user_id": 1, "role": "SALES", "allocation_amount": negative_amount},
                {"allocation_type": "OPERATION", "user_id": 1, "role": "SERVICE", "allocation_amount": "0"},
                {"allocation_type": "COMPANY", "role": "OWNER", "allocation_rate": "100" if negative_amount == "-600" else "0"},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "600"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "-100"},
            {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
        ])

def test_saved_recipients_and_percentage_audit_survive_unchanged_form(seeded_client, seeded_db, headers):
    """同人兼入库售出，运营分润另有其人，查看和原样提交均保留人员、比例、余数及历史金额。"""
    order_id = _order_with_profit(seeded_db, buy="9100", sell="9975")
    order = seeded_db.get(Order, order_id)
    order.form_extra = {"business_responsible_ids": [1], "delivery_responsible_ids": [1]}
    seeded_db.flush()
    url = f"/api/orders/{order_id}/profit-allocations"
    items = [
        {"allocation_type": kind, "employee_ids": people, "role": role, "allocation_rate": rate}
        for kind, people, role, rate in [
            ("BUY", [1], "BUYER", "30"), ("SELL", [1], "SALES", "20"),
            ("OPERATION", [2], "SERVICE", "10"), ("COMPANY", [], "OWNER", "40"),
        ]
    ]
    response = seeded_client.put(url, headers=headers, json={"items": items, "amounts_changed": False, "rates_changed": True})
    assert response.status_code == 200, response.text
    view = seeded_client.get(url, headers=headers).json()
    assert view["action_candidates"]["OPERATION"] == [1]
    assert view["form_rows"][2]["employee_ids"] == [2]
    assert {row["allocation_type"]: Decimal(row["effective_rate"]) for row in view["items"]} == {
        "BUY": 30, "SELL": 20, "OPERATION": 10, "COMPANY": 40,
    }
    assert view["remainder_recipient"] == {"allocation_type": "OPERATION", "user_id": 2}
    assert [Decimal(row["allocation_amount"]) for row in view["form_rows"][:3]] == [
        Decimal("262.50"), Decimal("175.00"), Decimal("87.50")]
    replay = seeded_client.put(url, headers=headers, json={
        "items": [{**row, "allocation_amount": row["allocation_amount"] or None} for row in view["form_rows"]],
        "amounts_changed": False, "rates_changed": False, "expected_order_profit": "875.00",
        "expected_revision": view["revision"], "remainder_recipient": view["remainder_recipient"],
    })
    assert replay.status_code == 200, replay.text
    assert replay.json()["revision"] == view["revision"]
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == order.order_no,
                                                    AuditLog.action == "PROFIT_ALLOCATION_SET")).all()
    assert len(logs) == 1
    assert Decimal(logs[0].after_json["profit"]) == Decimal("875.00")
    assert Decimal(logs[0].after_json["company_rate"]) == Decimal("40.00")
    snapshots = logs[0].after_json["allocations"]
    assert [item["resolved_amount"] for item in snapshots] == ["262.50", "175.00", "87.50", "350.00"]
    from app.business.shared.order_detail.view.history import _allocation_text
    assert _allocation_text(snapshots, {1: "甲", 2: "乙"}) == "甲：437.50元、乙：87.50元、公司：350.00元"
    # 原样提交的短路不能忽略主动更换人员。
    changed = [{**row, "allocation_amount": row["allocation_amount"] or None} for row in view["form_rows"]]
    changed[2]["employee_ids"] = [3]
    edited = seeded_client.put(url, headers=headers, json={
        "items": changed, "amounts_changed": False, "expected_revision": view["revision"],
        "remainder_recipient": {"allocation_type": "OPERATION", "user_id": 3},
    })
    assert edited.status_code == 200, edited.text
    assert edited.json()["form_rows"][2]["employee_ids"] == [3]
    edit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_id == order.order_no,
        AuditLog.action == "PROFIT_ALLOCATION_SET").order_by(AuditLog.id.desc()))
    old, new = (next(line for line in side["allocations"] if line["allocation_type"] == "OPERATION")
                for side in (edit.before_json, edit.after_json))
    assert edit.after_json["change_kind"] == "EDIT"
    assert "分润人员" in edit.after_json["cause"]
    assert (old["user_id"], new["user_id"]) == (2, 3)
    assert old["resolved_amount"] == new["resolved_amount"] == "87.50"
    assert old["name"] and new["name"]
    assert seeded_client.put(url, headers=headers, json={
        "items": changed, "amounts_changed": False, "expected_revision": view["revision"],
    }).status_code == 409


def test_allocation_cancel_requires_current_revision_and_preserves_named_details(seeded_client, seeded_db, headers):
    """取消分润按当前版本逐单保存姓名、人员和公司金额，复用同一份明细导出。"""
    from app.domain.users import User
    from app.core.security import CurrentUser
    from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export

    oid = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, oid)
    seeded_db.get(User, 1).display_name = "三三"
    policy_allocations.set_allocations(seeded_db, oid, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}])
    seeded_db.commit()
    url = f"/api/orders/{oid}/profit-allocations"
    revision = seeded_client.get(url, headers=headers).json()["revision"]
    for body in ({"items": []}, {"cancel": True}, {"cancel": True, "expected_revision": "stale"}):
        assert seeded_client.put(url, headers=headers, json=body).status_code in (400, 403, 409, 422)
    payload = {"cancel": True, "expected_revision": revision}
    response = seeded_client.put(url, headers=headers, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["items"] == []
    assert seeded_client.put(url, headers=headers, json=payload).status_code in (400, 403, 409, 422)
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "PROFIT_ALLOCATION_SET",
        AuditLog.entity_id == order.order_no).order_by(AuditLog.id)).all()
    assert len(logs) == 2 and logs[-1].reason == "取消分润"
    assert logs[-1].before_json["allocations"] == logs[0].after_json["allocations"]
    assert logs[-1].after_json["allocations"] == []
    seeded_db.get(User, 1).display_name = "新姓名"
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{oid}/execution-detail", headers=headers).json()["detail_view"]
    note = next(row["note"] for row in detail["execution_rows"] if row["action"] == "取消分润")
    assert "三三" in note and "公司" in note and " → 未分润" in note
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    exported = load_order_execution_details_for_export(seeded_db, [oid], admin)[0]
    assert any(row.note == note for row in exported.detail_view.execution_rows)


def test_profit_change_audit_preserves_distribution_and_rollback(seeded_db, seeded_client, headers):
    """同一事务按单记录利润及人员变化，回滚、净额不变、重读不重复记账。"""
    from app.finance.cashflow.writes.create import create_cashflow
    db = seeded_db
    oid = _order_with_profit(db, buy="9100", sell="9975")
    policy_allocations.set_allocations(db, oid, actor="pytest", items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "30"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "20"},
        {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_rate": "10"},
    ])
    db.commit()

    def expense(value):
        return create_cashflow(db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                               amount=value, actor="seeduser2", order_id=oid)

    def logs():
        return db.scalars(select(AuditLog).where(AuditLog.action == "ORDER_PROFIT_CHANGE").order_by(AuditLog.id)).all()

    count = len(logs())
    first = expense("60")
    nested = db.begin_nested()
    expense("123")
    nested.rollback()
    second = expense("40")
    db.commit()
    assert len(logs()) == count + 1
    entry = logs()[-1]
    assert entry.actor == "seeduser2"
    assert {x["number"] for x in entry.after_json["sources"]} == {first.flow_no, second.flow_no}
    assert (entry.before_json["profit"], entry.after_json["profit"]) == ("875.00", "775.00")
    assert [r["resolved_amount"] for r in entry.before_json["allocations"]] == ["262.50", "175.00", "87.50", "350.00"]
    assert [r["resolved_amount"] for r in entry.after_json["allocations"]] == ["232.50", "155.00", "77.50", "310.00"]
    assert {r["user_id"]: r["delta"] for r in entry.after_json["share_changes"]} == {
        1: "-50.00", 2: "-10.00", None: "-40.00"}
    assert {r["user_id"]: r["amount"] for r in entry.after_json["shares"]} == {1: "387.50", 2: "77.50", None: "310.00"}
    response = seeded_client.get(f"/api/orders/{oid}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    rows = response.json()["detail_view"]["execution_rows"]
    note = next(r["note"] for r in rows if r["action"] == "订单利润变化" and first.flow_no in r["note"])
    for amount in ("437.50", "387.50", "87.50", "77.50", "350.00", "310.00"):
        assert amount in note
    first.amount = Decimal("50")
    second.amount = Decimal("50")
    db.commit()
    expense("123")
    db.rollback()
    db.commit()
    assert len(logs()) == count + 1


def test_profit_change_locked_and_rebate_visibility(seeded_db, seeded_client, monkeypatch):
    """返点变更实时利润，工资锁定金额不动，分润权限和资金账户范围同时生效。"""
    from app.core.security import CurrentUser
    from app.finance.payroll.order_locks import lock_orders
    from app.finance.rebates.rebate_create import create_rebate
    from app.settings.auth.session import get_current_user

    oid = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, oid, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}])
    lock_orders(seeded_db, [oid], month=date(2026, 10, 16), actor="pytest")
    seeded_db.commit()
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=oid, rebate_type="SELL",
                           amount=Decimal("50"), collected_on=D, actor="seeduser1")
    seeded_db.commit()
    grants = {"order.read", "order.allocation.read", "finance.read", "finance.detail.read", "audit.read"}
    for pools, excluded in (({1}, "order.allocation.read"), ({2}, ""), ({1}, "finance.detail.read"), ({1}, "")):
        user = CurrentUser(id=1, username="staff", permissions=frozenset(grants - {excluded}),
                           pool_ids=frozenset(pools), owner_scope="ALL")
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
        result = seeded_client.get("/api/audit-logs", params={"action": "ORDER_PROFIT_CHANGE"})
        assert result.status_code == 200, result.text
        rows = result.json()["items"]
        if excluded or 1 not in pools:
            assert not rows
            continue
        change = next(r for r in rows if rebate.rebate_no in r["reason"])
        assert change["after"]["locked"]
        assert all(line["delta"] == "0.00" for line in change["after"]["share_changes"])
        assert change["before"]["allocations"] == change["after"]["allocations"]
        assert (change["before"]["profit"], change["after"]["profit"]) == ("500.00", "550.00")


@pytest.mark.parametrize("grouped", [True, False])
def test_repeated_allocation_preserves_revision_and_one_audit(seeded_client, seeded_db, headers, grouped):
    """重复提交同一份配置不重建明细、不追加审计，带旧版本的修改仍拒绝。"""
    oid = _order_with_profit(seeded_db)
    url = f"/api/orders/{oid}/profit-allocations"
    body = {"items": [{"user_id": 1, "allocation_rate": "60"}]}
    if grouped:
        body = {"amounts_changed": False, "rates_changed": True, "items": [
            {"allocation_type": kind, "employee_ids": [1], "allocation_rate": "20"}
            for kind in ("BUY", "SELL", "OPERATION")]}
    revision = seeded_client.get(url, headers=headers).json()["revision"]
    first = seeded_client.put(url, headers=headers, json=body)
    assert first.status_code == 200, first.text
    assert seeded_client.put(url, headers=headers, json={**body, "expected_revision": revision}).status_code == 409
    replay = seeded_client.put(url, headers=headers, json=body)
    assert replay.status_code == 200, replay.text
    assert replay.json()["revision"] == first.json()["revision"]
    assert replay.json()["items"] == first.json()["items"]
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == seeded_db.get(Order, oid).order_no,
        AuditLog.action == "PROFIT_ALLOCATION_SET")).all()
    assert len(logs) == 1


def test_new_sale_reconfirmation_after_refund(seeded_db, seeded_client, headers):
    """回库暂停分润，再售后按整单收支核算，同配置首次重新确认留痕一次。"""
    from uuid import uuid4

    oid = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, oid)
    items = [{"user_id": 1, "allocation_rate": "60"}]
    policy_allocations.set_allocations(seeded_db, oid, items=items)
    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == oid, OrderEvent.event_type == "SELL"))
    response = seeded_client.post(f"/api/orders/{oid}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "200", "occurred_on": D.isoformat(), "offset_event_id": sale.id,
        "pool_id": 1, "reason": "退款回库", "finalize_sale_cancel": True,
    })
    assert response.status_code == 201, response.text
    assert not commission_reconciliation(seeded_db, order_id=oid)["order_groups"]
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, oid, items=items)
    post_event(seeded_db, oid, event_type="SELL", amount=Decimal("400"), occurred_on=date(2026, 12, 1),
               actor="pytest", pool_id=1, operator_user_ids=[2])
    for _ in range(2):
        policy_allocations.set_allocations(seeded_db, oid, items=items)
    report = commission_reconciliation(seeded_db, order_id=oid)["order_groups"]
    assert len(report) == 1 and report[0]["profit_base"] == Decimal("700")
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == order.order_no,
        AuditLog.action == "PROFIT_ALLOCATION_SET").order_by(AuditLog.id)).all()
    assert len(logs) == 2 and logs[-1].after_json["profit"] == "700.00"


def test_saved_share_after_operator_edit(seeded_client, seeded_db, headers):
    """操作人修改刷新候选并拒绝旧表单，已确认的分润人员保留到主动调整。"""
    oid = _order_with_profit(seeded_db)
    items = [{"allocation_type": action, "employee_ids": [1], "allocation_rate": "20"}
             for action in ("BUY", "SELL", "OPERATION")]
    policy_allocations.set_allocations(seeded_db, oid, items=items)
    seeded_db.commit()
    url = f"/api/orders/{oid}/profit-allocations"
    old = seeded_client.get(url, headers=headers).json()
    response = seeded_client.patch(f"/api/orders/{oid}/execution-edit", headers=headers, json={
        "events": [], "orders": [{"order_id": oid, "expected": {"form_extra": {"business_responsible_ids": [1], "sell_responsible_ids": [1]}},
        "form_extra": {"business_responsible_ids": [2], "sell_responsible_ids": [3]}}]})
    assert response.status_code == 200, response.text
    view = seeded_client.get(url, headers=headers).json()
    assert view["action_candidates"]["BUY"] == [2] and view["action_candidates"]["SELL"] == [3]
    assert view["items"] == old["items"]
    assert seeded_client.put(url, headers=headers, json={
        "items": items, "amounts_changed": False, "expected_revision": old["revision"]}).status_code == 409


@pytest.mark.parametrize("missing", ["order.read", "order.allocation.read", "order.allocation.manage", "finance.detail.read", None])
def test_allocation_permission_boundaries(seeded_client, seeded_db, monkeypatch, missing):
    """单笔查看、换算、修改、取消分别校验，缺整单分润或财务范围时审计与导出不披露明细。"""
    from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    oid = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, oid, items=[{"user_id": 2, "allocation_rate": "60"}])
    seeded_db.commit()
    grants = {"order.read", "order.allocation.read", "order.allocation.manage", "finance.read",
              "finance.detail.read", "audit.read", "notification.read", "notification.profit"}
    user = CurrentUser(id=1, username="staff", permissions=frozenset(grants - {missing}),
                       pool_ids=frozenset({1}), owner_scope="ALL", legacy_grants=False)
    monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
    read = missing not in {"order.read", "order.allocation.read"}
    edit = read and missing != "order.allocation.manage"
    show_audit = read and missing != "finance.detail.read"
    url = f"/api/orders/{oid}/profit-allocations"
    response = seeded_client.get(url)
    assert response.status_code == (200 if read else 403)
    audit = seeded_client.get("/api/audit-logs", params={"action": "PROFIT_ALLOCATION_SET"})
    assert audit.status_code == 200
    assert audit.json()["total"] == int(show_audit)
    if missing != "order.read":
        detail = seeded_client.get(f"/api/orders/{oid}/execution-detail")
        assert detail.status_code == 200
        assert ("设置分润" in detail.text) == show_audit
        exported, = load_order_execution_details_for_export(seeded_db, [oid], user)
        assert any(row.category == "ALLOCATION" for row in exported.detail_view.execution_rows) == show_audit
    if not read:
        assert seeded_client.get("/api/notifications/pending-order").status_code == 403
    for path in ("commission", "commission/export.csv"):
        assert seeded_client.get(f"/api/reports/{path}").status_code == 403
    converted = seeded_client.post(url + "/convert", json={"direction": "RATE_TO_AMOUNT", "value": "10"})
    assert converted.status_code == (200 if edit else 403)
    changed = seeded_client.put(url, json={"items": [{"user_id": 3, "allocation_rate": "60"}],
                                          "expected_revision": response.json().get("revision", "denied")})
    assert changed.status_code == (200 if edit else 403)
    cancelled = seeded_client.put(url, json={"cancel": True, "expected_revision": changed.json().get("revision", "denied")})
    assert cancelled.status_code == (200 if edit else 403)
    logs = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "PROFIT_ALLOCATION_SET")).all()
    assert len(logs) == (3 if edit else 1)


def test_allocation_studio_isolation(seeded_client, seeded_db, headers):
    """切换工作室后，已有订单号、版本和缓存不能用于读取或修改另一工作室的分润。"""
    from app.core.tokens import build_access_token
    from app.domain.users import User
    from app.settings.auth.session import current_for_account
    from app.shared.team_scope import reset_scope

    oid = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, oid, items=[{"user_id": 1, "allocation_rate": "60"}])
    seeded_db.commit()
    teams = []
    for name in ("分润甲", "分润乙"):
        response = seeded_client.post("/api/teams", headers=headers, json={"name": name})
        assert response.status_code == 201, response.text
        teams.append(response.json()["id"])
        reset_scope(seeded_db)
    seeded_db.expire_all()
    actor = seeded_db.get(User, 1)
    actor.role = "CUSTOM_SUPER_ADMIN"
    actor.team_ids = []
    actor.display_name = "其他工作室姓名"
    seeded_db.commit()
    token = build_access_token(current_for_account(actor, seeded_db), password_hash=actor.password_hash)
    home, other = [{"Authorization": f"Bearer {token}", "X-Team-Id": str(team)} for team in teams]
    url = f"/api/orders/{oid}/profit-allocations"
    original = seeded_client.get(url, headers=home)
    assert original.status_code == 200
    revision = original.json()["revision"]
    assert seeded_client.get(url, headers=other).status_code == 404
    for body in ({"cancel": True}, {"items": [{"user_id": 1, "allocation_rate": "60"}]}):
        assert seeded_client.put(url, headers=other, json={**body, "expected_revision": revision}).status_code == 404
    for h, expected in ((other, 0), (home, 1)):
        audit = seeded_client.get("/api/audit-logs", params={"action": "PROFIT_ALLOCATION_SET"}, headers=h)
        assert audit.status_code == 200 and audit.json()["total"] == expected
        report = seeded_client.get("/api/reports/commission", params={"all_people": True}, headers=h)
        assert report.status_code == 200 and len(report.json()["order_groups"]) == expected
        csv = seeded_client.get("/api/reports/commission/export.csv", params={"all_people": True}, headers=h)
        assert csv.status_code == 200 and "其他工作室姓名" not in csv.text
        assert ("人员不可见" in csv.text) == bool(expected)
        if expected:
            data = report.json()
            assert data["people"] == []
            summary, = data["people_summary"]
            assert summary["user_name"] == "人员不可见" and Decimal(summary["profit_base"]) == Decimal("300")
            assert "其他工作室姓名" not in report.text
    assert seeded_client.get(url, headers=home).json()["revision"] == revision
