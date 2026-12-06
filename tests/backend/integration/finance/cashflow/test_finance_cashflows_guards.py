"""CASHFLOW-01 现金流与押金服务拆分后的直接契约测试。"""
from __future__ import annotations

from _deposit_test_data import deposit_counterparty

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.core.errors import NotFound, Validation
from app.shared.numbering import allocate_flow_no
from app.core.security import CurrentUser
from app.domain.enums import CashflowLedgerType, CashflowSourceType
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.form_config import OrderFormField
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.writes.studio import delete_cashflow, update_cashflow
from app.finance.cashflow_schemas import StudioCashflowDeleteExpected
from app.finance.cashflow.writes.reverse import reverse_cashflow
from app.finance.deposits.writes import create_deposit, delete_deposit, update_deposit
from app.finance.deposits.lifecycle import cancel_deposit, return_deposit
from app.finance.deposits.reads import deposit_held_total, list_deposits
from app.finance.reconciliation.queries import list_reconciliations
from app.finance.reconciliation.create import create_reconciliation


TODAY = date(2026, 10, 17)


def test_retired_reversal_service_rejects_writes(seeded_db):
    flow = create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY, direction="IN",
                           category="OTHER", amount="10", actor="pytest")
    with pytest.raises(Validation, match="冲销已下线"):
        reverse_cashflow(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="误登记")
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no)) is None

@pytest.mark.parametrize("attribute", ["EXTERNAL_FUNDING", "SERVICE_REVENUE", "REVERSAL"])
def test_retired_accounting_attributes_are_rejected_before_creating_cashflow(seeded_db, attribute):
    with pytest.raises(Validation, match="核算属性"):
        create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY, direction="IN", category="OTHER",
                        accounting_attribute=attribute, amount="10", actor="pytest")

def _restricted_user() -> CurrentUser:
    return CurrentUser(
        id=999,
        username="restricted",
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset(),
        owner_scope="SELF",
    )

def _all_scope_user() -> CurrentUser:
    return CurrentUser(
        id=1,
        username="allscope",
        roles=(),
        owner_scope="ALL",
        pool_ids=frozenset(),
    )

def _make_flow(seeded_db, *, direction,
               accounting_attribute="OPERATING_EXPENSE", category="OTHER", amount="10",
               note="memo", order_id=None):
    return create_cashflow(
        seeded_db,
        pool_id=1,
        occurred_on=TODAY,
        direction=direction,
        accounting_attribute=accounting_attribute,
        category=category,
        amount=Decimal(amount),
        actor="pytest",
        note=note,
        order_id=order_id,
    )

def _make_order(seeded_db, order_type):
    from app.business.orders.creation.create import create_order

    kwargs: dict = {"order_type": order_type, "trade_date": TODAY, "actor": "pytest"}
    if order_type == "DG":
        kwargs["account_snapshot"] = {
            "game_account": "cost-guard-dg-001", "game_type": "王者荣耀",
        }
    return create_order(seeded_db, **kwargs)

def _cashflow_row(**overrides):
    """列表路径的 row dict 形态（`_cashflow_out` 的 dict 分支入参）。"""
    from datetime import datetime

    row = dict(
        id=1, flow_no="ZC00001", pool_id=1, occurred_on=TODAY,
        occurred_at=datetime(2026, 10, 17, 9, 0), ledger_type="BUSINESS", accounting_attribute="SELF_REVENUE",
        category="SALE", direction="IN", amount=Decimal("10"),
        reviewed_by=None, reviewed_at=None, source_type="MANUAL", source_id=None,
        order_id=None, order_no=None,
        note=None, form_extra=None, operator="pytest", created_by="pytest",
    )
    row.update(overrides)
    return row

def _order_with_buy_event(seeded_db):
    from app.business.inventory.account_create import create_account
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event

    account = create_account(
        seeded_db, game_account="cf-guard-account",
        business_mode="SELF", inventory_type="RECOVERY", actor="pytest",
    )
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id,
    )
    event, _ = post_event(
        seeded_db, order.id, event_type="BUY",
        amount=Decimal("100"), occurred_on=TODAY, actor="pytest", pool_id=1,
    )
    return order, event

def _studio_flow(seeded_db, *, direction="OUT", category="房租", amount="20"):
    return create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction=direction,
        category=category, amount=Decimal(amount), actor="pytest",
        ledger_type=CashflowLedgerType.STUDIO.value,
    )

def _assert_update_fail(seeded_db, flow, **kwargs):
    params = dict(
        pool_id=1, occurred_on=TODAY, direction="OUT", category="房租",
        amount=Decimal("30"), actor="pytest",
    )
    params.update(kwargs)
    return update_cashflow(seeded_db, flow.id, **params)

def _pool1_user() -> CurrentUser:
    """只授权池 1 的用户：看得见池 1 流水，改到池 2 时被拒。"""
    return CurrentUser(
        id=888,
        username="pool1only",
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset({1}),
        owner_scope="SELF",
    )

def test_create_cashflow_order_event_unknown_source_id(seeded_db):
    with pytest.raises(Validation, match="业务事件不存在或不属于该订单"):
        create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY,
            direction="OUT", category="OTHER",
            amount=Decimal("10"), actor="pytest",
            source_type=CashflowSourceType.ORDER_EVENT.value,
            source_id="SR99999",
        )

def test_create_cashflow_manual_rejects_source_id(seeded_db):
    with pytest.raises(Validation, match="手工流水不能填写 source_id"):
        create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY,
            direction="OUT", category="OTHER",
            amount=Decimal("10"), actor="pytest", source_id="SR00001",
        )

def test_create_cashflow_studio_ledger_requires_manual_without_order(seeded_db):
    order, event = _order_with_buy_event(seeded_db)
    with pytest.raises(Validation, match="工作室运营账簿必须是无订单归属的手工流水"):
        create_cashflow(
            seeded_db, pool_id=1, occurred_on=TODAY,
            direction="OUT", category="OTHER",
            amount=Decimal("10"), actor="pytest",
            ledger_type=CashflowLedgerType.STUDIO.value,
            source_type=CashflowSourceType.ORDER_EVENT.value,
            source_id=event.event_no,
        )

def test_update_cashflow_rejects_non_studio_flow(seeded_db):
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction="IN", category="REBATE",
        amount=Decimal("50"), actor="pytest",
    )
    with pytest.raises(Validation, match="仅工作室手工收支可编辑"):
        update_cashflow(
            seeded_db, flow.id, pool_id=1, occurred_on=TODAY,
            direction="OUT", category="房租", amount=Decimal("30"),
            actor="pytest",
        )

def test_update_cashflow_rejects_reversed_studio_flow(seeded_db):
    flow = _studio_flow(seeded_db)
    from _historical_reversal import historical_reversal
    historical_reversal(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="错录")
    with pytest.raises(Validation, match="已冲销的工作室收支不能编辑"):
        update_cashflow(
            seeded_db, flow.id, pool_id=1, occurred_on=TODAY,
            direction="OUT", category="房租", amount=Decimal("30"),
            actor="pytest",
        )


def test_retired_reverse_endpoint_does_not_create_cashflow(seeded_client, seeded_db, headers):
    seeded_db.add(OrderFormField(
        order_type_code="FUNDREVERSE", field_key="receipt", label="凭据", field_type="TEXT",
        required=True, is_custom=True, is_active=True, created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()
    flow = _make_flow(seeded_db, direction="IN", amount="30")
    flow.form_extra = {"historical": "保留"}
    seeded_db.flush()
    response = seeded_client.post(f"/api/cashflows/{flow.id}/reverse", headers=headers, json={
        "reversed_on": TODAY.isoformat(), "reason": "错录", "form_extra": {"receipt": "旧凭据"},
    })
    assert response.status_code == 404
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no))
    assert flow.form_extra == {"historical": "保留"}


def test_retired_studio_reversal_rejects_form_values(seeded_db):
    flow = _studio_flow(seeded_db)
    with pytest.raises(Validation, match="冲销已下线"):
        reverse_cashflow(seeded_db, flow.id, reversed_on=TODAY, actor="pytest",
                         reason="登记错误", form_extra={"evidence": "凭据编号"})
    assert not seeded_db.scalar(select(Cashflow.id).where(
        Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no))

def test_delete_cashflow_rejects_non_studio_flow(seeded_db):
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY,
        direction="IN", category="REBATE",
        amount=Decimal("50"), actor="pytest",
    )
    expected = StudioCashflowDeleteExpected.model_validate(flow, from_attributes=True)
    with pytest.raises(Validation, match="仅工作室手工收支可删除"):
        delete_cashflow(seeded_db, flow.id, expected=expected, actor="pytest")


def test_delete_studio_cashflow_requires_confirmation(seeded_client, seeded_db, headers):
    flow = _studio_flow(seeded_db, direction="OUT", amount="20.00")
    response = seeded_client.delete(f"/api/cashflows/{flow.id}", headers=headers)
    assert response.status_code == 422, response.text
    seeded_db.refresh(flow)
    assert flow.deleted_at is None
    assert seeded_db.scalar(select(AuditLog.id).where(
        AuditLog.entity_id == flow.flow_no, AuditLog.action == "CASHFLOW_DELETE",
    )) is None


@pytest.mark.parametrize(("field", "old_value"), [
    ("pool_id", 2), ("occurred_on", "2026-10-16"), ("direction", "IN"), ("amount", "20.01"),
])
def test_delete_studio_cashflow_rejects_stale_confirmation(seeded_client, seeded_db, headers, field, old_value):
    flow = _studio_flow(seeded_db, direction="OUT", amount="20.00")
    path = f"/api/cashflows/{flow.id}"
    current = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": "OUT", "amount": "20.0"}
    stale = {**current, field: old_value}

    response = seeded_client.request("DELETE", path, headers=headers, json={"expected": stale})
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "VERSION_CONFLICT"
    seeded_db.refresh(flow)
    assert flow.deleted_at is None
    assert seeded_db.scalar(select(AuditLog.id).where(
        AuditLog.entity_id == flow.flow_no, AuditLog.action == "CASHFLOW_DELETE",
    )) is None

    response = seeded_client.request("DELETE", path, headers=headers, json={"expected": current})
    assert response.status_code == 204, response.text


@pytest.mark.parametrize(("direction", "attribute"), [("OUT", "OPERATING_EXPENSE"), ("IN", "SELF_REVENUE")])
def test_studio_actions_reject_business_ledger_cashflows(seeded_client, seeded_db, headers, direction, attribute):
    flow = create_cashflow(
        seeded_db, pool_id=1, occurred_on=TODAY, direction=direction,
        ledger_type="BUSINESS", accounting_attribute=attribute, category="房租",
        amount=Decimal("50"), actor="pytest",
    )
    payload = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": direction,
               "accounting_attribute": attribute, "category": "房租", "amount": "80"}
    response = seeded_client.put(f"/api/cashflows/{flow.id}", headers=headers, json=payload)
    assert response.status_code == 422, response.text
    confirmation = {"pool_id": 1, "occurred_on": TODAY.isoformat(), "direction": direction, "amount": "50"}
    response = seeded_client.request("DELETE", f"/api/cashflows/{flow.id}", headers=headers, json={"expected": confirmation})
    assert response.status_code == 422, response.text
    assert "仅工作室手工收支可删除" in response.text
    seeded_db.expire_all()
    saved = seeded_db.get(Cashflow, flow.id)
    assert saved is not None
    assert saved.ledger_type == "BUSINESS"
    assert saved.amount == Decimal("50.00")

def test_update_cashflow_rejects_bad_direction(seeded_db):
    flow = _studio_flow(seeded_db)
    with pytest.raises(Validation, match="direction 必须为"):
        _assert_update_fail(seeded_db, flow, direction="SIDEWAYS")

def test_update_cashflow_rejects_studio_expense_attribute(seeded_db):
    flow = _studio_flow(seeded_db)
    with pytest.raises(Validation, match="工作室支出必须使用运营费用科目"):
        _assert_update_fail(seeded_db, flow, accounting_attribute="SELF_REVENUE")

def test_update_cashflow_rejects_studio_income_attribute(seeded_db):
    flow = _studio_flow(seeded_db)
    with pytest.raises(Validation, match="工作室收入必须使用回收收入科目"):
        _assert_update_fail(
            seeded_db, flow, direction="IN",
            accounting_attribute="OPERATING_EXPENSE",
        )

@pytest.mark.parametrize("category", ["TRANSFER", "DEPOSIT_CANCEL"])
def test_update_cashflow_rejects_excluded_category(seeded_db, category):
    flow = _studio_flow(seeded_db)
    with pytest.raises(Validation, match="该科目不属于工作室手工收支"):
        _assert_update_fail(
            seeded_db, flow, category=category,
            accounting_attribute="OPERATING_EXPENSE",
        )

def test_update_cashflow_rejects_invisible_pool(seeded_db):
    flow = _studio_flow(seeded_db)
    with pytest.raises(NotFound, match="资金账户不存在"):
        update_cashflow(
            seeded_db, flow.id, pool_id=2, occurred_on=TODAY,
            direction="OUT", category="房租", amount=Decimal("30"),
            actor="pytest", user=_pool1_user(),
        )

def test_update_unknown_deposit_not_found(seeded_db):
    with pytest.raises(NotFound, match="押金 999999 不存在"):
        update_deposit(
            seeded_db, 999999, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("10"),
            paid_on=TODAY, actor="pytest",
        )

def test_update_deposit_rejects_after_return(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    return_deposit(
        seeded_db, deposit.id, amount=Decimal("40"), released_on=TODAY, actor="pytest"
    )
    with pytest.raises(Validation, match="只有未发生退还/损失的押金可编辑"):
        update_deposit(
            seeded_db, deposit.id, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("10"),
            paid_on=TODAY, actor="pytest",
        )

def test_update_deposit_rejects_invisible_target_pool(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(NotFound, match="资金账户不存在"):
        update_deposit(
            seeded_db, deposit.id, counterparty_id=deposit_counterparty(seeded_db), pool_id=2, amount=Decimal("10"),
            paid_on=TODAY, actor="pytest", user=_pool1_user(),
        )

def test_update_deposit_rejects_unknown_counterparty(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(NotFound):
        update_deposit(
            seeded_db, deposit.id, pool_id=1, amount=Decimal("10"),
            paid_on=TODAY, actor="pytest", counterparty_id=999999,
        )

def test_update_deposit_rejects_unknown_source_order(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(NotFound, match="来源订单 999999 不存在"):
        update_deposit(
            seeded_db, deposit.id, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("10"),
            paid_on=TODAY, actor="pytest", source_order_id=999999,
        )

def test_update_deposit_missing_hold_flow(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    hold = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == CashflowSourceType.DEPOSIT.value,
        Cashflow.source_id == str(deposit.id),
        Cashflow.category == "DEPOSIT_HOLD",
    ))
    seeded_db.delete(hold)
    seeded_db.flush()
    with pytest.raises(Validation, match="押金占用对应流水不存在"):
        update_deposit(
            seeded_db, deposit.id, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("10"),
            paid_on=TODAY, actor="pytest",
        )

def test_update_deposit_with_form_extra(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    update_deposit(
        seeded_db, deposit.id, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("120"),
        paid_on=TODAY, actor="pytest", form_extra={"交接说明": "换池"},
    )
    assert (deposit.form_extra or {}).get("交接说明") == "换池"
    assert deposit.paid_amount == Decimal("120")

def test_delete_deposit_rejects_with_subsequent_flows(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    # 状态干净的押金 + 一笔非占用的押金来源流水（模拟历史脏数据/孤儿流水）
    seeded_db.add(Cashflow(
        flow_no=allocate_flow_no(seeded_db, "IN"), pool_id=1, occurred_on=TODAY,
        accounting_attribute="DEPOSIT",
        category="DEPOSIT_RELEASE", direction="IN", amount=Decimal("1"),
        source_type=CashflowSourceType.DEPOSIT.value, source_id=str(deposit.id),
        created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()
    with pytest.raises(Validation, match="押金不能删除，请使用取消"):
        delete_deposit(seeded_db, deposit.id, actor="pytest")

def test_create_deposit_rejects_unknown_counterparty(seeded_db):
    with pytest.raises(NotFound):
        create_deposit(
            seeded_db, pool_id=1, amount=Decimal("100"), paid_on=TODAY,
            actor="pytest", counterparty_id=999999,
        )

def test_list_deposits_pool_filter_respects_user_scope(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    # pool_id 过滤 + 授权用户可见
    assert list_deposits(seeded_db, pool_id=1, user=_pool1_user(), limit=10) == ([deposit], 1)
    # 不指定账户时仍只返回授权范围内的记录
    assert list_deposits(seeded_db, user=_pool1_user(), limit=10) == ([deposit], 1)

def test_deposit_and_reconciliation_scope_preserves_pagination_and_order(seeded_db):
    deposits = [
        create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool, amount=Decimal("10"), paid_on=TODAY, actor="pytest")
        for pool in (1, 2, 1)
    ]
    reconciliations = [
        create_reconciliation(
            seeded_db, pool_id=pool, reconciled_on=date(2026, 10, day),
            statement_balance=Decimal("0"),
            reason="范围测试", actor="pytest",
        )
        for pool, day in ((1, 15), (2, 16), (1, 17))
    ]
    user = _pool1_user()
    for listing, first, second in (
        (list_deposits, deposits[0], deposits[2]),
        (list_reconciliations, reconciliations[2], reconciliations[0]),
    ):
        assert listing(seeded_db, user=user, limit=1, offset=0) == ([first], 2)
        assert listing(seeded_db, user=user, limit=1, offset=1) == ([second], 2)
        assert listing(seeded_db, user=user, pool_id=2, limit=1) == ([], 0)
        assert listing(seeded_db, user=user, pool_id=1, limit=10) == ([first, second], 2)
        assert listing(seeded_db, user=_restricted_user(), limit=1) == ([], 0)
        assert listing(seeded_db, user=_all_scope_user(), pool_id=2, limit=10) == (
            [deposits[1] if listing is list_deposits else reconciliations[1]], 1
        )

def test_deposit_held_total_filters_by_pool(seeded_db):
    create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    assert deposit_held_total(seeded_db, pool_id=1) == Decimal("100")
    assert deposit_held_total(seeded_db, pool_id=2) == Decimal("0")

def test_return_deposit_with_form_extra(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    return_deposit(
        seeded_db, deposit.id, amount=Decimal("60"), released_on=TODAY,
        actor="pytest", form_extra={"退还渠道": "支付宝"},
    )
    assert (deposit.form_extra or {}).get("退还渠道") == "支付宝"
    assert deposit.returned_amount == Decimal("60")

def test_retired_deposit_cancellation_does_not_change_deposit(seeded_db):
    deposit = create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    with pytest.raises(Validation):
        cancel_deposit(
            seeded_db, deposit.id, cancelled_on=TODAY, reason="登记有误",
            actor="pytest", form_extra={"取消原因补充": "误录池"},
        )
    assert (deposit.form_extra or {}).get("取消原因补充") is None
    assert deposit.status == "PAID"

def test_deposit_held_total_scoped_for_operator(seeded_db):
    create_deposit(
        seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=1, amount=Decimal("100"), paid_on=TODAY, actor="pytest"
    )
    # 只授权池 1 的用户：能看到本池在押合计
    assert deposit_held_total(seeded_db, user=_pool1_user()) == Decimal("100")
    # 无任何池授权的用户：合计为 0
    assert deposit_held_total(seeded_db, user=_restricted_user()) == Decimal("0")
    # 指定不可见账户也不能绕过范围过滤。
    assert deposit_held_total(seeded_db, pool_id=1, user=_restricted_user()) == Decimal("0")
