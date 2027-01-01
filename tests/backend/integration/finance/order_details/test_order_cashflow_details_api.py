"""IDEMPOTENCY-01 订单资金明细 API 的读取、权限和写入契约。"""

from __future__ import annotations


from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import event, select

from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.domain.foundation import Pool
from app.domain.enums import CashflowSourceType
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.cashflow import Cashflow
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.rebates.rebate_create import create_rebate
from app.business.orders.event_processing.events import post_event
from integration.finance.shared.finance_data import create_active_order, finance_pool

TODAY = date(2026, 10, 4)


def test_order_cashflow_details_requires_supported_scope(seeded_client, seeded_db, headers):
    order_id = create_active_order(seeded_db, TODAY)
    for suffix in ("", "?scope=legacy"):
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details{suffix}", headers=headers)
        assert response.status_code == 422


def test_all_cashflow_details_reads_order_flows_once(seeded_client, seeded_db, headers):
    order_id = create_active_order(seeded_db, TODAY)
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
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all&include_summary=true", headers=headers)
    finally:
        event.remove(seeded_db.bind, "before_cursor_execute", track)
    assert response.status_code == 200, response.text
    assert any(row["flow_no"] == flow.flow_no for row in response.json()["items"])
    assert response.json()["summary"] == {"count_in": 0, "total_in": "0.00", "count_out": 2, "total_out": "525.00"}
    assert len(statements) == 1


def test_order_cashflow_details_show_employee_name_for_legacy_creator(seeded_client, seeded_db, headers):
    from app.domain.users import User

    user = seeded_db.get(User, 1)
    user.display_name = "小轩"
    order_id = create_active_order(seeded_db, TODAY)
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

    order_id = create_active_order(seeded_db, TODAY)
    manual = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                             direction="OUT", category="OTHER", amount="25", note="修图费", actor="pytest", operator_user_ids=[1])
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="50",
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
    assert by_kind["REBATE"]["note"] == ""
    assert by_kind["REBATE"]["rebate_id"] == rebate.id
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.source_id == rebate.rebate_no)) is not None
    rebate.note = "手工返点备注"
    seeded_db.commit()
    refreshed = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json()
    assert next(row for row in refreshed if row["rebate_id"] == rebate.id)["note"] == "手工返点备注"

    manual.entry_source = "ORDER_CASHFLOW"
    unrelated = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                                direction="OUT", category="OTHER", amount="2", note="来源不明", actor="pytest")
    loss = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                           direction="OUT", category="DEPOSIT_LOSS", amount="3", source_type="DEPOSIT",
                           source_id="test-deposit", accounting_attribute="DEPOSIT", actor="pytest")
    seeded_db.commit()
    statements = []
    def track(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement.lower())
    event.listen(seeded_db.bind, "before_cursor_execute", track)
    try:
        manual_response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=manual", headers=headers)
    finally:
        event.remove(seeded_db.bind, "before_cursor_execute", track)
    assert not any("rebate_records" in sql or "order_events" in sql for sql in statements)
    assert not any("audit_logs" in sql and "rebate" in sql for sql in statements)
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

    from integration.shared.historical_reversal import historical_reversal as reverse_cashflow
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
    from app.shared.orders.order_amounts import order_cashflow_profit

    order_id = create_active_order(seeded_db, TODAY)
    if kind == "MANUAL":
        flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                               direction="OUT", category="OTHER", amount="25", note="旧备注", actor="pytest", operator_user_ids=[1])
        rebate = None
    else:
        rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="25",
                               collected_on=TODAY, actor="pytest", operator_user_ids=[1])
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow_id, flow_no = flow.id, flow.flow_no
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    assert row["pool_name"] == seeded_db.get(Pool, row["pool_id"]).name
    expected["pool_id"] = row["pool_id"]
    target = finance_pool(seeded_db, "pool_02")
    changed = {"pool_id": target.id, "amount": "35.50", "created_at": "2026-10-05T12:34:00", "operator_user_ids": [2], "expected": expected}
    if kind == "MANUAL":
        changed["note"] = "新备注"
    else:
        denied = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers,
                                     json={**changed, "note": "试图修改返点类型"})
        assert denied.status_code == 422, denied.text
    response = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json=changed)
    assert response.status_code == 200, response.text
    updated = response.json()
    assert (updated["pool_id"], updated["pool_name"]) == (target.id, target.name)
    assert updated["amount"] == "35.50" and updated["created_at"] == "2026-10-05T12:34:00"
    assert updated["note"] == ("新备注" if kind == "MANUAL" else "")
    listed = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json()
    detail = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers).json()["detail_view"]
    assert next(item["created_at"] for item in listed if item["id"] == flow_id) == changed["created_at"]
    assert next(item["occurred_at"] for item in detail["finance_rows"] if item["flow_no"] == flow_no) == changed["created_at"]
    assert updated["operator_user_ids"] == [2]
    seeded_db.expire_all()
    flow = seeded_db.get(Cashflow, flow_id)
    assert flow.created_at == datetime(2026, 10, 5, 12, 34)
    assert flow.occurred_on == datetime(2026, 10, 5).date()
    if rebate is not None:
        assert flow.note is None
        assert seeded_db.get(OrderEvent, event.id).pool_id is None
        assert seeded_db.get(RebateRecord, rebate.id).amount == Decimal("35.50")
        assert seeded_db.get(OrderEvent, event.id).amount == Decimal("35.50")
        assert seeded_db.get(RebateRecord, rebate.id).collected_on == datetime(2026, 10, 5).date()
        assert seeded_db.get(OrderEvent, event.id).posted_at == datetime(2026, 10, 5, 12, 34)
    stale = seeded_client.patch(f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json=changed)
    assert stale.status_code == 409, stale.text
    before_delete = order_cashflow_profit(seeded_db, order_id)
    expected = {key: updated[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    removed = seeded_client.request("DELETE", f"/api/orders/{order_id}/cashflow-details/{flow_id}", headers=headers, json={"expected": expected})
    assert removed.status_code == 405, removed.text
    seeded_db.expire_all()
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow_no)) is None
    assert order_cashflow_profit(seeded_db, order_id) == before_delete
    assert any(item["id"] == flow_id for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json())
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_id == flow_no, AuditLog.action == "CASHFLOW_UPDATE"))


@pytest.mark.parametrize("mismatch", ["event", "flow", "duplicate"])
def test_inconsistent_rebate_links_visible_but_not_editable(seeded_client, seeded_db, headers, mismatch):
    from app.domain.trade_models.order import OrderEvent

    order_id = create_active_order(seeded_db, TODAY)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    flow_id = flow.id
    # 先提交有效业务，再用数据库写入模拟旧库异常，不经 ORM 利润审计制造错误账目。
    seeded_db.commit()
    if mismatch == "duplicate":
        other_order_id = create_active_order(seeded_db, TODAY)
        seeded_db.execute(Cashflow.__table__.insert().values(
            flow_no="SR-OTHER-REBATE", pool_id=flow.pool_id, occurred_on=TODAY, order_id=other_order_id,
            direction="IN", category="REBATE", amount=Decimal("25"), source_type="ORDER_EVENT",
            source_id=action.event_no, created_by="pytest", updated_by="pytest",
        ))
    else:
        target = action if mismatch == "event" else flow
        table = target.__table__
        seeded_db.execute(table.update().where(table.c.id == target.id).values(amount=Decimal("30")))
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

    order_id = create_active_order(seeded_db, TODAY)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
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
        assert response.status_code == 405, response.text
        assert not locks
    finally:
        event.remove(seeded_db.bind, "before_cursor_execute", track)


def test_order_cashflow_details_repair_legacy_rebate_links_from_audit(seeded_client, seeded_db, headers):
    from datetime import datetime
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.order import OrderEvent

    order_id = create_active_order(seeded_db, TODAY)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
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
    # seeded_client 复用测试会话，显式提交触发利润审计的 before_commit。
    seeded_db.commit()
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).source_id == rebate.rebate_no
    assert seeded_db.get(Cashflow, flow.id).source_id == event.event_no
    change = seeded_db.scalar(select(AuditLog).where(
        AuditLog.action == "ORDER_PROFIT_CHANGE", AuditLog.reason.contains(rebate.rebate_no),
    ).order_by(AuditLog.id.desc()))
    assert change is not None
    assert Decimal(change.after_json["profit"]) - Decimal(change.before_json["profit"]) == Decimal("5")


@pytest.mark.parametrize("scope", ["all", "manual"])
def test_order_cashflow_details_requires_finance_permission(seeded_client, seeded_db, headers, scope):
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    order_id = create_active_order(seeded_db, TODAY)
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

    order_id = create_active_order(seeded_db, TODAY)
    seeded_db.get(Order, order_id).form_extra = {**(seeded_db.get(Order, order_id).form_extra or {}), "business_responsible_ids": [3]}
    visible = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                              direction="IN", category="OTHER", amount="5", actor="pytest")
    hidden = create_cashflow(seeded_db, pool_id=2, order_id=order_id, occurred_on=TODAY,
                             direction="OUT", category="OTHER", amount="7", actor="pytest")
    visible.entry_source = hidden.entry_source = "ORDER_CASHFLOW"
    other_order_id = create_active_order(seeded_db, TODAY)
    seeded_db.get(Order, other_order_id).form_extra = {**(seeded_db.get(Order, other_order_id).form_extra or {}), "business_responsible_ids": [4]}
    seeded_db.commit()
    user = CurrentUser.build(id=3, username="scoped-finance", roles=["FINANCE"], pool_ids=frozenset({1}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    try:
        response = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope={scope}")
        assert response.status_code == 200, response.text
        numbers = {row["flow_no"] for row in response.json()}
        assert visible.flow_no in numbers
        assert hidden.flow_no not in numbers
        result = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope={scope}&include_summary=true").json()
        assert result["items"] == response.json()
        assert result["summary"]["count_in"] == 1 and result["summary"]["total_in"] == "5.00"
        assert result["summary"]["total_out"] == ("500.00" if scope == "all" else "0.00")
        assert seeded_client.get(f"/api/orders/{other_order_id}/cashflow-details?scope={scope}").status_code == 404
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("kind", ["MANUAL", "REBATE"])
def test_order_cashflow_details_preserve_unchanged_inactive_operator(seeded_client, seeded_db, headers, kind):
    from app.domain.users import User
    from app.domain.trade_models.order import OrderEvent

    order_id = create_active_order(seeded_db, TODAY)
    if kind == "MANUAL":
        flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY, direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest", operator_user_ids=[2])
    else:
        rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest", operator_user_ids=[2])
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
    order_id = create_active_order(seeded_db, TODAY)
    flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                           direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest")
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note", "pool_id", "direction")}
    flow.pool_id = finance_pool(seeded_db, "pool_02").id
    seeded_db.commit()
    url = f"/api/orders/{order_id}/cashflow-details/{flow.id}"
    updated = seeded_client.patch(url, headers=headers, json={"amount": "30", "created_at": row["created_at"], "operator_user_ids": [], "note": "备注", "expected": expected})
    removed = seeded_client.request("DELETE", url, headers=headers, json={"expected": expected})
    assert updated.status_code == 409 and removed.status_code == 405


def test_order_cashflow_details_cannot_change_another_orders_record(seeded_client, seeded_db, headers):
    own_id = create_active_order(seeded_db, TODAY)
    other_id = create_active_order(seeded_db, TODAY)
    flow = create_cashflow(seeded_db, pool_id=1, order_id=own_id, occurred_on=TODAY,
                           direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest")
    seeded_db.commit()
    row = next(item for item in seeded_client.get(f"/api/orders/{own_id}/cashflow-details?scope=all", headers=headers).json() if item["id"] == flow.id)
    expected = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note", "pool_id", "direction")}
    url = f"/api/orders/{other_id}/cashflow-details/{flow.id}"
    assert seeded_client.patch(url, headers=headers, json={"amount": "30", "created_at": row["created_at"], "operator_user_ids": [], "note": "备注", "expected": expected}).status_code == 404
    assert seeded_client.request("DELETE", url, headers=headers, json={"expected": expected}).status_code == 405
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("25")


@pytest.mark.parametrize("kind", ["MANUAL", "REBATE"])
def test_order_cashflow_details_amount_edit_preserves_unchanged_business_time(seeded_client, seeded_db, headers, kind):
    from datetime import datetime
    from app.domain.trade_models.order import OrderEvent

    order_id = create_active_order(seeded_db, TODAY)
    if kind == "MANUAL":
        flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                               direction="OUT", category="OTHER", amount="25", note="备注", actor="pytest")
        event = None
    else:
        rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="BUY", amount="25", collected_on=TODAY, actor="pytest")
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


class TestOrderCashflowApi:
    def test_order_cashflow_endpoint_links_income_without_creating_event(
        self, seeded_client, seeded_db, headers
    ):
        order_id = create_active_order(seeded_db, TODAY)
        created = seeded_client.post(
            f"/api/orders/{order_id}/cashflows",
            json={
                "pool_id": 1,
                "occurred_on": TODAY.isoformat(),
                "direction": "IN",
                "accounting_attribute": "OTHER_INCOME",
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
        assert flow["accounting_attribute"] == "OTHER_INCOME"
        assert seeded_db.scalar(
            select(Cashflow).where(Cashflow.id == flow["id"])
        ).source_type == CashflowSourceType.MANUAL.value

    def test_order_cashflow_uses_order_cashflow_field_rules(self, seeded_client, seeded_db, headers):
        order_id = create_active_order(seeded_db, TODAY)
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
            "pool_id": finance_pool(seeded_db, "pool_01").id,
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
                    **payload, **order_link, "direction": direction, "amount": "26.00" if order_link else "25.00",
                    "form_extra": {"receipt": "凭据1"},
                })
                assert created.status_code == 201, created.text
                assert created.json()["form_extra"] == {"receipt": "凭据1"}
                assert "extra_values" not in created.json()
                assert created.json()["accounting_attribute"] == attribute

        listing = seeded_client.get("/api/cashflows", headers=headers)
        assert listing.status_code == 200, listing.text
        rows = [row for row in listing.json()["items"] if row["order_id"] == order_id]
        assert rows and all("extra_values" not in row for row in rows)


def test_order_cashflow_pool_edit_requires_snapshot_and_active_target(seeded_client, seeded_db, headers):
    order_id = create_active_order(seeded_db, TODAY)
    flow = create_cashflow(seeded_db, pool_id=1, order_id=order_id, occurred_on=TODAY,
                           direction="OUT", category="OTHER", amount="25", note="测试账户", actor="pytest")
    target = finance_pool(seeded_db, "pool_02")
    target.status = "DISABLED"
    seeded_db.commit()
    url = f"/api/orders/{order_id}/cashflow-details"
    row = next(item for item in seeded_client.get(url + "?scope=all", headers=headers).json() if item["id"] == flow.id)
    values = {key: row[key] for key in ("amount", "created_at", "operator_user_ids", "note")}
    for snapshot in [values, {**values, "pool_id": 1}]:
        response = seeded_client.patch(f"{url}/{flow.id}", headers=headers,
                                       json={**values, "pool_id": target.id, "expected": snapshot})
        assert response.status_code == 422, response.text
        assert ("刷新" if snapshot is values else "停用") in response.json()["message"]
    seeded_db.refresh(flow)
    assert flow.pool_id == 1


@pytest.mark.parametrize("endpoint", ["order", "finance"])
def test_manual_order_cashflow_requires_business_source(seeded_client, seeded_db, headers, endpoint):
    """订单和资金入口均拒绝无凭证的交易、返点、押金和划转，保留普通收支与真实退款。"""
    order_id = create_active_order(seeded_db, TODAY)
    post_event(seeded_db, order_id, pool_id=1, event_type="SELL", amount="650", occurred_on=TODAY, actor="pytest")
    seeded_db.commit()
    url = f"/api/orders/{order_id}/cashflows" if endpoint == "order" else "/api/cashflows"

    def post(category, direction, attribute, amount="650"):
        return seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_id": order_id, "pool_id": 1, "amount": amount, "occurred_on": TODAY.isoformat(),
            "category": category, "direction": direction, "accounting_attribute": attribute,
        })

    for category, direction, attribute in [
        ("sell", "IN", "SELF_REVENUE"), (" BUY ", "OUT", None), ("REBATE", "IN", "OTHER_INCOME"),
        ("DEPOSIT_HOLD", "OUT", "DEPOSIT"), ("TRANSFER", "OUT", "INTERNAL_TRANSFER"),
        ("DEPOSIT_CANCEL", "IN", None),
        ("OTHER", "IN", "REBATE_INCOME"), ("OTHER", "OUT", "OTHER_INCOME"), ("OTHER", "IN", "SELF_REVENUE"),
    ]:
        result = post(category, direction, attribute)
        assert result.status_code == 422, result.text
    assert list(seeded_db.scalars(select(Cashflow.amount).where(
        Cashflow.order_id == order_id).order_by(Cashflow.id))) == [Decimal("500"), Decimal("650")]
    for direction, attribute, amount in [("IN", "OTHER_INCOME", "11"), ("OUT", "OTHER_EXPENSE", "12"),
                                         ("OUT", "REFUND", "13")]:
        result = post("OTHER", direction, attribute, amount)
        assert result.status_code == 201, result.text
        seeded_db.commit()


@pytest.mark.parametrize("with_order", [False, True])
def test_manual_cashflow_rejects_special_business_sources(seeded_client, seeded_db, headers, with_order):
    """普通入口不得生成无配对划转、无来源押金、返点或历史冲销。"""
    path = f"/api/orders/{create_active_order(seeded_db, TODAY)}/cashflows" if with_order else "/api/cashflows"
    base = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "OUT", "category": "OTHER", "amount": "50"}
    special = [{"category": value} for value in (
        "TRANSFER", "DEPOSIT_HOLD", "DEPOSIT_LOSS", "DEPOSIT_RELEASE", "DEPOSIT_CANCEL", "REBATE", "REVERSAL",
    )]
    special.extend({"accounting_attribute": value} for value in ("INTERNAL_TRANSFER", "DEPOSIT", "REBATE_INCOME"))
    special.append({"category": " rebate ", "direction": "IN", "accounting_attribute": "OTHER_INCOME"})
    for fields in special:
        result = seeded_client.post(path, headers={**headers, "Idempotency-Key": uuid4().hex}, json={**base, **fields})
        assert result.status_code == 422, (fields, result.text)
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "MANUAL")) is None
    saved = seeded_client.post(path, headers={**headers, "Idempotency-Key": uuid4().hex}, json=base)
    assert saved.status_code == 201, saved.text
