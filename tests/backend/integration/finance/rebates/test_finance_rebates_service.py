"""REBATE-01 返点服务拆分后的直接契约测试。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.core.tokens import hash_password
from app.domain.users import User
from app.finance.rebate import rebate_access, rebates
from app.finance.rebate.rebate_create import create_rebate
from app.finance.cashflow.writes.create import create_cashflow
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.foundation import AuditLog
from app.finance.balances import pool_balance


TODAY = date(2026, 10, 17)


def _restricted_user() -> CurrentUser:
    return CurrentUser(
        id=999,
        username="restricted",
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset(),
        owner_scope="SELF",
    )


def test_list_rebate_without_event_keeps_business_date_and_recorded_time(seeded_db, seeded_client, headers):
    order_id = _order_with_buy(seeded_db)
    seeded_db.add(RebateRecord(
        rebate_no="RB-HISTORICAL-TIME", source_order_id=order_id, rebate_type="BUY",
        amount=Decimal("10"), collected_on=TODAY, created_at=datetime(2026, 10, 20, 14, 30),
        created_by="pytest", updated_by="pytest",
    ))
    seeded_db.commit()
    response = seeded_client.get("/api/rebates", params={"source_order_id": order_id}, headers=headers)
    assert response.status_code == 200
    assert response.json()[0]["collected_at"] == "2026-10-17T14:30:00"


def _all_scope_user() -> CurrentUser:
    return CurrentUser(
        id=1,
        username="allscope",
        roles=(),
        owner_scope="ALL",
        pool_ids=frozenset(),
    )


_ACCOUNT_CONTEXT = {
    "HS": ("SELF", "RECOVERY"),
    "TH": ("DISTRIBUTION", "PICKUP"),
    "DG": ("DISTRIBUTION", "CONSIGNMENT"),
}


def _order_with_buy(seeded_db, order_type: str = "HS") -> int:
    business_mode, inventory_type = _ACCOUNT_CONTEXT[order_type]
    account = create_account(
        seeded_db,
        game_account=f"rebate-buy-{order_type.lower()}",
        business_mode=business_mode,
        inventory_type=inventory_type,
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type=order_type,
        trade_date=TODAY,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db,
        order.id,
        event_type="BUY",
        amount=Decimal("1000"),
        occurred_on=TODAY,
        actor="pytest",
        pool_id=1,
    )
    return order.id


def _order_with_sell(seeded_db, order_type: str = "DG") -> int:
    business_mode, inventory_type = _ACCOUNT_CONTEXT[order_type]
    account = create_account(
        seeded_db,
        game_account=f"{order_type.lower()}-sell-rebate-account",
        business_mode=business_mode,
        inventory_type=inventory_type,
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type=order_type,
        trade_date=TODAY,
        actor="pytest",
        account_id=account.id,
    )
    if order_type == "HS":
        # 回收单 SELL 前必须有采购入库（BUY）事件。
        post_event(
            seeded_db, order.id, event_type="BUY",
            amount=Decimal("1000"), occurred_on=TODAY, actor="pytest", pool_id=1,
        )
    post_event(
        seeded_db,
        order.id,
        event_type="SELL",
        amount=Decimal("1000"),
        occurred_on=TODAY,
        actor="pytest",
        pool_id=1,
    )
    return order.id


def test_rebate_module_creates_record_directly(seeded_db):
    record = create_rebate(
        seeded_db,
        source_order_id=_order_with_buy(seeded_db),
        rebate_type="BUY",
        amount=Decimal("1000"),
        collected_on=TODAY,
        actor="pytest",
    )

    assert record.rebate_no.endswith("-RB01")


def test_rebate_creates_business_event_and_income_cashflow(seeded_db):
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(
        seeded_db,
        source_order_id=order_id,
        rebate_type="BUY",
        amount=Decimal("1000"),
        collected_on=TODAY,
        actor="pytest",
    )

    event = seeded_db.scalar(
        select(OrderEvent).where(
            OrderEvent.order_id == order_id,
            OrderEvent.event_type == "REBATE",
        )
    )
    assert event is not None
    assert event.source_type == "REBATE"
    assert event.source_id == record.rebate_no
    flow = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT",
        Cashflow.source_id == event.event_no,
    ))
    assert flow is not None
    assert flow.direction == "IN"
    assert flow.category == "REBATE"
    assert flow.amount == Decimal("1000.00")


def test_edit_rebate_time_updates_its_event_and_cashflow_without_changing_creation_time(seeded_db):
    record = create_rebate(seeded_db, source_order_id=_order_with_buy(seeded_db), rebate_type="BUY",
                                   amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    original_created = record.created_at
    when = datetime(2026, 10, 18, 14, 32)
    rebates.update_rebate(seeded_db, record.id, amount=Decimal("120"), collected_at=when, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    assert record.amount == event.amount == flow.amount == Decimal("120.00")
    assert record.collected_on == event.occurred_on == flow.occurred_on == when.date()
    assert event.posted_at == flow.created_at == when
    assert record.created_at == original_created


def test_delete_mistaken_rebate_reverses_income_and_keeps_audit(seeded_db):
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY",
                                   amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    before = pool_balance(seeded_db, flow.pool_id)["cash_balance"]
    rebates.delete_rebate(seeded_db, record.id, actor="pytest")
    reversal = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no))
    assert reversal is not None and reversal.direction == "OUT" and reversal.amount == flow.amount
    assert pool_balance(seeded_db, flow.pool_id)["cash_balance"] == before - Decimal("100.00")
    assert seeded_db.get(RebateRecord, record.id) is not None
    assert rebate_access.list_rebates(seeded_db, source_order_id=order_id) == []
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.action == "REBATE_DELETE", AuditLog.entity_id == record.rebate_no))
    with pytest.raises(Validation, match="已冲销"):
        rebates.delete_rebate(seeded_db, record.id, actor="pytest")
    with pytest.raises(Validation, match="已冲销"):
        rebates.update_rebate(seeded_db, record.id, amount=Decimal("10"), actor="pytest")


def test_rebate_correction_updates_profit_and_report_subtotals(seeded_db):
    from app.operations.reports.profit import order_profit_detail
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.shared.order_amounts import order_cashflow_profit

    order_id = _order_with_sell(seeded_db)
    baseline = order_cashflow_profit(seeded_db, order_id)
    mistaken = create_rebate(seeded_db, source_order_id=order_id, rebate_type="SELL",
                                    amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    create_rebate(seeded_db, source_order_id=order_id, rebate_type="SELL",
                          amount=Decimal("40"), collected_on=TODAY, actor="pytest")
    rebates.delete_rebate(seeded_db, mistaken.id, actor="pytest")
    assert order_cashflow_profit(seeded_db, order_id) == baseline + Decimal("40.00")
    item = next(row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order_id)
    assert item["rebate"] == Decimal("40.00")
    assert item["net_profit"] == baseline + Decimal("40.00")
    assert monthly_pnl_report(seeded_db)["total"]["rebate_income"] == Decimal("40.00")


def test_rebate_correction_rejects_inconsistent_link_without_changing_funds(seeded_db):
    record = create_rebate(seeded_db, source_order_id=_order_with_buy(seeded_db), rebate_type="BUY",
                                   amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow.amount = Decimal("99")
    seeded_db.flush()
    with pytest.raises(Validation, match="不一致"):
        rebates.delete_rebate(seeded_db, record.id, actor="pytest")
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no)) is None


def test_other_historical_reversal_does_not_mark_rebate_as_mistaken(seeded_db):
    from app.finance.cashflow.writes.reverse import reverse_cashflow

    record = create_rebate(seeded_db, source_order_id=_order_with_buy(seeded_db), rebate_type="BUY",
                                   amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    reverse_cashflow(seeded_db, flow.id, reversed_on=TODAY, actor="pytest", reason="历史冲销",
                     allow_rebate_correction=True)
    assert [item.id for item in rebate_access.list_rebates(seeded_db, source_order_id=record.source_order_id)] == [record.id]


def test_rebate_correction_requires_access_to_funds_account(seeded_db):
    record = create_rebate(seeded_db, source_order_id=_order_with_buy(seeded_db), rebate_type="BUY",
                                   amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    order = seeded_db.get(Order, record.source_order_id)
    order.owner_id = 1
    seeded_db.flush()
    user = CurrentUser(id=1, username="restricted", roles=(), permissions=frozenset(),
                       owner_scope="SELF", pool_ids=frozenset())
    with pytest.raises(NotFound):
        rebates.delete_rebate(seeded_db, record.id, actor=user.username, user=user)
    assert len(rebate_access.list_rebates(seeded_db, source_order_id=record.source_order_id)) == 1


def test_rebate_time_and_correction_api(seeded_client, seeded_db, headers):
    record = create_rebate(seeded_db, source_order_id=_order_with_buy(seeded_db), rebate_type="BUY",
                                   amount=Decimal("100"), collected_on=TODAY, actor="pytest")
    seeded_db.commit()
    updated = seeded_client.patch(f"/api/rebates/{record.id}", headers=headers,
                                  json={"amount": "120.00", "collected_at": "2026-10-18T14:32:00", "operator_user_ids": [1]})
    assert updated.status_code == 200, updated.text
    assert updated.json()["collected_at"] == "2026-10-18T14:32:00"
    assert updated.json()["operator_user_ids"] == [1]
    listed = seeded_client.get("/api/rebates", headers=headers, params={"source_order_id": record.source_order_id})
    assert listed.json()[0]["collected_at"] == "2026-10-18T14:32:00"
    detail = seeded_client.get(f"/api/orders/{record.source_order_id}/execution-detail", headers=headers).json()
    assert detail["orders"][0]["rebates"][0]["collected_at"] == listed.json()[0]["collected_at"]
    assert next(row["occurred_at"] for row in detail["detail_view"]["finance_rows"]
                if row["type"] == "返点收入") == listed.json()[0]["collected_at"]
    removed = seeded_client.delete(f"/api/rebates/{record.id}", headers=headers)
    assert removed.status_code == 204, removed.text
    assert seeded_client.get("/api/rebates", headers=headers, params={"source_order_id": record.source_order_id}).json() == []
    assert seeded_client.get(f"/api/rebates/{record.id}", headers=headers).status_code == 404


def test_outflow_cashflow_does_not_create_refund_event(seeded_db):
    """退款已并入普通支出：OUT 资金明细走通用录入，不再产生 REFUND 业务事件。"""
    order_id = _order_with_sell(seeded_db, "DG")
    flow = create_cashflow(
        seeded_db,
        pool_id=2,
        occurred_on=TODAY,
        direction="OUT",
        category="OTHER",
        amount=Decimal("200"),
        actor="pytest",
        order_id=order_id,
        note="客户售后退款（普通支出）",
    )

    assert flow.direction == "OUT"
    assert flow.category == "OTHER"
    # 挂单流水默认落「其他支出」——工作室运营支出只属于工作室账簿，
    # 订单资金明细不得误标（2026-11-18 口径，见 finance/attributes.py）。
    assert flow.accounting_attribute == "OTHER_EXPENSE"
    assert seeded_db.scalar(
        select(OrderEvent.id).where(
            OrderEvent.order_id == order_id,
            OrderEvent.event_type == "REFUND",
        )
    ) is None


# ----------------------------------------------------- 返点类型与订单类型约束
def test_create_rebate_buy_rejects_dg(seeded_db):
    order_id = _order_with_sell(seeded_db)  # DG 订单已 ACTIVE
    with pytest.raises(Validation, match="买号返点只能关联回收、提号订单"):
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY",
            amount=Decimal("1000"),
            collected_on=TODAY, actor="pytest",
        )  # 买号返点仅限 HS/TH，DG 不可


def test_create_rebate_buy_allows_th(seeded_db):
    """TH（提号）订单有 BUY 事件即可登记买号返点（2026-10-28 口径放开）。"""
    order_id = _order_with_buy(seeded_db, order_type="TH")
    record = create_rebate(
        seeded_db, source_order_id=order_id, rebate_type="BUY",
        amount=Decimal("1000"),
        collected_on=TODAY, actor="pytest",
    )
    assert record.rebate_type == "BUY"


def test_create_rebate_sell_allows_created_order_without_sell_event(seeded_db):
    order_id = _order_with_buy(seeded_db)  # HS 订单只有 BUY 事件
    record = create_rebate(
        seeded_db, source_order_id=order_id, rebate_type="SELL",
        amount=Decimal("1000"),
        collected_on=TODAY, actor="pytest",
    )
    assert record.rebate_type == "SELL"


@pytest.mark.parametrize(("dependency", "condition"), [
    ("rebate_type", {"field": "rebate_type", "op": "eq", "values": ["SELL"]}),
    ("amount", {"field": "amount", "op": "filled"}),
])
def test_rebate_conditions_use_real_parent_form_values(seeded_db, seeded_client, headers, dependency, condition):
    order_id = _order_with_buy(seeded_db)
    core = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "INVREBATE", OrderFormField.field_key == dependency,
    ))
    if core is None:
        core = create_order_form_field(seeded_db, order_type_code="INVREBATE", field_key=dependency,
                                       label="依赖字段", actor="pytest")
        core.is_custom = False
        seeded_db.flush()
    create_order_form_field(seeded_db, order_type_code="INVREBATE", field_key="receipt", label="返点凭据",
                            actor="pytest", required_when=condition)
    seeded_db.commit()
    payload = {"source_order_id": order_id, "rebate_type": "SELL", "amount": "30", "collected_on": TODAY.isoformat()}
    response = seeded_client.post("/api/rebates", json=payload, headers={**headers, "Idempotency-Key": "condition-missing"})
    assert response.status_code == 422 and "返点凭据" in response.text
    spoof = seeded_client.post("/api/rebates", json={**payload, "form_extra": {dependency: ""}}, headers={**headers, "Idempotency-Key": "condition-spoof"})
    assert spoof.status_code == 422 and "返点凭据" in spoof.text
    assert seeded_db.scalar(select(RebateRecord).where(RebateRecord.source_order_id == order_id)) is None
    saved = seeded_client.post("/api/rebates", json={**payload, "form_extra": {"receipt": "凭据A"}}, headers={**headers, "Idempotency-Key": "condition-saved"})
    assert saved.status_code == 201, saved.text
    record = seeded_db.scalar(select(RebateRecord).where(RebateRecord.source_order_id == order_id))
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no))
    assert record.form_extra["receipt"] == event.form_extra["receipt"] == flow.form_extra["receipt"] == "凭据A"
    if dependency == "rebate_type":
        untriggered = seeded_client.post("/api/rebates", json={**payload, "rebate_type": "BUY"}, headers={**headers, "Idempotency-Key": "condition-untriggered"})
        assert untriggered.status_code == 201, untriggered.text


def test_create_rebate_sell_allows_hs_with_sell_event(seeded_db):
    """2026-10-28 口径：卖号返点不再限 DG，回收单有 SELL 事件即可。"""
    order_id = _order_with_sell(seeded_db, order_type="HS")
    record = create_rebate(
        seeded_db, source_order_id=order_id, rebate_type="SELL",
        amount=Decimal("1000"),
        collected_on=TODAY, actor="pytest",
    )
    assert record.rebate_type == "SELL"


# ----------------------------------------------------- get_rebate 作用域 (571-586)
def test_get_rebate_no_user(seeded_db):
    record = create_rebate(
        seeded_db, source_order_id=_order_with_buy(seeded_db),
        rebate_type="BUY", amount=Decimal("1000"),
        collected_on=TODAY, actor="pytest",
    )
    assert rebate_access.get_rebate(seeded_db, record.id) is record


def test_get_rebate_scope_hidden(seeded_db):
    record = create_rebate(
        seeded_db, source_order_id=_order_with_buy(seeded_db),
        rebate_type="BUY", amount=Decimal("1000"),
        collected_on=TODAY, actor="pytest",
    )
    with pytest.raises(NotFound):
        rebate_access.get_rebate(seeded_db, record.id, user=_restricted_user())  # 574-585


def test_get_rebate_unknown(seeded_db):
    with pytest.raises(NotFound):
        rebate_access.get_rebate(seeded_db, 999999)  # 571-573


# ----------------------------------------------------- create_rebate 护栏
def test_create_rebate_rejects_cancelled_order(seeded_db):
    order_id = _order_with_buy(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.status = "CANCELLED"
    seeded_db.flush()
    with pytest.raises(Validation, match="不可作为返点来源"):
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY",
            amount=Decimal("1000"), collected_on=TODAY, actor="pytest",
        )


def test_create_rebate_rejects_duplicate_operators(seeded_db):
    order_id = _order_with_buy(seeded_db)
    with pytest.raises(Validation, match="操作人不能重复选择"):
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY",
            amount=Decimal("1000"), collected_on=TODAY, actor="pytest",
            operator_user_ids=[1, 1],
        )


def test_create_rebate_rejects_missing_operator(seeded_db):
    order_id = _order_with_buy(seeded_db)
    with pytest.raises(Validation, match="所选操作人不存在或已停用"):
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY",
            amount=Decimal("1000"), collected_on=TODAY, actor="pytest",
            operator_user_ids=[99999],
        )


def _operator_user(seeded_db, username: str, *, is_active: bool = True) -> User:
    user = User(
        username=username,
        display_name=username.upper(),
        password_hash=hash_password("op-pass-123"),
        role="OPERATOR",
        owner_scope="SELF",
        pool_ids=[],
        team_ids=[],
        is_active=is_active,
    )
    seeded_db.add(user)
    seeded_db.flush()
    return user


def test_create_rebate_rejects_inactive_operator(seeded_db):
    user = _operator_user(seeded_db, "rb-inactive", is_active=False)
    order_id = _order_with_buy(seeded_db)
    with pytest.raises(Validation, match="所选操作人不存在或已停用"):
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY",
            amount=Decimal("1000"), collected_on=TODAY, actor="pytest",
            operator_user_ids=[user.id],
        )


def test_create_rebate_accepts_active_operator(seeded_db):
    user = _operator_user(seeded_db, "rb-active")
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(
        seeded_db, source_order_id=order_id, rebate_type="BUY",
        amount=Decimal("1000"), collected_on=TODAY, actor="pytest",
        operator_user_ids=[user.id],
    )
    assert record.operator_user_ids == [user.id]


# ----------------------------------------------------- update_rebate 编辑同步
def test_update_rebate_syncs_event_and_flow(seeded_db):
    user = _operator_user(seeded_db, "rb-editor")
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(
        seeded_db, source_order_id=order_id, rebate_type="BUY",
        amount=Decimal("800"), collected_on=TODAY, actor="pytest", note="旧备注",
    )
    new_day = date(2026, 10, 20)
    updated = rebates.update_rebate(
        seeded_db, record.id, actor="pytest",
        amount=Decimal("500"), collected_on=new_day, note="新备注",
        operator_user_ids=[user.id], form_extra={"对接渠道": "支付宝"},
    )
    assert updated.amount == Decimal("500")
    assert updated.collected_on == new_day
    assert updated.note == "新备注"
    assert updated.operator_user_ids == [user.id]
    # 事件与资金流水同步：报表同源（三账一致）
    event = seeded_db.scalar(
        select(OrderEvent).where(
            OrderEvent.order_id == order_id, OrderEvent.event_type == "REBATE",
        )
    )
    assert event.amount == Decimal("500")
    assert event.occurred_on == new_day
    assert event.note == "新备注"
    assert event.operator_user_ids == [user.id]
    assert event.form_extra["rebate_type"] == "BUY"
    assert event.form_extra["对接渠道"] == "支付宝"
    flow = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT",
        Cashflow.source_id == event.event_no,
    ))
    assert flow.amount == Decimal("500.00")
    assert flow.occurred_on == new_day
    assert flow.operator_user_ids == [user.id]
    assert flow.form_extra["对接渠道"] == "支付宝"


@pytest.mark.parametrize("corrupt", ["event_amount", "flow_amount", "flow_category", "missing_link_and_amount", "missing_link_and_category"])
def test_rebate_inconsistent_direct_link_blocks_profit_until_repaired(seeded_db, corrupt):
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="100", collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    if corrupt == "event_amount":
        event.amount = Decimal("200")
    elif corrupt == "flow_amount":
        flow.amount = Decimal("200")
    elif corrupt == "flow_category":
        flow.category = "OTHER"
    elif corrupt == "missing_link_and_amount":
        event.source_id = None
        flow.amount = Decimal("200")
    else:
        event.source_id = None
        flow.category = "OTHER"
    seeded_db.flush()
    with pytest.raises(Validation, match="返点关联异常"):
        order_amounts(seeded_db, order_id)


def test_incomplete_rebate_audit_is_read_once_before_rejecting(seeded_db):
    from sqlalchemy import event as sql_event
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="100", collected_on=TODAY, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    action.source_id = None
    flow.category = "OTHER"
    seeded_db.flush()
    audit_queries = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if "FROM audit_logs" in statement:
            audit_queries.append(statement)
    sql_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        with pytest.raises(Validation, match="返点关联异常"):
            order_amounts(seeded_db, order_id)
    finally:
        sql_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert len(audit_queries) == 1


def test_audit_with_flow_number_but_missing_event_number_blocks_duplicate_income(seeded_db):
    from app.domain.foundation import AuditLog
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="100", collected_on=TODAY, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REBATE_CREATE", AuditLog.entity_id == record.rebate_no))
    action.source_id = None
    audit.after_json = {"flow_no": flow.flow_no}
    seeded_db.flush()
    with pytest.raises(Validation, match="返点关联异常"):
        order_amounts(seeded_db, order_id)


def test_update_rebate_restores_missing_event_link_from_creation_audit(seeded_db):
    """创建审计能明确定位原事件和流水时，修复回指后同步编辑。"""
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(
        seeded_db, source_order_id=order_id, rebate_type="BUY",
        amount=Decimal("800"), collected_on=TODAY, actor="pytest",
    )
    event = seeded_db.scalar(
        select(OrderEvent).where(
            OrderEvent.order_id == order_id, OrderEvent.event_type == "REBATE",
        )
    )
    event.source_id = None  # 拆掉 source_id 回指
    seeded_db.flush()
    from app.shared.order_amounts import order_amounts
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("-200")
    updated = rebates.update_rebate(
        seeded_db, record.id, actor="pytest", amount=Decimal("300"),
    )
    assert updated.amount == Decimal("300")
    assert event.source_id == record.rebate_no
    assert event.amount == Decimal("300")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    assert flow.amount == Decimal("300")


def test_update_rebate_restores_missing_flow_link_from_creation_audit(seeded_db):
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY",
                                   amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow.source_id = None
    seeded_db.flush()
    rebates.update_rebate(seeded_db, record.id, actor="pytest", amount=Decimal("300"))
    assert flow.source_id == event.event_no
    assert flow.amount == Decimal("300")


def test_update_rebate_restores_missing_event_source_type(seeded_db):
    from app.domain.foundation import AuditLog
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY",
                                   amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == record.rebate_no))
    event.source_type = None
    seeded_db.flush()
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("-200")
    rebates.update_rebate(seeded_db, record.id, actor="pytest", amount=Decimal("300"))
    assert event.source_type == "REBATE"
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REBATE_UPDATE", AuditLog.entity_id == record.rebate_no).order_by(AuditLog.id.desc()))
    assert audit.before_json["event_source_type"] is None and audit.after_json["repaired_link"] is True


def test_rebate_edit_rejects_missing_links_without_proof(seeded_db):
    from app.domain.foundation import AuditLog
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY",
                                   amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == record.rebate_no))
    event.source_id = None
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REBATE_CREATE", AuditLog.entity_id == record.rebate_no))
    seeded_db.delete(audit)  # 模拟没有创建审计的历史数据，仅在隔离测试库操作。
    seeded_db.flush()
    with pytest.raises(Validation, match="关联"):
        rebates.update_rebate(seeded_db, record.id, actor="pytest", amount=Decimal("300"))
    assert record.amount == Decimal("800") and event.source_id is None
    with pytest.raises(Validation, match="返点.*关联"):
        order_amounts(seeded_db, order_id)


def test_rebate_edit_rejects_audit_link_pointing_to_another_rebate(seeded_db):
    from app.domain.foundation import AuditLog
    order_id = _order_with_buy(seeded_db)
    first = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    second = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    first_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == first.rebate_no))
    second_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == second.rebate_no))
    second_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == second_event.event_no))
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REBATE_CREATE", AuditLog.entity_id == first.rebate_no))
    audit.after_json = {**audit.after_json, "event_no": second_event.event_no, "flow_no": second_flow.flow_no}
    first_event.source_id = None
    seeded_db.flush()
    with pytest.raises(Validation, match="关联"):
        rebates.update_rebate(seeded_db, first.id, actor="pytest", amount=Decimal("300"))
    assert second_event.source_id == second.rebate_no and second_flow.amount == Decimal("800")


def test_rebate_event_without_flow_keeps_income_and_blocks_edit(seeded_db):
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    record = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == record.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    seeded_db.delete(flow)  # 仅在隔离测试库模拟缺失流水。
    seeded_db.flush()
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("-200")
    with pytest.raises(Validation, match="关联流水缺失"):
        rebates.update_rebate(seeded_db, record.id, actor="pytest", amount=Decimal("300"))
    assert record.amount == Decimal("800")


def test_standalone_rebate_does_not_conflict_with_other_proven_rebate(seeded_db):
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount=Decimal("800"), collected_on=TODAY, actor="pytest")
    seeded_db.add(RebateRecord(rebate_no="HS0001-RB99", source_order_id=order_id, rebate_type="BUY", amount=Decimal("200"), collected_on=TODAY, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("0")


def test_standalone_rebate_does_not_reread_its_missing_audit(seeded_db):
    from sqlalchemy import event as sql_event
    from app.shared.order_amounts import order_amounts
    order_id = _order_with_buy(seeded_db)
    seeded_db.add(RebateRecord(rebate_no="HS0001-RB99", source_order_id=order_id, rebate_type="BUY", amount=Decimal("200"), collected_on=TODAY, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    audit_queries = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if "FROM audit_logs" in statement:
            audit_queries.append(statement)
    sql_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("-800")
    finally:
        sql_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert len(audit_queries) == 1


def test_other_month_audited_rebate_does_not_make_standalone_rebate_ambiguous(seeded_db):
    from app.shared.order_amounts import order_profit_flow_by_order
    order_id = _order_with_buy(seeded_db)
    seeded_db.add(RebateRecord(rebate_no="HS0001-RB99", source_order_id=order_id, rebate_type="BUY", amount=Decimal("200"), collected_on=TODAY, created_by="pytest", updated_by="pytest"))
    other = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="100", collected_on=date(2026, 11, 1), actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == other.rebate_no))
    action.source_id = None
    seeded_db.flush()
    totals = order_profit_flow_by_order(seeded_db, order_ids=[order_id], from_date=date(2026, 10, 1), to_date=date(2026, 10, 31))
    assert totals[order_id] == (Decimal("200"), Decimal("0"))


def test_rebate_without_idempotency_key_is_rejected(seeded_db, seeded_client, headers):
    order_id = _order_with_buy(seeded_db)
    seeded_db.commit()
    payload = {"source_order_id": order_id, "rebate_type": "SELL", "amount": "30", "collected_on": TODAY.isoformat()}
    response = seeded_client.post("/api/rebates", json=payload, headers=headers)
    assert response.status_code == 422
    assert seeded_db.scalar(select(RebateRecord).where(RebateRecord.source_order_id == order_id)) is None


def test_rebate_retry_with_same_key_returns_original_record(seeded_db, seeded_client, headers):
    order_id = _order_with_buy(seeded_db)
    seeded_db.commit()
    payload = {"source_order_id": order_id, "rebate_type": "SELL", "amount": "30", "collected_on": TODAY.isoformat()}
    request_headers = {**headers, "Idempotency-Key": "rebate-retry-test"}
    first = seeded_client.post("/api/rebates", json=payload, headers=request_headers)
    second = seeded_client.post("/api/rebates", json=payload, headers=request_headers)
    assert first.status_code == second.status_code == 201
    assert first.json()["id"] == second.json()["id"]
    assert len(seeded_db.scalars(select(RebateRecord).where(RebateRecord.source_order_id == order_id)).all()) == 1
