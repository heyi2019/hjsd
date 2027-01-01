"""API-01 订单详情编辑接口的账号、事件与资金契约。"""


from datetime import date
from decimal import Decimal
import pytest
from integration.shared.execution_snapshot import event_original

from sqlalchemy import event as sqlalchemy_event, select

from app.business.inventory.account_create import create_account
from app.domain.foundation import AuditLog
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.domain.trade_models.order import OrderEvent
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.core.database import get_db


@pytest.mark.parametrize("source,expected_type,expected_direction", [
    ("BUY", "退款收入", "收入"),
    ("SELL", "退款支出", "支出"),
])
def test_order_detail_shows_cancellation_refund_by_actual_direction(seeded_client, seeded_db, headers, source, expected_type, expected_direction):
    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"refund-display-{source}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=day, actor="pytest")
    original = buy
    if source == "SELL":
        original, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=day, actor="pytest")
    _, refund = post_event(seeded_db, order.id, event_type="CANCEL", amount=Decimal("50"), occurred_on=day, actor="pytest", offset_event_id=original.id, pool_id=original.pool_id, reason="退款")
    manual = Cashflow(flow_no=f"MANUAL-REFUND-{source}", pool_id=original.pool_id, order_id=order.id,
                      occurred_on=day, category="REFUND", accounting_attribute="REFUND",
                      direction="IN" if source == "BUY" else "OUT", amount=Decimal("10"),
                      source_type="MANUAL", created_by="pytest", updated_by="pytest")
    seeded_db.add(manual)
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    assert "order_notes" not in response.json()["detail_view"]
    rows = response.json()["detail_view"]["finance_rows"]
    for flow_no in (refund.flow_no, manual.flow_no):
        row = next(row for row in rows if row["flow_no"] == flow_no)
        assert (row["type"], row["direction"]) == (expected_type, expected_direction)


def _cashflow_original(flow, *fields):
    from datetime import datetime
    values = {
        "amount": str(flow.amount),
        "pool_id": flow.pool_id,
        "note": flow.note or "",
        "operator_user_ids": flow.operator_user_ids or [],
        "occurred_at": datetime.combine(flow.occurred_on, flow.created_at.time()).isoformat(),
    }
    return {field: values[field] for field in fields}


def test_edit_event_operator_updates_linked_cashflow_operators(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="sale-operator-flow-sync", business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    flow = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
    ))
    assert flow is not None

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [{"id": event.id, "expected_amount": "200.00", "amount": "200.00", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == [1, 2]
    assert seeded_db.get(Cashflow, flow.id).operator_user_ids == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["detail_view"]["finance_rows"]
    assert any(row["operator_user_ids"] == [1, 2] for row in shown)


def test_cashflow_edit_rejects_legacy_operator_and_preserves_creator(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="legacy-flow-operator", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    _event, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "operator": "另一个人", "expected": _cashflow_original(flow, "note")}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).created_by == "pytest"


def test_cashflow_edit_requires_original_values(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-requires-original", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    _event, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "note": "新备注"}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).note is None


def test_order_detail_edit_updates_cashflow_and_operators(seeded_client, seeded_db, headers):
    from app.domain.users import User
    from app.core.security import CurrentUser
    from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export

    seeded_db.get(User, 1).display_name = "三三"
    seeded_db.get(User, 2).display_name = "小轩"
    account = create_account(seeded_db, game_account="cashflow-amount-pool-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    target_pool = seeded_db.scalar(select(Pool).where(Pool.id != flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    assert flow is not None and target_pool is not None

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "88.50", "pool_id": target_pool.id, "expected": _cashflow_original(flow, "amount", "pool_id")}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    edited = seeded_db.get(Cashflow, flow.id)
    assert edited.amount == Decimal("88.50")
    assert edited.pool_id == target_pool.id
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.event_no == edited.source_id))
    assert action.amount == Decimal("88.50")
    assert action.pool_id == target_pool.id
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("88.50")
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["detail_view"]["finance_rows"][0]
    edits = [row for row in detail.json()["detail_view"]["execution_rows"] if row["action"] == "修改收支"]
    assert len(edits) == 1 and "100.00 → 88.50" in edits[0]["note"]
    assert shown["amount"] == "88.50"
    assert shown["pool_id"] == target_pool.id

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "operator_user_ids": [1, 2], "expected": _cashflow_original(flow, "operator_user_ids")}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).operator_user_ids == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["detail_view"]["finance_rows"][0]
    assert shown["operator_user_ids"] == [1, 2]
    edits = [row["note"] for row in detail.json()["detail_view"]["execution_rows"] if row["action"] == "修改收支"]
    note = next(text for text in edits if "操作人：" in text)
    assert " → 三三、小轩" in note
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    exported = load_order_execution_details_for_export(seeded_db, [order.id], admin)[0]
    assert any(row.note == note for row in exported.detail_view.execution_rows)


@pytest.mark.parametrize("zero_refund_first", [False, True])
def test_consignment_sale_pool_edit_is_used_by_later_refund(seeded_client, seeded_db, headers, zero_refund_first):
    from uuid import uuid4
    from app.operations.reports.profit import order_profit_detail

    day = date(2026, 10, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": "consignment-sale-pool-edit"})
    sale, flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1000", occurred_on=day, actor="pytest")
    target = seeded_db.scalar(select(Pool).where(Pool.id != flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    seeded_db.commit()
    if zero_refund_first:
        refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "CANCEL", "amount": "0", "occurred_on": "2026-10-02", "offset_event_id": sale.id,
                  "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
        assert refund.status_code == 201, refund.text
    changed = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "pool_id": target.id,
                                     "expected": _cashflow_original(flow, "pool_id")}],
    })
    assert changed.status_code == 200, changed.text
    seeded_db.refresh(sale)
    seeded_db.refresh(flow)
    assert sale.pool_id == flow.pool_id == target.id
    if not zero_refund_first:
        refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "CANCEL", "amount": "200", "occurred_on": "2026-10-02", "offset_event_id": sale.id,
                  "pool_id": target.id, "reason": "取消售出", "finalize_sale_cancel": True})
        assert refund.status_code == 201, refund.text
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    actions = [row["action"] for row in detail.json()["detail_view"]["execution_rows"]]
    assert actions.count("取消售出回库" if zero_refund_first else "退款回库") == 1
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-10-03", "unlisted_at": "2026-10-03T12:00"})
    assert offsale.status_code == 200, offsale.text
    rows = order_profit_detail(seeded_db, from_date=date(2026, 10, 3), to_date=date(2026, 10, 3))["items"]
    expected = Decimal("1000") if zero_refund_first else Decimal("800")
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, expected)]


@pytest.mark.parametrize("case", ["split", "wrong_category"])
def test_consignment_sale_pool_edit_rejects_ambiguous_cashflow_links(seeded_client, seeded_db, headers, case):
    from app.finance.cashflow.writes.create import create_cashflow

    day = date(2026, 10, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": f"consignment-pool-{case}"})
    sale, flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1000", occurred_on=day, actor="pytest")
    target = seeded_db.scalar(select(Pool).where(Pool.id != flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    if case == "split":
        flow.amount = Decimal("600")
        create_cashflow(seeded_db, order_id=order.id, pool_id=target.id, occurred_on=day, actor="pytest",
                        direction="IN", category="SELL", accounting_attribute="DG_REVENUE", amount="400",
                        source_type="ORDER_EVENT", source_id=sale.event_no)
    else:
        flow.category = "OTHER"
    seeded_db.commit()
    old_pool = flow.pool_id
    changed = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "pool_id": target.id,
                                     "expected": _cashflow_original(flow, "pool_id")}],
    })
    assert changed.status_code == 422, changed.text
    seeded_db.refresh(sale)
    seeded_db.refresh(flow)
    assert sale.pool_id == flow.pool_id == old_pool


@pytest.mark.parametrize("kind", ["sale", "refund"])
def test_consignment_offsale_rejects_moving_only_one_refunded_transaction_pool(seeded_client, seeded_db, headers, kind):
    from uuid import uuid4
    from app.operations.reports.profit import order_profit_detail

    day = date(2026, 10, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": f"consignment-refund-pool-{kind}"})
    sale, sale_flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1000", occurred_on=day, actor="pytest")
    target = seeded_db.scalar(select(Pool).where(Pool.id != sale_flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    seeded_db.commit()
    refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "amount": "200", "occurred_on": "2026-10-02", "offset_event_id": sale.id,
              "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
    assert refund.status_code == 201, refund.text
    refund_event = seeded_db.get(OrderEvent, refund.json()["event"]["id"])
    refund_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == refund_event.event_no))
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-10-03", "unlisted_at": "2026-10-03T12:00"})
    assert offsale.status_code == 200, offsale.text
    edited_flow = sale_flow if kind == "sale" else refund_flow
    original_pool = sale.pool_id
    changed = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": edited_flow.flow_no, "pool_id": target.id,
                                     "expected": _cashflow_original(edited_flow, "pool_id")}],
    })
    assert changed.status_code == 422, changed.text
    for item in (sale, sale_flow, refund_event, refund_flow):
        seeded_db.refresh(item)
        assert item.pool_id == original_pool
    rows = order_profit_detail(seeded_db, from_date=date(2026, 10, 3), to_date=date(2026, 10, 3))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, Decimal("800"))]


def test_consignment_refund_cashflow_can_be_corrected_back_to_original_pool(seeded_client, seeded_db, headers):
    from uuid import uuid4
    from app.operations.reports.profit import order_profit_detail

    day = date(2026, 10, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": "consignment-refund-pool-repair"})
    sale, sale_flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1000", occurred_on=day, actor="pytest")
    other = seeded_db.scalar(select(Pool).where(Pool.id != sale_flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    seeded_db.commit()
    refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"event_type": "CANCEL", "amount": "200", "occurred_on": "2026-10-02", "offset_event_id": sale.id,
              "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
    assert refund.status_code == 201, refund.text
    refund_event = seeded_db.get(OrderEvent, refund.json()["event"]["id"])
    refund_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == refund_event.event_no))
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2026-10-03", "unlisted_at": "2026-10-03T12:00"})
    assert offsale.status_code == 200, offsale.text
    refund_flow.pool_id = other.id  # 模拟历史上只修改了退款流水账户。
    seeded_db.commit()
    corrected = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": refund_flow.flow_no, "pool_id": sale.pool_id,
                                     "expected": _cashflow_original(refund_flow, "pool_id")}],
    })
    assert corrected.status_code == 200, corrected.text
    for item in (sale, sale_flow, refund_event, refund_flow):
        seeded_db.refresh(item)
        assert item.pool_id == sale.pool_id
    rows = order_profit_detail(seeded_db, from_date=date(2026, 10, 3), to_date=date(2026, 10, 3))["items"]
    assert [(row["order_id"], row["net_profit"]) for row in rows] == [(order.id, Decimal("800"))]


@pytest.mark.parametrize("action", ["register", "correct", "register_zero"])
def test_consignment_refund_rejects_inconsistent_original_account(seeded_client, seeded_db, headers, action):
    from uuid import uuid4

    day = date(2026, 10, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": f"consignment-inconsistent-{action}"})
    sale, sale_flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1000", occurred_on=day, actor="pytest")
    other = seeded_db.scalar(select(Pool).where(Pool.id != sale.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    seeded_db.commit()
    refund_flow = None
    if action == "correct":
        refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "CANCEL", "amount": "200", "occurred_on": "2026-10-02", "offset_event_id": sale.id,
                  "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
        assert refund.status_code == 201, refund.text
        refund_event = seeded_db.get(OrderEvent, refund.json()["event"]["id"])
        refund_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == refund_event.event_no))
        refund_flow.pool_id = other.id
    sale_flow.pool_id = other.id  # 模拟旧版本只修改了售出流水账户。
    seeded_db.commit()
    if action in {"register", "register_zero"}:
        result = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "CANCEL", "amount": "0" if action == "register_zero" else "200",
                  "occurred_on": "2026-10-02", "offset_event_id": sale.id,
                  "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
    else:
        result = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": refund_flow.flow_no, "pool_id": sale.pool_id,
                                         "expected": _cashflow_original(refund_flow, "pool_id")}],
        })
    assert result.status_code == (201 if action == "register_zero" else 422), result.text
    seeded_db.refresh(sale_flow)
    assert sale_flow.pool_id == other.id
    if refund_flow is None:
        recorded = seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.offset_event_id == sale.id))
        assert (recorded is not None) == (action == "register_zero")
        if action == "register_zero":
            assert result.json()["cashflow_no"] is None
    else:
        seeded_db.refresh(refund_flow)
        assert refund_flow.pool_id == other.id


@pytest.mark.parametrize("target", ["original", "reversal"])
def test_order_detail_rejects_editing_protected_rebate_amount(seeded_client, seeded_db, headers, target):
    from app.finance.rebates.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-reversed-rebate", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    reversal = None
    if target != "rebate":
        # 历史库可能已有旧版产生的返点冲销；新版禁止新建，仍须保护这些凭证。
        reversal = Cashflow(flow_no=f"LEGACY-{target}", pool_id=flow.pool_id, order_id=order.id,
                            occurred_on=day, ledger_type=flow.ledger_type, accounting_attribute="REVERSAL",
                            category="REVERSAL", direction="OUT", amount=flow.amount, source_type="REVERSAL",
                            source_id=flow.flow_no, created_by="pytest", updated_by="pytest")
        seeded_db.add(reversal)
        seeded_db.flush()
    flow_id = flow.id
    reversal_id = reversal.id if reversal is not None else None
    flow_no = reversal.flow_no if target == "reversal" else flow.flow_no
    seeded_db.commit()

    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "amount": "200", "expected": _cashflow_original(reversal if target == "reversal" else flow, "amount")}]})
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow_id).amount == Decimal("100")
    if reversal_id is not None:
        assert seeded_db.get(Cashflow, reversal_id).amount == Decimal("100")


@pytest.mark.parametrize("entry", ["event", "cashflow", "both"])
def test_order_detail_rebate_amount_edit_synchronizes_all_records(seeded_client, seeded_db, headers, entry):
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.finance.rebates.rebate_create import create_rebate
    from app.shared.orders.order_amounts import order_cashflow_profit

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-amount-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    rebate_id, event_id, flow_id, flow_no, note = rebate.id, event.id, flow.id, flow.flow_no, flow.note
    seeded_db.commit()
    payload = {"events": [], "cashflows": []}
    if entry in {"event", "both"}:
        payload["events"].append({"id": event_id, "expected_amount": "100", "amount": "125.50", "note": None,
                                  "occurred_at": "2026-10-02T12:34:00", "operator_user_ids": [1], "expected": event_original(seeded_db, event_id, 'note', 'occurred_at', 'operator_user_ids')})
    if entry in {"cashflow", "both"}:
        payload["cashflows"].append({"flow_no": flow_no, "amount": "125.50", "note": note, "expected": _cashflow_original(flow, "amount", "note", "occurred_at", "operator_user_ids"),
                                     "occurred_at": "2026-10-02T12:34:00", "operator_user_ids": [1]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert [seeded_db.get(model, identifier).amount for model, identifier in ((RebateRecord, rebate_id), (OrderEvent, event_id), (Cashflow, flow_id))] == [Decimal("125.50")] * 3
    assert [seeded_db.get(model, identifier).operator_user_ids for model, identifier in ((RebateRecord, rebate_id), (OrderEvent, event_id), (Cashflow, flow_id))] == [[1]] * 3
    assert seeded_db.get(RebateRecord, rebate_id).collected_on == date(2026, 10, 2)
    assert seeded_db.get(OrderEvent, event_id).posted_at.isoformat() == "2026-10-02T12:34:00"
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("125.50")
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REBATE_UPDATE", AuditLog.entity_id == rebate.rebate_no))
    assert audit is not None and audit.before_json["amount"] == "100.00" and audit.after_json["amount"] == "125.50"


@pytest.mark.parametrize("scenario", ["zero", "conflicting", "stale"])
def test_order_detail_rebate_amount_edit_rejects_invalid_or_conflicting_changes(seeded_client, seeded_db, headers, scenario):
    from app.finance.rebates.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-guard-{scenario}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    payload = {"events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "0" if scenario == "zero" else "125", "expected": _cashflow_original(flow, "amount")}]}
    if scenario == "conflicting":
        payload["events"].append({"id": event.id, "expected_amount": "100", "amount": "150"})
    if scenario == "stale":
        payload["cashflows"][0]["expected"] = {"amount": "90"}
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == (409 if scenario == "stale" else 422), response.text
    seeded_db.expire_all()
    assert [rebate.amount, event.amount, flow.amount] == [Decimal("100.00")] * 3


def test_order_detail_cashflow_amount_can_change_without_rewriting_reconciliation(seeded_client, seeded_db, headers):
    from app.finance.reconciliation.create import create_reconciliation

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-reconciled-flow", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    action, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    recon = create_reconciliation(seeded_db, pool_id=flow.pool_id, reconciled_on=day,
                                  statement_balance="0", reason="核对", actor="admin")
    action_id, flow_id, flow_no, recon_id = action.id, flow.id, flow.flow_no, recon.id
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "amount": "200", "expected": _cashflow_original(flow, "amount")}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, action_id).amount == Decimal("200")
    assert seeded_db.get(Cashflow, flow_id).amount == Decimal("200")
    snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon_id))
    assert seeded_db.get(Reconciliation, recon_id).system_balance == snapshot.balance == Decimal("-100")


@pytest.mark.parametrize("reconciled", [False, True])
def test_order_detail_manual_cashflow_edit_keeps_reconciliation_snapshot(seeded_client, seeded_db, headers, reconciled):
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.reconciliation.create import create_reconciliation

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-manual-flow-{reconciled}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    flow = create_cashflow(seeded_db, pool_id=pool.id, occurred_on=day, direction="IN", category="OTHER", amount="100", order_id=order.id, actor="pytest")
    recon = None
    if reconciled:
        recon = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=day,
                                      statement_balance="0", reason="核对", actor="admin")
    recon_id = recon.id if recon is not None else None
    flow_id, flow_no = flow.id, flow.flow_no
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "amount": "200", "expected": _cashflow_original(flow, "amount")}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow_id).amount == Decimal("200")
    if recon_id is not None:
        snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon_id))
        assert seeded_db.get(Reconciliation, recon_id).system_balance == snapshot.balance == Decimal("100")


@pytest.mark.parametrize("entry", ["event", "cashflow"])
def test_order_detail_rebate_date_edit_syncs_all_records(seeded_client, seeded_db, headers, entry):
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.finance.rebates.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-date-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    rebate_id, event_id, flow_id = rebate.id, action.id, flow.id
    seeded_db.commit()
    when = "2026-10-02T12:00:00"
    payload = ({"events": [{"id": event_id, "expected_amount": "100", "amount": "100", "occurred_at": when, "expected": event_original(seeded_db, event_id, 'occurred_at')}]}
               if entry == "event" else {"events": [], "cashflows": [{"flow_no": flow.flow_no, "occurred_at": when, "expected": _cashflow_original(flow, "occurred_at")}]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(RebateRecord, rebate_id).collected_on == date(2026, 10, 2)
    assert seeded_db.get(OrderEvent, event_id).occurred_on == date(2026, 10, 2)
    assert seeded_db.get(Cashflow, flow_id).occurred_on == date(2026, 10, 2)


@pytest.mark.parametrize("entry", ["event", "cashflow"])
def test_order_detail_rebate_note_and_operators_sync_all_records(seeded_client, seeded_db, headers, entry):
    from app.finance.rebates.rebate_create import create_rebate
    from app.domain.trade_models.deposit_rebate import RebateRecord
    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-operator-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    rebate_id, event_id, flow_id, flow_no = rebate.id, event.id, flow.id, flow.flow_no
    seeded_db.commit()
    payload = ({"events": [{"id": event_id, "expected_amount": "100", "amount": "100", "note": "修正说明", "operator_user_ids": [1], "expected": event_original(seeded_db, event_id, 'note', 'operator_user_ids')}]}
               if entry == "event" else {"events": [], "cashflows": [{"flow_no": flow_no, "note": "修正说明", "operator_user_ids": [1], "expected": {"note": flow.note or "", "operator_user_ids": flow.operator_user_ids or []}}]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    for model, identifier in ((RebateRecord, rebate_id), (OrderEvent, event_id), (Cashflow, flow_id)):
        row = seeded_db.get(model, identifier)
        assert row.note == "修正说明" and row.operator_user_ids == [1]
    if entry == "cashflow":
        stale = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flow_no, "note": "过期修改", "expected": {"note": "旧备注"}}],
        })
        assert stale.status_code == 409, stale.text
        seeded_db.expire_all()
        assert seeded_db.get(RebateRecord, rebate_id).note == "修正说明"


def test_order_detail_rebate_cashflow_with_missing_link_cannot_be_edited(seeded_client, seeded_db, headers):
    from app.finance.rebates.rebate_create import create_rebate
    account = create_account(seeded_db, game_account="rebate-broken-flow-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=date(2026, 10, 1), actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no, OrderEvent.source_type == "REBATE"))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no, Cashflow.source_type == "ORDER_EVENT"))
    flow.source_id = None
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "note": "不应保存", "expected": _cashflow_original(flow, "note")}]})
    assert response.status_code == 422, response.text


def test_batch_cashflow_edits_reuse_locked_order(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-batch-query", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    flows = [seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no, Cashflow.source_type == "ORDER_EVENT")) for event in (buy, sell)]
    assert all(flow is not None for flow in flows)
    seeded_db.commit()
    order_queries = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and "from orders" in sql and "and orders.account_id =" in sql:
            order_queries.append(sql)

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flows[0].flow_no, "note": "甲", "expected": _cashflow_original(flows[0], "note")}, {"flow_no": flows[1].flow_no, "note": "乙", "expected": _cashflow_original(flows[1], "note")}],
        })
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    assert len(order_queries) == 0
    seeded_db.expire_all()
    assert [seeded_db.get(Cashflow, flow.id).note for flow in flows] == ["甲", "乙"]


def test_cashflow_edit_rejects_missing_order_link(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-missing-order", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow.order_id = None
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "note": "不应保存", "expected": _cashflow_original(flow, "note")}],
    })
    assert response.status_code == 404, response.text


def test_event_cashflow_order_link_migration_backfills_and_rejects_orphans(seeded_db):
    from importlib.util import module_from_spec, spec_from_file_location
    from _repo import REPO_ROOT

    path = REPO_ROOT / "backend/scripts/maintenance/backfill_event_cashflow_order_id.py"
    spec = spec_from_file_location("event_cashflow_migration", path)
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    account = create_account(seeded_db, game_account="cashflow-migration", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow.order_id = None
    seeded_db.flush()
    migration.backfill_event_cashflow_order_id(seeded_db.connection())
    seeded_db.refresh(flow)
    assert flow.order_id == order.id
    other_account = create_account(seeded_db, game_account="cashflow-migration-orphan", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    other_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
    other_event, _ = post_event(seeded_db, other_order.id, pool_id=1, event_type="BUY", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    orphan = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == other_event.event_no))
    flow.order_id = None
    orphan.order_id = None
    orphan.source_id = "missing-event"
    seeded_db.flush()
    with pytest.raises(RuntimeError, match="无法关联订单"):
        with seeded_db.begin_nested():
            migration.backfill_event_cashflow_order_id(seeded_db.connection())
    seeded_db.refresh(flow)
    assert flow.order_id is None


def test_cashflow_batch_cross_order_rejects_and_rolls_back_prior_edit(seeded_client, seeded_db, headers):
    first = create_account(seeded_db, game_account="cashflow-batch-first", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    other = create_account(seeded_db, game_account="cashflow-batch-other", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=first.id)
    other_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    post_event(seeded_db, other_order.id, pool_id=1, event_type="BUY", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    flows = [seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == item.id)) for item in (order, other_order)]
    assert all(flow is not None for flow in flows)
    ids = [flow.id for flow in flows]
    flow_nos = [flow.flow_no for flow in flows]
    seeded_db.commit()

    def transactional_db():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise

    seeded_client.app.dependency_overrides[get_db] = transactional_db
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flow_nos[0], "amount": "120", "expected": _cashflow_original(flows[0], "amount")}, {"flow_no": flow_nos[1], "amount": "220", "expected": _cashflow_original(flows[1], "amount")}],
        })
    finally:
        seeded_client.app.dependency_overrides.pop(get_db, None)
    assert response.status_code == 404, response.text
    seeded_db.expire_all()
    assert [seeded_db.get(Cashflow, flow_id).amount for flow_id in ids] == [Decimal("100"), Decimal("200")]
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_type == "inventory_cashflow_edit", AuditLog.entity_id == flow_nos[0])) is None


def test_cashflow_edit_rejects_invisible_pool(seeded_client, seeded_db):
    from app.business.orders.routers.order_execution_router import edit_order_detail
    from app.core.security import CurrentUser, PERM_ORDER_UPDATE

    account = create_account(seeded_db, game_account="cashflow-hidden-pool", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, form_extra={"business_responsible_ids": [1]})
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    seeded_db.commit()
    user = CurrentUser(id=1, username="restricted", permissions=frozenset({PERM_ORDER_UPDATE}), owner_scope="SELF", pool_ids=frozenset())
    seeded_client.app.dependency_overrides[edit_order_detail.dependency] = lambda: user
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "120", "expected": _cashflow_original(flow, "amount")}]})
    finally:
        seeded_client.app.dependency_overrides.pop(edit_order_detail.dependency, None)
    assert response.status_code == 404, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("100")


def test_zero_amount_execution_can_change_operators_without_cashflow(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="zero-event", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event = OrderEvent(order_id=order.id, event_no="ZERO-OP-001", event_type="DELIVER", amount=Decimal("0"), portion="GROSS", occurred_on=date(2026, 10, 1), is_posted=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(event)
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "0", "amount": "0", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == [1, 2]


def test_operator_edit_does_not_change_existing_cashflow_amount(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="operator-flow", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    flow = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
    ))
    flow.amount = Decimal("90")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("90")


def test_reversed_rebate_event_rejects_note_edit(seeded_client, seeded_db, headers):
    from app.finance.rebates.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="reversed-rebate-note", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    seeded_db.add(Cashflow(flow_no="LEGACY-NOTE-REVERSAL", pool_id=flow.pool_id, order_id=order.id,
                           occurred_on=day, ledger_type=flow.ledger_type, accounting_attribute="REVERSAL",
                           category="REVERSAL", direction="OUT", amount=flow.amount, source_type="REVERSAL",
                           source_id=flow.flow_no, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
        json={"events": [{"id": action.id, "expected_amount": "100", "amount": "100", "note": "修改备注", "expected": event_original(seeded_db, action.id, "note")}]})
    assert response.status_code == 422, response.text
    assert "已冲销的返点不能编辑" in response.text


def test_rebate_event_validation_checks_reversal_once(seeded_db):
    from app.business.orders.editing.events import validate_event_edits
    from app.business.orders.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser
    from app.finance.rebates.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="rebate-reversal-query", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    payload = ExecutionEditRequest(events=[{"id": action.id, "expected_amount": "100", "amount": "125"}])
    queries = []
    def capture(_conn, _cursor, statement, params, _context, _many):
        if isinstance(params, dict) and "REVERSAL" in params.values() and "cashflow.source_id" in statement:
            queries.append(statement)
    connection = seeded_db.connection()
    sqlalchemy_event.listen(connection, "before_cursor_execute", capture)
    try:
        validate_event_edits(seeded_db, account, order.id, payload, CurrentUser.build(id=1, username="admin", roles=["ADMIN"]))
    finally:
        sqlalchemy_event.remove(connection, "before_cursor_execute", capture)
    assert len(queries) == 1


def test_edit_buy_and_initial_cost_recalculates_balance_and_profit(seeded_client, seeded_db, headers, monkeypatch):
    from app.finance.overview.balances import pool_balance
    from app.shared.orders.order_amounts import order_cashflow_profit

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-initial-fee", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    buy, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("360"), occurred_on=day, actor="pytest")
    fee = Cashflow(flow_no="ZC00428", pool_id=flow.pool_id, order_id=order.id, occurred_on=day, category="OTHER",
                   accounting_attribute="SELF_DIRECT_COST", direction="OUT", amount=Decimal("15"),
                   source_type="ORDER", source_id=order.order_no, created_by="pytest", updated_by="pytest")
    seeded_db.add(fee)
    account.cost_amount += fee.amount
    seeded_db.commit()
    before = pool_balance(seeded_db, flow.pool_id)["available"]
    url = f"/api/orders/{order.id}"
    rows = seeded_client.get(url + "/cashflow-details?scope=all&include_summary=true", headers=headers).json()["items"]
    assert [r["flow_no"] for r in rows if r["amount_only"]] == [fee.flow_no]
    # 使用正式请求事务边界，复核任意一行原值过期时整单回滚。
    monkeypatch.setattr("app.core.database.get_session_factory", lambda: lambda: seeded_db)
    monkeypatch.setattr(seeded_db, "close", lambda: None)
    seeded_client.app.dependency_overrides.pop(get_db)
    changes = {"events": [{"id": buy.id, "expected_amount": "360", "amount": "350"}],
               "cashflows": [{"flow_no": fee.flow_no, "expected": _cashflow_original(fee, "amount"), "amount": "18.50"}]}
    response = seeded_client.patch(url + "/execution-edit", headers=headers, json=changes)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert buy.amount == flow.amount == Decimal("350")
    assert fee.amount == Decimal("18.50")
    assert account.cost_amount == Decimal("368.50")
    assert pool_balance(seeded_db, flow.pool_id)["available"] == before + Decimal("6.50")
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("-368.50")
    changes["events"] = [{"id": buy.id, "expected_amount": "350", "amount": "340"}]
    assert seeded_client.patch(url + "/execution-edit", headers=headers, json=changes).status_code == 409
    seeded_db.expire_all()
    assert buy.amount == flow.amount == Decimal("350")


@pytest.fixture
def linked_order(seeded_client, seeded_db, monkeypatch):
    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="linked-correction", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=day, actor="pytest")
    monkeypatch.setattr("app.core.database.get_session_factory", lambda: lambda: seeded_db)
    monkeypatch.setattr(seeded_db, "close", lambda: None)
    seeded_client.app.dependency_overrides.pop(get_db)
    return order, account, buy


def _correct_amounts(client, headers, order, changes, error=None):
    url = f"/api/orders/{order.id}"
    rows = client.get(url + "/cashflow-details?scope=all&include_summary=true", headers=headers).json()["items"]
    editable = {r["flow_no"] for r in rows if r["amount_only"]}
    assert all(f.flow_no in editable for f, _ in changes)
    items = [{"flow_no": f.flow_no, "amount": amount, "expected": _cashflow_original(
        f, "amount", "pool_id", "occurred_at", "note", "operator_user_ids")} for f, amount in changes]
    response = client.patch(url + "/execution-edit", headers=headers, json={"events": [], "cashflows": items})
    if error:
        assert response.status_code == 422 and error in response.text, response.text
    else:
        assert response.status_code == 200, response.text


@pytest.mark.parametrize("source", ["BUY", "SELL"])
def test_correct_refund_syncs_inventory_profit_and_balance(linked_order, seeded_db, seeded_client, headers, source):
    from app.finance.overview.balances import pool_balance
    from app.shared.orders.order_amounts import order_cashflow_profit

    order, account, original = linked_order
    if source == "SELL":
        original, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=order.trade_date, actor="pytest")
    event, refund = post_event(seeded_db, order.id, event_type="CANCEL", amount=Decimal("20"), occurred_on=order.trade_date,
                               offset_event_id=original.id, pool_id=original.pool_id, actor="pytest", reason="退款")
    seeded_db.commit()
    before = pool_balance(seeded_db, refund.pool_id)["available"]
    from datetime import timedelta
    from uuid import uuid4
    invalid_day = original.occurred_on - timedelta(days=1)
    rejected = seeded_client.post(f"/api/orders/{order.id}/events",
        headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "event_type": "CANCEL", "amount": "1", "offset_event_id": original.id, "reason": "退款早于原交易",
            "pool_id": original.pool_id, "occurred_on": invalid_day.isoformat()})
    assert rejected.status_code == 422 and "早于" in rejected.text, rejected.text
    rejected = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": refund.flow_no, "occurred_at": f"{invalid_day}T12:00:00",
                                        "expected": _cashflow_original(refund, "occurred_at")}]})
    assert rejected.status_code == 422 and "早于" in rejected.text, rejected.text
    seeded_db.expire_all()
    assert event.occurred_on == refund.occurred_on == original.occurred_on
    _correct_amounts(seeded_client, headers, order, [(refund, str(original.amount))])
    seeded_db.expire_all()
    assert event.amount == refund.amount == original.amount
    assert account.inventory_status == ("IN_STOCK" if source == "SELL" else "OUT_OF_STOCK")
    assert order.status == ("ACTIVE" if source == "SELL" else "CANCELLED")
    _correct_amounts(seeded_client, headers, order, [(refund, "30")])
    seeded_db.expire_all()
    assert event.amount == refund.amount == Decimal("30")
    assert account.cost_amount == (100 if source == "SELL" else 70)
    assert order.status == ("COMPLETED" if source == "SELL" else "ACTIVE")
    assert account.inventory_status == ("OUT_OF_STOCK" if source == "SELL" else "IN_STOCK")
    assert pool_balance(seeded_db, refund.pool_id)["available"] == before + (-10 if source == "SELL" else 10)
    assert order_cashflow_profit(seeded_db, order.id) == (70 if source == "SELL" else -70)
    _correct_amounts(seeded_client, headers, order, [(refund, "201")], "累计退款")
    seeded_db.expire_all()
    assert refund.amount == event.amount == 30


@pytest.mark.parametrize("amount", ["100", "75"])
def test_explicit_inventory_cancellation_survives_refund_correction(linked_order, seeded_client, seeded_db, headers, amount):
    from uuid import uuid4

    order, account, buy = linked_order
    seeded_db.commit()
    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "取消入库", "occurred_on": "2026-10-02", "unlisted_at": "2026-10-02T12:00",
              "amount": amount, "pool_id": buy.pool_id, "offset_event_id": buy.id})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert order.form_extra["platform_unlisted_at"].startswith("2026-10-02")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.category == "CANCEL"))
    for corrected in ("30", "100", "60"):
        _correct_amounts(seeded_client, headers, order, [(flow, corrected)])
        seeded_db.expire_all()
        assert (order.status, account.status, account.inventory_status) == ("CANCELLED", "VOID", "OUT_OF_STOCK")
        assert flow.amount == Decimal(corrected)


def test_correct_deposit_hold_and_release_with_loss(linked_order, seeded_db, seeded_client, headers):
    from integration.shared.deposit_test_data import deposit_counterparty
    from app.finance.deposits.lifecycle import return_deposit, lose_deposit
    from app.finance.deposits.writes import create_deposit
    from app.finance.overview.balances import pool_balance
    from app.shared.orders.order_amounts import order_cashflow_profit

    order, _, buy = linked_order
    deposit = create_deposit(seeded_db, pool_id=buy.pool_id, amount="100", paid_on=order.trade_date, actor="pytest",
                             source_order_id=order.id, counterparty_id=deposit_counterparty(seeded_db))
    return_deposit(seeded_db, deposit.id, amount="80", released_on=order.trade_date, actor="pytest")
    lose_deposit(seeded_db, deposit.id, amount="10", lost_on=order.trade_date, category="OTHER", reason="损失", actor="pytest")
    seeded_db.commit()
    hold, release = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id,
        Cashflow.category.in_(("DEPOSIT_HOLD", "DEPOSIT_RELEASE"))).order_by(Cashflow.id)).all()
    before = pool_balance(seeded_db, buy.pool_id)["available"]
    _correct_amounts(seeded_client, headers, order, [(hold, "60"), (release, "50")])
    seeded_db.expire_all()
    assert (deposit.paid_amount, deposit.returned_amount, deposit.lost_amount, deposit.status) == (60, 50, 10, "LOST")
    assert pool_balance(seeded_db, buy.pool_id)["available"] == before + 10
    assert order_cashflow_profit(seeded_db, order.id) == -110
    _correct_amounts(seeded_client, headers, order, [(hold, "50"), (release, "41")], "已退与已损失")
    seeded_db.expire_all()
    assert (hold.amount, release.amount) == (60, 50)
    _correct_amounts(seeded_client, headers, order, [(hold, "70")])
    seeded_db.expire_all()
    assert deposit.status == "PARTIALLY_LOST"


def test_correct_installment_payment_period_settlement_and_refund(linked_order, seeded_db, seeded_client, headers):
    from app.business.installments.creation.create import create_installment
    from app.business.installments.repayments.pay import pay
    from app.business.installments.dispositions.cancel import cancel_installment
    from app.finance.overview.balances import pool_balance
    from app.shared.orders.installment_amounts import remaining_receivable
    from app.shared.orders.order_amounts import order_cashflow_profit

    order, account, buy = linked_order
    contract = create_installment(seeded_db, order_id=order.id, contract_type="STOCK_SALE", principal="200", periods=2,
                                  per_period="100", first_due_on=date(2099, 1, 1), actor="pytest")
    def receive(period, amount):
        return pay(seeded_db, contract.id, period_no=period, amount=amount, paid_on=order.trade_date,
                   pool_id=buy.pool_id, actor="pytest", validate_form_fields=False)[1]
    first = receive(1, "100")
    second = receive(2, "20")
    receive(2, "30")
    seeded_db.commit()
    payments = seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == contract.inst_no,
        Cashflow.category == "INSTALLMENT_PAYMENT").order_by(Cashflow.id)).all()
    before = pool_balance(seeded_db, buy.pool_id)["available"]
    flow = payments[1]
    edited_day = date(2026, 10, 2)
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "70", "operator_user_ids": [1],
            "note": "更正回款", "occurred_at": f"{edited_day}T12:34:00",
            "expected": _cashflow_original(flow, "amount", "pool_id", "occurred_at", "note", "operator_user_ids")}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert second.received_on == edited_day
    actions = seeded_client.get("/api/installments", headers=headers).json()["items"][0]["operation_operators"]
    action = next(op for op in actions if op["flow_no"] == flow.flow_no)
    assert action["operator_user_ids"] == [1] and action["note"] == "更正回款"
    assert action["occurred_at"].startswith(f"{edited_day}T12:34") and Decimal(action["amount"]) == 70
    seeded_db.expire_all()
    assert (contract.paid_amount, contract.status, second.received_amount, second.status) == (200, "SETTLED", 100, "PAID")
    assert first.received_amount == 100
    assert pool_balance(seeded_db, buy.pool_id)["available"] == before + 50
    assert order_cashflow_profit(seeded_db, order.id) == 100
    _correct_amounts(seeded_client, headers, order, [(payments[1], "71")], "本期可收")
    _correct_amounts(seeded_client, headers, order, [(payments[1], "40")])
    seeded_db.expire_all()
    assert (contract.paid_amount, contract.status, second.received_amount, second.status) == (170, "ACTIVE", 70, "PARTIAL")
    assert remaining_receivable(contract) == 30
    cancel_installment(seeded_db, contract.id, cancelled_on=max(order.trade_date, edited_day), actor="pytest", reason="取消",
                       refund_amount=Decimal("100"), refund_pool_id=buy.pool_id)
    seeded_db.commit()
    refund = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == contract.inst_no, Cashflow.category == "REFUND"))
    _correct_amounts(seeded_client, headers, order, [(refund, "171")], "退款金额不能超过")
    _correct_amounts(seeded_client, headers, order, [(refund, "150")])
    seeded_db.expire_all()
    assert contract.status == "CANCELLED" and account.inventory_status == "IN_STOCK"
    assert order_cashflow_profit(seeded_db, order.id) == -80
    assert pool_balance(seeded_db, buy.pool_id)["available"] == before - 130


def test_refund_corrections_check_combined_amount_and_preserve_finalized_return(linked_order, seeded_db, seeded_client, headers):
    order, account, _ = linked_order
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=order.trade_date, actor="pytest")
    def refund(amount):
        return post_event(seeded_db, order.id, event_type="CANCEL", amount=Decimal(amount), occurred_on=order.trade_date,
                          actor="pytest", offset_event_id=sale.id, pool_id=sale.pool_id, reason="分次退回")
    _, one = refund("80")
    last, two = refund("120")
    last.form_extra = {"sale_cancel_finalized": True}
    seeded_db.commit()
    _correct_amounts(seeded_client, headers, order, [(one, "90"), (two, "111")], "累计退款")
    _correct_amounts(seeded_client, headers, order, [(one, "90"), (two, "60")])
    seeded_db.expire_all()
    assert (one.amount, two.amount, last.amount) == (90, 60, 60)
    assert (order.status, account.inventory_status) == ("ACTIVE", "IN_STOCK")


def test_installment_correction_without_receipt_link_rolls_back(linked_order, seeded_db, seeded_client, headers):
    from app.business.installments.creation.create import create_installment
    from app.business.installments.repayments.pay import pay
    from app.domain.foundation import BusinessOperationOperator

    order, _, buy = linked_order
    contract = create_installment(seeded_db, order_id=order.id, contract_type="STOCK_SALE", principal="100", periods=1,
                                  per_period="100", first_due_on=order.trade_date, actor="pytest")
    _, period = pay(seeded_db, contract.id, period_no=1, amount="50", paid_on=order.trade_date, pool_id=buy.pool_id,
                    actor="pytest", validate_form_fields=False)
    seeded_db.flush()
    receipt = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == contract.inst_no))
    operation = seeded_db.scalar(select(BusinessOperationOperator).where(
        BusinessOperationOperator.operation_key == f"PAY:1:{receipt.flow_no}"))
    operation.operation_key = "PAY:1"
    seeded_db.commit()
    actions = seeded_client.get("/api/installments", headers=headers).json()["items"][0]["operation_operators"]
    historical = [op for op in actions if op["flow_no"] == receipt.flow_no]
    assert len(historical) == 1 and historical[0]["historical_action"] and historical[0]["period_no"] is None
    _correct_amounts(seeded_client, headers, order, [(receipt, "60")], "无法唯一定位")
    seeded_db.expire_all()
    assert contract.paid_amount == period.received_amount == receipt.amount == 50


def test_consignment_income_edit_preserves_sale_amount(seeded_db, seeded_client, headers):
    day = date(2026, 10, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": "dg-independent-income"})
    sale, flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1000", occurred_on=day, actor="pytest")
    flow.amount = Decimal("100")
    seeded_db.commit()
    _correct_amounts(seeded_client, headers, order, [(flow, "120")])
    seeded_db.expire_all()
    assert flow.amount == 120 and sale.amount == 1000


def test_refund_time_and_original_amount_change_together(linked_order, seeded_db, seeded_client, headers):
    order, account, buy = linked_order
    event, refund = post_event(seeded_db, order.id, event_type="CANCEL", amount=Decimal("20"),
                               occurred_on=order.trade_date, offset_event_id=buy.id, pool_id=buy.pool_id,
                               actor="pytest", reason="退款")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [{"id": buy.id, "expected_amount": "100", "amount": "110"}],
        "cashflows": [{"flow_no": refund.flow_no, "amount": "30",
                       "occurred_at": f"{order.trade_date}T18:15:00",
                       "expected": _cashflow_original(refund, "amount", "occurred_at")}],
    })
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert event.amount == refund.amount == 30
    assert event.posted_at == refund.created_at
    assert account.cost_amount == 80
