"""REVERSAL-01 冲销流水与订单日期变更的财务一致性。

口径锚点：资金走向只有收入/支出两个大类；冲销流水必须 direction/nature 自洽，
否则余额按方向变了、资金账户收支卡片与资金日报发生额列按 (direction)
取数却都不体现，账对不上。平移成交日期时，凡按各自日期归期的子类型
（事件/流水/分期坏账/已入账返点/账号买号日）必须一起平移，否则跨期撕裂。

验证范围：
- #1 冲销 SELL 生成 OUT（方向反转自洽）；
  冲销 BUY 仍是 IN。
- #6 成交日期平移同步 InstallmentDisposition.occurred_on（坏账归期）。
- #7 成交日期平移同步RebateRecord.collected_on（返点归期）。
- #18 平移同步 Account.buy_date（仅本单有已过账 BUY 事件时）。
- 平移触及已对账期间时保留原始对账快照。
"""
from __future__ import annotations

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date, datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
from integration.shared.execution_snapshot import event_original
from sqlalchemy import select

from app.core.money import to_money
from app.domain.enums import (
    Direction,
    InstallmentContractType,
    InstallmentDispositionAction,
    InstallmentStatus,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow
from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord
from app.domain.trade_models.installment import Installment, InstallmentDisposition
from app.domain.trade_models.order import Order, OrderEvent
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.orders.editing.mutations import update_order
from app.operations.reports.monthly_pnl import monthly_pnl_report
from app.business.inventory.account_create import create_account
from app.finance.deposits.lifecycle import lose_deposit, return_deposit
from app.finance.deposits.writes import create_deposit
from app.finance.reconciliation.create import create_reconciliation
from app.finance.rebates.rebate_create import create_rebate

D1 = date(2026, 9, 10)
D2 = date(2026, 10, 10)


def _recovery_order(seeded_db, *, trade_date: date = D1) -> tuple[Order, Account]:
    account = create_account(
        seeded_db,
        game_account=f"shift-{uuid4().hex[:8]}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=trade_date,
        actor="pytest", account_id=account.id,
    )
    return order, account


def _posted_flow(seeded_db, *, occurred_on, direction, pool_id=1, order_id=None,
                 accounting_attribute=None) -> Cashflow:
    flow = Cashflow(
        flow_no=f"CF-{uuid4().hex[:10]}",
        pool_id=pool_id,
        occurred_on=occurred_on,
        accounting_attribute=accounting_attribute,
        category="OTHER",
        direction=direction,
        amount=to_money("100"),
        order_id=order_id,
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(flow)
    seeded_db.flush()
    return flow


# --------------------------------------------------------------- #1 CANCEL 方向自洽
@pytest.mark.parametrize(
    ("source", "direction", "income", "expense"),
    [("BUY", Direction.IN.value, 100, 100), ("SELL", Direction.OUT.value, 200, 300)],
)
def test_full_refund_reverses_direction_and_updates_pool_totals(seeded_db, source, direction, income, expense):
    from app.finance.overview.balances import pool_balances

    before = pool_balances(seeded_db, [1])[1]
    order, _account = _recovery_order(seeded_db)
    original, _ = post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=D1, actor="pytest", pool_id=1,
    )
    if source == "SELL":
        original, _ = post_event(
            seeded_db, order.id, event_type="SELL", amount=Decimal("200"),
            occurred_on=D1, actor="pytest", pool_id=1,
        )
    _, refund = post_event(
        seeded_db, order.id, event_type="CANCEL", amount=original.amount,
        occurred_on=D1, actor="pytest", pool_id=1,
        offset_event_id=original.id, reason="全额退款",
    )
    assert refund.direction == direction
    after = pool_balances(seeded_db, [1])[1]
    assert after["income"] - before["income"] == income
    assert after["expense"] - before["expense"] == expense


# --------------------------------------------------------------- #6/#7/#18 平移归期同源
def test_shifted_sale_date_rematches_profit_rule(seeded_db):
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D1, actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=D1, actor="pytest")
    from app.business.profit_allocation.view import get_allocations_view
    assert get_allocations_view(seeded_db, order.id)["profit_rule"] == "profit_allocation_rule_01"
    update_order(seeded_db, order.id, actor="pytest", trade_date=D2)
    assert get_allocations_view(seeded_db, order.id)["profit_rule"] == "profit_allocation_rule_02"


def test_editing_sale_date_rematches_profit_rule(seeded_client, seeded_db, headers):
    old_day, new_day = date(2026, 9, 30), date(2026, 10, 1)
    order, _account = _recovery_order(seeded_db, trade_date=old_day)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=old_day, actor="pytest")
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=old_day, actor="pytest")
    assert seeded_client.get(f"/api/orders/{order.id}", headers=headers).json()["profit_rule"] == "profit_allocation_rule_01"
    edited = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": sale.id, "expected_amount": "160", "amount": "160", "occurred_at": f"{new_day.isoformat()}T12:00:00",
     "expected": event_original(seeded_db, sale.id, 'occurred_at')}]})
    assert edited.status_code == 200, edited.text
    detail = seeded_client.get(f"/api/orders/{order.id}", headers=headers).json()
    assert detail["trade_date"] == old_day.isoformat()
    assert detail["profit_rule"] == "profit_allocation_rule_02"
    assert seeded_db.get(OrderEvent, sale.id).occurred_on == new_day


def test_shift_moves_bad_debt_rebate_and_buy_date(seeded_db):
    """改成交日期：事件/流水/坏账处置/已入账返点/账号买号日同步平移。"""
    order, account = _recovery_order(seeded_db, trade_date=D1)
    buy_event, _ = post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("1000"),
        occurred_on=D1, actor="pytest", pool_id=1,
    )
    post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("1200"), occurred_on=D1, actor="pytest", pool_id=1)
    buy_event.posted_at = datetime.combine(D1, datetime.min.time()).replace(hour=16, minute=31)
    account.inventory_entry_at = buy_event.posted_at
    assert account.buy_date == D1

    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL",
                  amount=to_money("200"), collected_on=D1, actor="pytest")
    # 分期坏账：回收处置日 = D1
    inst = Installment(
        inst_no=f"INST-{uuid4().hex[:10]}", order_id=order.id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal=to_money("1000"), down_payment=to_money("0"), service_fee=to_money("0"),
        periods=1, per_period_service_fee=to_money("0"), per_period=to_money("1000"),
        paid_amount=to_money("0"), waived_amount=to_money("0"), bad_debt_amount=to_money("300"),
        first_due_on=D1, status=InstallmentStatus.DEFAULTED.value,
        created_by="pytest", updated_by="pytest",
    )
    seeded_db.add(inst)
    seeded_db.flush()
    seeded_db.add(InstallmentDisposition(
        installment_id=inst.id, account_id=account.id,
        action=InstallmentDispositionAction.RECOVER.value, occurred_on=D1,
        note="pytest 坏账", created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()

    # 改成交日期 +30 天
    update_order(seeded_db, order.id, actor="pytest", trade_date=D2)
    seeded_db.expire_all()

    assert seeded_db.get(OrderEvent, buy_event.id).occurred_on == D2
    assert seeded_db.get(Account, account.id).inventory_entry_at == datetime(2026, 10, 10, 16, 31)
    assert seeded_db.get(Account, account.id).buy_date == D2
    rebate = seeded_db.scalar(select(RebateRecord).where(RebateRecord.source_order_id == order.id))
    assert rebate.collected_on == D2
    disp = seeded_db.scalar(
        select(InstallmentDisposition).where(InstallmentDisposition.installment_id == inst.id)
    )
    assert disp.occurred_on == D2

    # 违约未结案时暂不核算；结案后按平移后的售出日期归月，坏账不重复计入支出。
    assert not any(r["month"] == "2026-10" for r in monthly_pnl_report(seeded_db)["items"])
    seeded_db.get(Installment, inst.id).status = InstallmentStatus.CLOSED.value
    seeded_db.flush()
    oct_item = next(r for r in monthly_pnl_report(seeded_db)["items"] if r["month"] == "2026-10")
    assert oct_item["rebate_income"] == Decimal("200.00")
    assert oct_item["cost"] == Decimal("1000.00")


def test_shift_crosses_reconciled_period_without_rewriting_snapshot(seeded_db):
    """允许平移已对账期间的流水，保留创建时的对账与首次快照。"""
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("100"),
        occurred_on=D1, actor="pytest", pool_id=1,
    )
    mid = date(2026, 10, 1)
    recon = create_reconciliation(seeded_db, pool_id=1, reconciled_on=mid,
                                  statement_balance="0",
                                  reason="核对", actor="pytest")
    snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon.id))
    assert snapshot.balance == recon.system_balance == Decimal("-100.00")

    update_order(seeded_db, order.id, actor="pytest", trade_date=D2)
    assert recon.system_balance == snapshot.balance == Decimal("-100.00")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    assert flow.occurred_on == D2


def test_backdated_buy_sets_entry_day_and_restricted_order_date_changes_are_blocked(seeded_db, seeded_client):
    from app.core.errors import PermissionDenied
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token

    order, account = _recovery_order(seeded_db, trade_date=D2)
    event, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D1, actor="pytest")
    seeded_db.commit()
    assert account.buy_date == account.inventory_entry_at.date() == D1
    scoped = CurrentUser.build(id=1, username="restricted", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset({2}))
    headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
    with pytest.raises(PermissionDenied):
        update_order(seeded_db, order.id, actor=scoped.username, trade_date=D1, user=scoped)
    seeded_db.rollback()
    url = f"/api/orders/{order.id}"
    view = seeded_client.get(url + "/execution-detail", headers=headers)
    assert view.status_code == 200, view.text
    row = view.json()["orders"][0]
    assert not row["can_shift_dates"] and not row["events"][0]["can_edit_funding"]
    result = seeded_client.patch(url + "/execution-edit", headers=headers, json={
        "events": [], "orders": [{"order_id": order.id, "occurred_at": "2026-10-12T12:30:00",
                                  "expected": {"occurred_at": row["occurred_at"]}}],
    })
    assert result.status_code == 403, result.text
    seeded_db.expire_all()
    assert order.trade_date == D2 and flow.occurred_on == event.occurred_on == account.buy_date == D1


def test_shift_updates_linked_deposit_dates_and_each_cashflow(seeded_db):
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="100", paid_on=D1,
                             expected_release_on=D1 + timedelta(days=40),
                             source_order_id=order.id, actor="pytest")
    return_deposit(seeded_db, deposit.id, amount="20", released_on=D1 + timedelta(days=2), actor="pytest")
    lose_deposit(seeded_db, deposit.id, amount="30", lost_on=D1 + timedelta(days=3),
                 category="OTHER", reason="损失", actor="pytest")
    unaffected = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="50", paid_on=D1, actor="pytest")

    update_order(seeded_db, order.id, actor="pytest", trade_date=D2)

    assert deposit.paid_on == D2
    assert deposit.expected_release_on == D2 + timedelta(days=40)
    assert deposit.released_on == D2 + timedelta(days=2)
    assert deposit.lost_on == D2 + timedelta(days=3)
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(deposit.id))).all()
    assert {flow.occurred_on for flow in flows} == {D2, D2 + timedelta(days=2), D2 + timedelta(days=3)}
    assert seeded_db.get(Deposit, unaffected.id).paid_on == D1
    from app.shared.operation_operators import list_operation_operators
    actions = list_operation_operators(seeded_db, entity_type="deposit", entity_id=deposit.id)
    assert {op.operation_key: op.occurred_at.date() for op in actions} == {
        "CREATE": D2, "RELEASE": deposit.released_on, "LOSS": deposit.lost_on,
    }


@pytest.mark.parametrize("override_event", [False, True])
def test_execution_detail_order_date_edit_shifts_related_financial_dates(seeded_client, seeded_db, headers, override_event):
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    event, _ = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D1,
                          actor="pytest", pool_id=1)
    rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="BUY", amount="10",
                           collected_on=D1 + timedelta(days=1), actor="pytest")
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount="30", paid_on=D1 + timedelta(days=2),
                             expected_release_on=D1 + timedelta(days=12), source_order_id=order.id,
                             actor="pytest")
    order_id, event_id, rebate_id, deposit_id = order.id, event.id, rebate.id, deposit.id
    seeded_db.commit()

    events = [{"id": event_id, "expected_amount": "100", "amount": "100", "occurred_at": "2026-10-15T12:00:00", "expected": event_original(seeded_db, event_id, 'occurred_at')}] if override_event else []
    order_view = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers).json()["orders"][0]
    response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={
        "events": events, "orders": [{"order_id": order_id, "occurred_at": "2026-10-10T12:30:00", "expected": {"occurred_at": order_view["occurred_at"]}}],
    })
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Order, order_id).trade_date == D2
    expected_event_date = D2 + timedelta(days=5) if override_event else D2
    assert seeded_db.get(OrderEvent, event_id).occurred_on == expected_event_date
    assert seeded_db.get(RebateRecord, rebate_id).collected_on == D2 + timedelta(days=1)
    assert seeded_db.get(Deposit, deposit_id).paid_on == D2 + timedelta(days=2)
    assert seeded_db.get(Deposit, deposit_id).expected_release_on == D2 + timedelta(days=12)
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order_id)).all()
    assert {flow.occurred_on for flow in flows} == {expected_event_date, D2 + timedelta(days=1), D2 + timedelta(days=2)}
    detail_response = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers)
    assert detail_response.status_code == 200, detail_response.text
    detail = detail_response.json()
    detail_order = next(item for item in detail["orders"] if item["order_id"] == order_id)
    assert detail_order["occurred_at"].startswith(D2.isoformat())
    event_view = next(item for item in detail_order["events"] if item["id"] == event_id)
    assert event_view["occurred_at"].startswith(expected_event_date.isoformat())
    listed = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
    assert listed["inventory_entry_at"] == event_view["occurred_at"]
    assert _account.buy_date == expected_event_date
    date_by_flow = {flow.flow_no: flow.occurred_on.isoformat() for flow in flows}
    for row in detail["detail_view"]["finance_rows"]:
        if row["flow_no"] in date_by_flow:
            assert row["occurred_at"].startswith(date_by_flow[row["flow_no"]])


def test_consignment_entry_time_edit_updates_inventory(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account=f"dg-entry-{uuid4().hex[:8]}",
                             business_mode="DISTRIBUTION", inventory_type="CONSIGNMENT", actor="pytest")
    order = create_order(seeded_db, order_type="DG", form_extra={"business_responsible_ids": [1]}, trade_date=D1,
                         actor="pytest", account_id=account.id)
    account_id, order_id = account.id, order.id
    seeded_db.commit()
    order_view = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers).json()["orders"][0]
    response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={
        "events": [], "orders": [{"order_id": order_id, "occurred_at": "2026-10-10T12:30:00",
                                   "expected": {"occurred_at": order_view["occurred_at"]}}],
    })
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account_id).inventory_entry_at == datetime(2026, 10, 10, 12, 30)
    assert seeded_db.get(Order, order_id).trade_date == D2


def test_order_date_shift_checks_event_snapshot_before_shifting(seeded_client, seeded_db, headers):
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    event, flow = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D1,
                          actor="pytest", pool_id=1)
    order_id, event_id = order.id, event.id
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers).json()
    order_view = next(item for item in detail["orders"] if item["order_id"] == order_id)
    response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={
        "orders": [{"order_id": order_id, "occurred_at": "2026-10-10T12:30:00",
                    "expected": {"occurred_at": order_view["occurred_at"]}}],
        "events": [{"id": event_id, "expected_amount": "100", "amount": "100",
                    "occurred_at": "2026-10-15T12:00:00",
                    "expected": {"occurred_at": "2020-01-01T00:00:00"}}],
    })
    assert response.status_code == 409, response.text
    # 测试客户端复用会话；生产 get_db 在请求异常时回滚事务。
    seeded_db.rollback()
    seeded_db.expire_all()
    assert seeded_db.get(Order, order_id).trade_date == D1
    assert seeded_db.get(OrderEvent, event_id).occurred_on == flow.occurred_on == D1


def test_order_date_shift_updates_consignment_time_visible_in_detail(seeded_client, seeded_db, headers):
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    event, _ = post_event(
        seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT", amount=0,
        occurred_on=D1 + timedelta(days=3), actor="pytest",
        form_extra={"consignment_platforms": ["测试平台"], "listed_at": "2026-09-13T13:45:00"},
    )
    order_id, event_id = order.id, event.id
    seeded_db.commit()
    update_order(seeded_db, order_id, actor="pytest", trade_date=D2)
    seeded_db.commit()

    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event_id).form_extra["listed_at"] == "2026-10-13T13:45:00"
    response = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    detail = response.json()
    detail_event = next(item for item in detail["orders"][0]["events"] if item["id"] == event_id)
    assert detail_event["occurred_at"] == "2026-10-13T13:45:00"
    operation = next(item for item in detail["detail_view"]["operation_rows"] if item["key"] == "consignment")
    assert operation["occurred_at"] == "2026-10-13T13:45:00"


def test_order_date_shift_with_linked_cashflow_time_edit(seeded_client, seeded_db, headers):
    order, _account = _recovery_order(seeded_db, trade_date=D1)
    event, flow = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D1,
                             actor="pytest", pool_id=1)
    order_id, event_id, flow_no = order.id, event.id, flow.flow_no
    seeded_db.commit()
    detail = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers).json()
    order_view = next(item for item in detail["orders"] if item["order_id"] == order_id)
    flow_view = next(item for item in detail["detail_view"]["finance_rows"] if item["flow_no"] == flow_no)
    response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={
        "orders": [{"order_id": order_id, "occurred_at": "2026-10-10T12:30:00",
                    "expected": {"occurred_at": order_view["occurred_at"]}}],
        "events": [],
        "cashflows": [{"flow_no": flow_no, "occurred_at": "2026-10-15T12:00:00",
                       "expected": {"occurred_at": flow_view["occurred_at"]}}],
    })
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event_id).occurred_on == D2 + timedelta(days=5)
    assert seeded_db.scalar(select(Cashflow).where(Cashflow.flow_no == flow_no)).occurred_on == D2 + timedelta(days=5)


@pytest.mark.parametrize("days", [31, -10])
def test_installment_actual_dates_shift_with_receipt_and_delivery(seeded_db, days):
    from integration.shared.installment_service_data import _contract
    from app.business.installments.dispositions.delivery import deliver
    from app.business.installments.repayments.pay import pay

    order, _ = _recovery_order(seeded_db)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=D1, actor="pytest")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", periods=1, first_due_on=D1)
    pay(seeded_db, contract.id, pool_id=1, amount=100, paid_on=D1, period_no=0, actor="pytest")
    _, schedule = pay(seeded_db, contract.id, pool_id=1, amount=300, paid_on=D1 + timedelta(days=3), period_no=1, actor="pytest")
    deliver(seeded_db, contract.id, delivered_on=D1 + timedelta(days=4), note="换绑", actor="pytest")
    due = schedule.due_on
    target = D1 + timedelta(days=days)
    update_order(seeded_db, order.id, actor="pytest", trade_date=target)
    seeded_db.expire_all()
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id,
                            Cashflow.category == "INSTALLMENT_PAYMENT", Cashflow.amount == 300))
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "DELIVER"))
    assert (schedule.received_on, contract.delivered_on) == (flow.occurred_on, event.occurred_on) == (
        target + timedelta(days=3), target + timedelta(days=4))
    assert (schedule.due_on, contract.first_due_on) == (due, D1)
    from app.shared.operation_operators import list_operation_operators
    actions = {op.operation_key: op.occurred_at.date() for op in list_operation_operators(
        seeded_db, entity_type="installment", entity_id=contract.inst_no)}
    assert actions[f"PAY:1:{flow.flow_no}"] == schedule.received_on
    assert actions["DELIVER"] == contract.delivered_on


def test_refund_correction_cannot_change_stock_after_cancel_grant_removed(seeded_db):
    import pytest
    from app.business.orders.editing.cashflows import apply_cashflow_edits
    from app.business.orders.editing.schemas import ExecutionCashflowEditItem
    from app.core.errors import PermissionDenied
    from app.core.security import CurrentUser
    from app.shared.orders.order_amounts import can_correct_linked_amount

    order, account = _recovery_order(seeded_db)
    post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D1, actor="pytest", pool_id=1)
    sale, _ = post_event(seeded_db, order.id, event_type="SELL", amount="200", occurred_on=D1, actor="pytest", pool_id=1)
    _, refund = post_event(seeded_db, order.id, event_type="CANCEL", amount="50", occurred_on=D1, actor="pytest",
                           pool_id=1, offset_event_id=sale.id, reason="部分退款")
    actor = CurrentUser(id=11, username="limited", roles=(), pool_ids=frozenset({1}),
                        permissions=frozenset({"order.update", "order.event.post", "finance.read"}))
    assert not can_correct_linked_amount(refund, actor)
    original = order.status, account.status
    item = ExecutionCashflowEditItem(flow_no=refund.flow_no, expected={}, amount="200")
    with pytest.raises(PermissionDenied):
        apply_cashflow_edits(seeded_db, account.id, order, [item], actor, checked_flows={refund.flow_no}, previous_amounts={})
    assert (order.status, account.status) == original and refund.amount == Decimal("50")

    from dataclasses import replace
    from app.business.orders.editing.amounts.linked import sync_linked_amounts

    seller = replace(actor, permissions=actor.permissions | {"order.sale"})
    sale.amount = Decimal("50")
    seeded_db.flush()
    with pytest.raises(PermissionDenied):
        sync_linked_amounts(seeded_db, order, {}, seller, {}, {sale.id: Decimal("200")})
    assert (order.status, account.status) == original


def _installment_date_case(db, client, headers, *, periods=1):
    """建真实分期售出，首期在第 5 天到期，保留完整收款动作。"""
    started = date.today() - timedelta(days=12)
    order, _ = _recovery_order(db, trade_date=started)
    post_event(db, order.id, pool_id=1, event_type="BUY", amount=Decimal("70"), occurred_on=started, actor="pytest")
    db.commit()

    def day(offset):
        return started + timedelta(days=offset)

    def post(path, **data):
        response = client.post(f"/api/installments/{path}", json=data,
                               headers={**headers, "Idempotency-Key": uuid4().hex})
        assert response.status_code in (200, 201), response.text
        return response.json()

    sale = post("stock-sale", order_id=order.id, principal="100", down_payment="0", periods=periods,
                per_period=str(Decimal("100") / periods), first_due_on=day(5).isoformat(), paid_on=day(2).isoformat())
    return order, db.get(Installment, sale["id"]), day, post


def _shift_edit(client, headers, order, target):
    original = datetime.combine(order.trade_date, order.created_at.time())
    return client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "orders": [{"order_id": order.id, "expected": {"occurred_at": original.isoformat()},
                                  "occurred_at": datetime.combine(target, original.time()).isoformat()}],
    })


@pytest.mark.parametrize(("cancel_permission", "posting", "allowed"), [
    (None, "order.event.post", False),
    ("order.cancel", "order.event.post", False),
    ("installment.cancel", None, False),
    ("installment.cancel", "order.event.post", True),
    ("installment.cancel", "finance.order.event.post", True),
])
def test_installment_refund_amount_and_operator_require_installment_cancel(
    seeded_db, seeded_client, headers, monkeypatch, cancel_permission, posting, allowed,
):
    """分期退款金额、操作人和资金明细的编辑资格须同时有分期取消及过账权限。"""
    from app.core.security import CurrentUser
    from app.finance.cashflow.reads.order_details import list_details
    from app.settings.auth.session import get_current_user

    db, client = seeded_db, seeded_client
    order, contract, day, post = _installment_date_case(db, client, headers)
    post(f"{contract.id}/payments", paid_on=day(3).isoformat(), pool_id=1, amount="50")
    post(f"{contract.id}/cancel", cancelled_on=day(5).isoformat(), reason="终止",
         refund_pool_id=1, refund_amount="50", operator_user_ids=[1])
    db.commit()
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == contract.inst_no, Cashflow.category == "REFUND"))
    grants = {"order.update", "order.read", "installment.read", "finance.read"}
    grants.update(code for code in (cancel_permission, posting) if code)
    actor = CurrentUser(id=1, username="operator", owner_scope="ALL", pool_ids=frozenset({1}),
                        legacy_grants=False, permissions=frozenset(grants))
    monkeypatch.setitem(client.app.dependency_overrides, get_current_user, lambda: actor)
    row = next(r for r in list_details(db, order.id, actor, scope="all") if r["flow_no"] == flow.flow_no)
    operator = client.put(f"/api/installments/{contract.id}/operation-operators/CANCEL", headers=headers,
                          json={"operator_user_ids": [2], "expected_operator_user_ids": [1]})
    assert operator.status_code == (200 if allowed else 403), operator.text
    db.commit()
    change = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "40", "expected": {"amount": "50.00"}}],
    })
    assert change.status_code == (200 if allowed else 403), change.text
    assert row["amount_only"] is allowed
    db.refresh(flow)
    assert (flow.amount, flow.operator_user_ids) == ((40, [2]) if allowed else (50, [1]))


@pytest.mark.parametrize("operator_ids", [None, []])
def test_receipt_operator_cannot_be_cleared_in_order_edit(seeded_db, seeded_client, headers, operator_ids):
    """订单更正分期收款不得清空操作人，空值也不能绕过原值校验覆盖他人更新。"""
    db, client = seeded_db, seeded_client
    order, contract, day, post = _installment_date_case(db, client, headers)
    received = post(f"{contract.id}/payments", paid_on=day(3).isoformat(), pool_id=1, amount="50", operator_user_ids=[1])
    payment, = [op for op in received["installment"]["operation_operators"] if op["flow_no"]]
    db.commit()
    key = payment["operation_key"]
    result = client.put(f"/api/installments/{contract.id}/operation-operators/{key}", headers=headers,
                        json={"operator_user_ids": [2], "expected_operator_user_ids": [1]})
    assert result.status_code == 200, result.text
    db.commit()
    expected = {"amount": "50.00"} if operator_ids is None else {"operator_user_ids": [2]}
    change = client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": payment["flow_no"], "operator_user_ids": operator_ids, "expected": expected}],
    })
    assert change.status_code == 422, change.text
    db.rollback()
    flow = db.scalar(select(Cashflow).where(Cashflow.flow_no == payment["flow_no"]))
    item, = client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"]
    op, = [row for row in item["operation_operators"] if row["operation_key"] == key]
    assert flow.operator_user_ids == op["operator_user_ids"] == [2]


@pytest.mark.parametrize(("entry", "offset", "message"), [
    ("child", 1, "售出"), ("child", 6, "收款"), ("child", 7, "减免"), ("child", 13, "今天"),
    ("parent", -4, "逾期"), ("parent", 4, "今天"), ("parent", -2, "减免"),
])
def test_recovery_date_edit_obeys_source_contract(seeded_db, seeded_client, headers, entry, offset, message):
    db = seeded_db
    order, item, day, post = _installment_date_case(db, seeded_client, headers)
    if message not in {"逾期", "收款"}:
        post(f"{item.id}/schedules/1/waive", amount="10", waived_on=day(8).isoformat(), reason="减免")
    post(f"{item.id}/payments", amount="20", paid_on=day(7).isoformat(), pool_id=1)
    recovery = post(f"{item.id}/recover", occurred_on=day(9).isoformat(), recovery_cost="30", note="回收")
    child = db.get(Order, recovery["related_order_id"])
    db.commit()
    result = _shift_edit(seeded_client, headers, child if entry == "child" else order, day(offset))
    assert result.status_code == 422 and message in result.text, result.text
    db.rollback()
    assert order.trade_date == day(0) and child.trade_date == day(9)
    assert db.get(InstallmentDisposition, recovery["id"]).occurred_on == day(9)
    # 可更正为同一天，子单入库和原合约回收同步。
    changed = _shift_edit(seeded_client, headers, child, day(8))
    assert changed.status_code == 200, changed.text
    db.expire_all()
    assert child.trade_date == db.get(InstallmentDisposition, recovery["id"]).occurred_on == day(8)
    assert db.get(Account, child.account_id).buy_date == day(8)


@pytest.mark.parametrize(("mode", "offset", "message"), [
    ("pay", 1, "售出"), ("pay", 13, "今天"), ("deliver", 10, "交付"),
    ("recover", 10, "回收"), ("settle-early", 10, "结清"),
])
def test_installment_receipt_edit_respects_business_dates(seeded_db, seeded_client, headers, mode, offset, message):
    from app.domain.trade_models.installment import InstallmentSchedule

    db = seeded_db
    order, item, day, post = _installment_date_case(db, seeded_client, headers)
    post(f"{item.id}/payments", amount="100" if mode == "deliver" else "20", paid_on=day(7).isoformat(), pool_id=1)
    if mode == "deliver":
        post(f"{item.id}/deliver", delivered_on=day(9).isoformat(), note="交付")
    elif mode == "recover":
        post(f"{item.id}/recover", occurred_on=day(9).isoformat(), recovery_cost="30", note="回收")
    elif mode == "settle-early":
        post(f"{item.id}/settle-early", paid_on=day(9).isoformat(), pool_id=1)
    db.commit()
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no).order_by(Cashflow.id))

    def correct(target):
        return seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flow.flow_no, "occurred_at": f"{target}T11:25:00",
                "expected": {"occurred_at": datetime.combine(day(7), flow.created_at.time()).isoformat()}}],
        })

    result = correct(day(offset))
    assert result.status_code == 422 and message in result.text, result.text
    db.rollback()
    assert flow.occurred_on == day(7)
    result = correct(day(9))
    assert result.status_code == 200, result.text
    db.expire_all()
    assert flow.occurred_on == day(9)
    assert db.scalar(select(InstallmentSchedule.received_on).where(
        InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no == 1,
    )) == day(9)


@pytest.mark.parametrize(("event_type", "offset", "message"), [
    ("SELL", 6, "到期"), ("SELL", 8, "售出"), ("DELIVER", 6, "结清"), ("DELIVER", 13, "今天"),
])
def test_installment_event_edit_keeps_payment_and_delivery_order(seeded_db, seeded_client, headers, event_type, offset, message):
    from app.domain.foundation import BusinessOperationOperator

    db = seeded_db
    order, item, day, post = _installment_date_case(db, seeded_client, headers)
    post(f"{item.id}/payments", amount="100", paid_on=day(7).isoformat(), pool_id=1)
    post(f"{item.id}/deliver", delivered_on=day(9).isoformat(), note="交付")
    db.commit()
    event = db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == event_type))

    def correct(target):
        return seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
            "id": event.id, "expected_amount": str(event.amount), "amount": str(event.amount),
            "expected": event_original(db, event.id, "occurred_at"), "occurred_at": f"{target}T14:00:00",
        }]})

    result = correct(day(offset))
    assert result.status_code == 422 and message in result.text, result.text
    db.rollback()
    assert item.delivered_on == day(9)
    allowed = day(5 if event_type == "SELL" else 7)
    result = correct(allowed)
    assert result.status_code == 200, result.text
    db.expire_all()
    assert event.occurred_on == allowed
    if event_type == "DELIVER":
        assert item.delivered_on == day(7)
        assert db.scalar(select(BusinessOperationOperator.occurred_at).where(
            BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == item.inst_no,
            BusinessOperationOperator.operation_key == "DELIVER",
        )) == datetime.combine(day(7), datetime.min.time()).replace(hour=14)


def test_delivery_uses_shifted_settlement_date(seeded_db, seeded_client, headers):
    order, item, day, post = _installment_date_case(seeded_db, seeded_client, headers)
    post(f"{item.id}/settle-early", paid_on=day(9).isoformat(), pool_id=1)
    seeded_db.commit()
    update_order(seeded_db, order.id, actor="pytest", trade_date=day(-1))
    seeded_db.commit()
    post(f"{item.id}/deliver", delivered_on=day(8).isoformat(), note="交付")
    seeded_db.expire_all()
    assert item.delivered_on == day(8)


def _correct_receipt(db, client, headers, item, amount):
    db.commit()
    flow = db.scalar(select(Cashflow).where(
        Cashflow.order_id == item.order_id, Cashflow.source_id == item.inst_no,
        Cashflow.category == "INSTALLMENT_PAYMENT",
    ).order_by(Cashflow.id))
    return client.patch(f"/api/orders/{item.order_id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": amount, "expected": {"amount": str(flow.amount)}}],
    })


@pytest.mark.parametrize("mode", ["default", "early", "pay"])
def test_receipt_correction_reopens_settlement_and_replaces_current_action(seeded_db, seeded_client, headers, mode):
    """分期实收更正后恢复违约追偿或普通还款，原结清只留作历史。"""
    from app.domain.foundation import BusinessOperationOperator

    db, client = seeded_db, seeded_client
    order, item, day, post = _installment_date_case(db, client, headers)
    path = f"{item.id}/"
    defaulted = mode == "default"
    action = "CONFIRM_RECOVERY" if defaulted else "SETTLE"

    def settle(offset, employee):
        post(path + "settle-early", paid_on=day(offset).isoformat(), operator_user_ids=[employee],
             **({"confirm_recovery": True} if defaulted else {"pool_id": 1}))

    def current():
        row, = client.get("/api/installments", headers=headers, params={"inst_no": item.inst_no}).json()["items"]
        return row

    def shift_latest(offset):
        db.commit()
        latest = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no).order_by(Cashflow.id.desc()))
        original = datetime.combine(latest.occurred_on, latest.created_at.time())
        return client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": latest.flow_no, "occurred_at": f"{day(offset)}T11:25:00",
                                         "expected": {"occurred_at": original.isoformat()}}],
        })

    if defaulted:
        post(path + "default", reason="逾期违约")
        post(path + "payments", paid_on=day(7).isoformat(), pool_id=1, amount="100")
    settle(8, 2)
    result = _correct_receipt(db, client, headers, item, "40")
    assert result.status_code == 200, result.text
    db.commit()
    row = current()
    assert row["status"] == ("DEFAULTED" if defaulted else "OVERDUE")
    assert row["remaining_receivable"] == "60.00"
    if defaulted:
        assert set(row["available_actions"]) == {"pay", "recover"}
        blocked = client.post(f"/api/installments/{path}cancel", headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"cancelled_on": day(9).isoformat(), "refund_amount": "40", "refund_pool_id": 1,
                                    "reason": "违约合约不能终止"})
        assert blocked.status_code in (409, 422), blocked.text
        db.rollback()
    if mode != "early":
        post(path + "payments", paid_on=day(9).isoformat(), pool_id=2, amount="60")
        db.commit()
        assert current()["available_actions"] == (["settle_early"] if defaulted else ["deliver"])
        edited = shift_latest(10)
        assert edited.status_code == 200, edited.text
    if mode != "pay":
        settle(11, 1)
    row = current()
    assert row["status"] == "SETTLED" and row["paid_amount"] == "100.00"
    ops = [op for op in row["operation_operators"] if op["operation_key"].startswith(action)]
    history, = [op for op in ops if op["historical_action"]]
    assert history["operation_key"].startswith(f"{action}:history:")
    assert history["occurred_at"][:10] == day(8).isoformat() and history["operator_user_ids"] == [2]
    if mode == "pay":
        assert len(ops) == 1
    else:
        active, = [op for op in ops if op["operation_key"] == action]
        assert active["occurred_at"][:10] == day(11).isoformat() and active["operator_user_ids"] == [1]
    db.commit()
    frozen = client.put(f"/api/installments/{path}operation-operators/{history['operation_key']}",
                        headers=headers, json={"operator_user_ids": [1]})
    assert frozen.status_code in (404, 409, 422), frozen.text
    db.rollback()
    if mode == "pay":
        # 模拟旧版重开后普通补齐，旧结清动作仍未归档。不得以旧结清日期阻断更正。
        old = db.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == item.inst_no,
            BusinessOperationOperator.operation_key == history["operation_key"],
        ))
        old.operation_key = action
        moved = shift_latest(11)
        assert moved.status_code == 200, moved.text
        legacy, = [op for op in current()["operation_operators"] if op["operation_key"].startswith(action)]
        assert legacy["historical_action"] and legacy["operator_user_ids"] == [2]
        frozen = client.put(f"/api/installments/{path}operation-operators/{action}",
                            headers=headers, json={"operator_user_ids": [1]})
        assert frozen.status_code == 422, frozen.text
    else:
        blocked = shift_latest(12)
        assert blocked.status_code == 422 and "结清" in blocked.text, blocked.text


@pytest.mark.parametrize(("periods", "corrected"), [(1, "100"), (2, "50")])
def test_receipt_correction_requires_unpaid_overdue_period_at_recovery(seeded_db, seeded_client, headers, periods, corrected):
    """已回收结案后不能将唯一逾期未收期次更正为收齐，即使还有未到期金额。"""
    db, client = seeded_db, seeded_client
    _, item, day, post = _installment_date_case(db, client, headers, periods=periods)
    post(f"{item.id}/payments", paid_on=day(7).isoformat(), pool_id=1, amount="20")
    recovered = post(f"{item.id}/recover", occurred_on=day(9).isoformat(), recovery_cost="30", note="回收")
    response = _correct_receipt(db, client, headers, item, corrected)
    assert response.status_code == 422 and "回收" in response.text, response.text
    db.rollback()
    assert (item.status, item.paid_amount, item.bad_debt_amount) == ("CLOSED", 20, 80)
    assert db.get(InstallmentDisposition, recovered["id"]).related_order_id == recovered["related_order_id"]
    accepted = _correct_receipt(db, client, headers, item, "30")
    assert accepted.status_code == 200, accepted.text
    db.expire_all()
    assert (item.status, item.paid_amount, item.bad_debt_amount) == ("CLOSED", 30, 70)


def test_correct_valid_receipt_excludes_reversed_original(seeded_db, seeded_client, headers):
    """已冲销原收款保留为历史，不阻断同合约其他有效收款更正。"""
    from app.domain.trade_models.installment import InstallmentSchedule

    db, client = seeded_db, seeded_client
    order, item, day, post = _installment_date_case(db, client, headers)
    post(f"{item.id}/payments", paid_on=day(7).isoformat(), pool_id=1, amount="20")
    post(f"{item.id}/payments", paid_on=day(8).isoformat(), pool_id=2, amount="30")
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no, Cashflow.pool_id == 2))
    db.add(Cashflow(flow_no="ZC88888", pool_id=2, occurred_on=day(8), category="REVERSAL", direction="OUT",
                    amount=flow.amount, source_type="REVERSAL", source_id=flow.flow_no, order_id=order.id,
                    created_by="pytest", updated_by="pytest"))
    period = db.scalar(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no == 1,
    ))
    item.paid_amount = period.received_amount = Decimal("20")
    period.received_on = day(7)
    result = _correct_receipt(db, client, headers, item, "25")
    assert result.status_code == 200, result.text
    db.expire_all()
    assert item.paid_amount == period.received_amount == 25 and flow.amount == 30
    assert period.received_on == day(7)


@pytest.mark.parametrize("error", ["due", "waived", "bad_debt"])
def test_inconsistent_installment_correction_cannot_recognize_profit(seeded_db, seeded_client, headers, error):
    """更正收款也要核对原始计划，不能将异常合约改成已结清并开放利润和分润。"""
    from app.domain.trade_models.installment import InstallmentSchedule

    db, client = seeded_db, seeded_client
    order, item, day, post = _installment_date_case(db, client, headers)
    post(f"{item.id}/payments", amount="20", paid_on=day(3).isoformat(), pool_id=1)
    period = db.scalar(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id, InstallmentSchedule.period_no == 1,
    ))
    if error == "due":
        period.due_amount = Decimal("110")
    elif error == "waived":
        item.waived_amount = Decimal("10")
    else:
        item.bad_debt_amount = Decimal("5")
    response = _correct_receipt(db, client, headers, item, "90" if error == "waived" else "100")
    assert response.status_code == 422 and "核对" in response.text, response.text
    db.rollback()
    assert item.status != "SETTLED" and item.paid_amount == period.received_amount == 20
    assert db.scalar(select(Cashflow.amount).where(Cashflow.source_id == item.inst_no)) == 20
    row = next(row for row in client.get("/api/orders", headers=headers).json()["items"] if row["id"] == order.id)
    assert not row["profit_allocation_allowed"]


def test_zero_refund_termination_audit_limits_payment_date(seeded_db, seeded_client, headers):
    """旧零退款终止未留操作人，仍按审计中的业务日限制实收改期，允许同日。"""
    from app.domain.foundation import BusinessOperationOperator

    db, client = seeded_db, seeded_client
    order, item, day, post = _installment_date_case(db, client, headers)
    post(f"{item.id}/payments", amount="20", paid_on=day(3).isoformat(), pool_id=1)
    post(f"{item.id}/cancel", cancelled_on=day(8).isoformat(), reason="终止", refund_amount="0")
    db.delete(db.scalar(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == item.inst_no,
        BusinessOperationOperator.operation_key == "CANCEL",
    )))
    db.commit()
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no))
    original = datetime.combine(flow.occurred_on, flow.created_at.time()).isoformat()

    def edit(offset):
        return client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [],
            "cashflows": [{"flow_no": flow.flow_no, "expected": {"occurred_at": original},
                           "occurred_at": f"{day(offset)}T15:00:00"}]})

    result = edit(11)
    assert result.status_code == 422 and "终止" in result.text, result.text
    db.rollback()
    assert flow.occurred_on == day(3)
    accepted = edit(8)
    assert accepted.status_code == 200, accepted.text
    db.expire_all()
    assert flow.occurred_on == day(8)


@pytest.mark.parametrize("action", ["上架", "取消入库"])
def test_parent_shift_respects_recovered_inventory_timeline(seeded_db, seeded_client, headers, action):
    """原合约改期不能把回收入库移到子单上架或零退款退出之后，允许同日。"""
    db = seeded_db
    order, item, day, post = _installment_date_case(db, seeded_client, headers)
    recovery = post(f"{item.id}/recover", occurred_on=day(9).isoformat(), recovery_cost="30", note="回收")
    child = db.get(Order, recovery["related_order_id"])
    if action == "上架":
        post_event(db, child.id, event_type="OPERATE", operation_type="CONSIGNMENT", occurred_on=day(10),
                   actor="pytest", form_extra={"consignment_platforms": ["平台甲"]})
    else:
        response = seeded_client.post(f"/api/orders/{child.id}/inventory-offsale",
            headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"reason": "零退回", "amount": "0", "occurred_on": day(10).isoformat(),
                  "unlisted_at": f"{day(10)}T12:00"})
        assert response.status_code == 200, response.text
    db.commit()

    result = _shift_edit(seeded_client, headers, order, day(2))
    assert result.status_code == 422 and action in result.text, result.text
    db.rollback()
    assert order.trade_date == day(0) and child.trade_date == day(9)
    assert db.get(InstallmentDisposition, recovery["id"]).occurred_on == day(9)
    assert db.get(Account, child.account_id).buy_date == day(9)

    result = _shift_edit(seeded_client, headers, order, day(1))
    assert result.status_code == 200, result.text
    db.expire_all()
    assert child.trade_date == db.get(InstallmentDisposition, recovery["id"]).occurred_on == day(10)
    assert db.get(Account, child.account_id).buy_date == day(10)
    assert item.bad_debt_amount == Decimal("100")
    assert not db.scalar(select(Cashflow.id).where(Cashflow.order_id == child.id))


def test_recovery_shift_preserves_repurchase_inventory_date(seeded_db, seeded_client, headers):
    """回收账号转售后再次买入，更正原合约只移动历史回收记录，不重置当前库龄。"""
    db = seeded_db
    order, item, day, post = _installment_date_case(db, seeded_client, headers)
    recovery = post(f"{item.id}/recover", occurred_on=day(8).isoformat(), recovery_cost="30", note="回收")
    child = db.get(Order, recovery["related_order_id"])
    post_event(db, child.id, pool_id=1, event_type="SELL", amount=Decimal("50"), occurred_on=day(10), actor="pytest")
    post_event(db, child.id, pool_id=1, event_type="BUY", amount=Decimal("40"), occurred_on=day(11), actor="pytest")
    db.commit()
    stock = db.get(Account, child.account_id)
    current_entry = stock.inventory_entry_at
    assert stock.buy_date == current_entry.date() == day(11)

    result = _shift_edit(seeded_client, headers, order, day(1))
    assert result.status_code == 200, result.text
    db.expire_all()
    assert child.trade_date == db.get(InstallmentDisposition, recovery["id"]).occurred_on == day(9)
    assert db.scalar(select(OrderEvent.occurred_on).where(
        OrderEvent.order_id == child.id, OrderEvent.source_type == "INSTALLMENT_RECOVERY",
    )) == day(9)
    assert stock.buy_date == day(11) and stock.inventory_entry_at == current_entry
