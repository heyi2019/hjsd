"""INVENTORY-02 无流水取消后的库存回收规则。

判定依据是「有无已登记（过账）资金事件」：无事件时账号状态从未因本单改变过，
取消会使与本单一对一绑定的账号退出库存。
"""
from __future__ import annotations

from uuid import uuid4

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import delete, select

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.enums import AccountStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.domain.notifications import Notification
from app.domain.users import User
from app.business.shared.cancellation.cancellation_model import cancel_order
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.orders.querying.queries import list_orders
from app.business.orders.querying.query_summaries import order_status_counts
from app.business.inventory import inventory as inventory_service

D = date(2026, 11, 1)


def _snapshot(game_account: str) -> dict[str, str]:
    return {"game_account": game_account, "game_type": "王者荣耀"}


def _inventory_ids(session) -> set[int]:
    return {row.id for row in inventory_service.list_accounts(session, inventory_status="IN_STOCK")}


def test_dg_sale_refund_returns_inventory_and_resale_uses_latest_event(seeded_client, seeded_db, headers):
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest", account_snapshot=_snapshot("dg-refund-resale"))
    sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 11, 2), actor="pytest")
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "150", "occurred_on": "2026-11-02", "offset_event_id": sell.id,
        "pool_id": sell.pool_id, "reason": "售出退款回库", "finalize_sale_cancel": True,
    })
    assert response.status_code == 201, response.text
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    seeded_db.refresh(account)
    assert order.status == "ACTIVE"
    assert account.status == "WAITING"
    assert inventory_service.inventory_ledger(seeded_db, keyword="dg-refund-resale")["total"] == 1
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    second, flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("300"),
                              occurred_on=date(2026, 11, 2), actor="pytest")
    # 模拟早期存量数据的倒序日期。新登记不得早于回库，读取历史单仍按登记顺序确定最后售出。
    second.occurred_on = flow.occurred_on = date(2026, 11, 1)
    seeded_db.flush()
    listed = seeded_client.get("/api/orders", headers=headers, params={"keyword": order.order_no}).json()["items"][0]
    assert Decimal(str(listed["sale_amount"])) == Decimal("300")
    assert listed["sale_at"].startswith("2026-11-01")
    assert listed["consignment_profit_recognition_date"] == "2026-11-01"
    assert seeded_client.get("/api/orders", headers=headers, params={"keyword": "300"}).json()["total"] == 1
    assert seeded_client.get("/api/orders", headers=headers, params={"keyword": "200"}).json()["total"] == 0
    report = next(row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id)
    assert report["sale_date"] == "2026-11-01"
    assert report["net_profit"] == Decimal("350")
    late_refund = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "50", "occurred_on": "2026-11-03", "offset_event_id": sell.id,
        "pool_id": sell.pool_id, "reason": "补退原售出余款",
    })
    assert late_refund.status_code == 201, late_refund.text
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    assert (order.status, account.status) == ("COMPLETED", "SOLD")


def test_dg_multiple_sale_cancellations_settle_only_after_system_offsale(seeded_client, seeded_db, headers):
    from app.business.orders.event_processing.consignment import platform_unlist_consignment, register_consignment
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.rebates.rebate_create import create_rebate
    from app.operations.data_center import data_center_summary
    from app.operations.reports.business_pnl import business_pnl_report
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.operations.reports.profit import order_profit_detail

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest",
                         account_snapshot=_snapshot("dg-multiple-sale-offsale"))
    listing, _ = register_consignment(seeded_db, order.id, occurred_on=date(2026, 11, 1), actor="pytest",
                                     form_extra={"consignment_platforms": ["测试平台"]})
    first, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1600", occurred_on=date(2026, 11, 1), actor="pytest")
    create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="100",
                  collected_on=date(2026, 11, 1), actor="pytest")
    create_cashflow(seeded_db, order_id=order.id, pool_id=first.pool_id, occurred_on=date(2026, 11, 1), actor="pytest",
                    direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="20")
    seeded_db.commit()

    def refund(sale, amount, when, *, finalize):
        return seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "CANCEL", "amount": amount, "occurred_on": when, "offset_event_id": sale.id,
                  "pool_id": sale.pool_id, "reason": "取消售出", "finalize_sale_cancel": finalize})

    first_cancel = refund(first, "600", "2026-11-02", finalize=True)
    assert first_cancel.status_code == 201, first_cancel.text
    assert order_profit_detail(seeded_db)["items"] == []
    second, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1200", occurred_on=date(2026, 12, 1), actor="pytest")
    seeded_db.commit()
    late_refund = refund(first, "100", "2026-12-02", finalize=False)
    assert late_refund.status_code == 201, late_refund.text
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    seeded_db.refresh(account)
    assert (order.status, account.status) == ("COMPLETED", "SOLD")
    december = order_profit_detail(seeded_db, from_date=date(2026, 12, 1), to_date=date(2026, 12, 31))
    assert [(row["order_id"], row["net_profit"]) for row in december["items"]] == [(order.id, Decimal("2180"))]

    second_cancel = refund(second, "400", "2026-12-03", finalize=True)
    assert second_cancel.status_code == 201, second_cancel.text
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    assert (order.status, account.status, account.inventory_status) == ("ACTIVE", "WAITING", "IN_STOCK")
    platform_unlist_consignment(seeded_db, order.id, occurred_on=date(2026, 12, 4), actor="pytest",
        form_extra={"platform_unlist_scope": "PLATFORM", "consignment_event_id": listing.id,
                    "consignment_platforms": ["测试平台"]})
    seeded_db.commit()
    assert order_profit_detail(seeded_db)["items"] == []
    flows_before = seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                                     .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all()
    offsale = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "结束代挂", "occurred_on": "2027-01-03", "unlisted_at": "2027-01-03T12:00"})
    assert offsale.status_code == 200, offsale.text
    seeded_db.refresh(order)
    seeded_db.refresh(account)
    assert (order.status, account.status, account.inventory_status) == ("CANCELLED", "VOID", "OUT_OF_STOCK")
    assert seeded_db.execute(select(Cashflow.id, Cashflow.direction, Cashflow.amount)
                             .where(Cashflow.order_id == order.id).order_by(Cashflow.id)).all() == flows_before
    assert order_profit_detail(seeded_db, from_date=date(2026, 12, 1), to_date=date(2026, 12, 31))["items"] == []
    january = order_profit_detail(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))
    assert [(row["order_id"], row["income"], row["cost"], row["net_profit"]) for row in january["items"]] == [
        (order.id, Decimal("2900"), Decimal("1120"), Decimal("1780"))
    ]
    assert business_pnl_report(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))["total"]["main_profit"] == Decimal("1780")
    assert monthly_pnl_report(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))["total"]["operating_profit"] == Decimal("1780")
    assert data_center_summary(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))["account_sale_profit"] == Decimal("1780")

    for direction, attribute, amount in [("IN", "OTHER_INCOME", "50"), ("OUT", "OTHER_EXPENSE", "80")]:
        later_flow = seeded_client.post(f"/api/orders/{order.id}/cashflows",
            headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"pool_id": first.pool_id, "occurred_on": "2027-02-01", "direction": direction,
                  "accounting_attribute": attribute, "category": "OTHER", "amount": amount, "note": "后续收支"})
        assert later_flow.status_code == 201, later_flow.text
    january = order_profit_detail(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))
    assert [(row["income"], row["cost"], row["net_profit"]) for row in january["items"]] == [
        (Decimal("2950"), Decimal("1200"), Decimal("1750"))
    ]
    assert business_pnl_report(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))["total"]["main_profit"] == Decimal("1750")
    assert monthly_pnl_report(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))["total"]["operating_profit"] == Decimal("1750")
    assert data_center_summary(seeded_db, from_date=date(2027, 1, 3), to_date=date(2027, 1, 3))["account_sale_profit"] == Decimal("1750")
    assert order_profit_detail(seeded_db, from_date=date(2027, 2, 1), to_date=date(2027, 2, 28))["items"] == []
    ledger = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers)
    assert ledger.status_code == 200, ledger.text
    assert Decimal(ledger.json()["items"][0]["profit_base"]) == Decimal("1750")
    assert ledger.json()["items"][0]["consignment_profit_recognition_date"] == "2027-01-03"


@pytest.fixture
def cancellation_profit_rule(seeded_db):
    """在隔离测试库中固定本组测试所需的售出日期与公司分润规则。"""
    seeded_db.execute(delete(ProfitAllocationRule))
    rule = ProfitAllocationRule(
        rule_type="profit_allocation_rule_02",
        starts_on=date(2026, 10, 1),
        ends_on=date(2026, 12, 31),
        profit_rate=Decimal("40.00"),
        loss_rate=Decimal("50.00"),
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(rule)
    seeded_db.flush()
    return rule


def test_cancel_voids_inline_stock_and_allows_repurchase(seeded_db):
    """内联建库的回收单无流水取消后，账号退出库存，不再可被误卖。"""
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=D,
        actor="pytest",
        account_snapshot=_snapshot("cancel-inline-hs"),
    )
    account = seeded_db.get(Account, order.account_id)
    assert account is not None
    assert (account.status, account.inventory_status) == ("WAITING", "IN_STOCK")
    assert account.id in _inventory_ids(seeded_db)

    cancel_order(seeded_db, order.id, actor="pytest", reason="客户撤单")
    seeded_db.refresh(account)

    assert account.status == AccountStatus.VOID.value
    assert account.inventory_status == "OUT_OF_STOCK"
    assert account.id not in _inventory_ids(seeded_db)
    # 历史行保留：建单判重排除 VOID 历史账号。
    assert account.id in {row.id for row in inventory_service.list_accounts(seeded_db)}

    second = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=D,
        actor="pytest",
        account_snapshot=_snapshot("cancel-inline-hs"),
    )

    assert second.account_id != account.id
    reborn = seeded_db.get(Account, second.account_id)
    assert (reborn.status, reborn.inventory_status) == ("WAITING", "IN_STOCK")
    # 只有新账号在库，被取消那张保持 VOID，不会出现两条在库记录。
    assert _inventory_ids(seeded_db) == {reborn.id}


def test_plain_cancel_with_posted_event_is_blocked_and_account_untouched(seeded_db):
    """有已登记事件时仍拦下要求先冲销，且不擅自改账号状态。"""
    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=D,
        actor="pytest",
        account_snapshot=_snapshot("cancel-with-event"),
    )
    account = seeded_db.get(Account, order.account_id)
    post_event(
        seeded_db,
        order.id,
        pool_id=1, event_type="BUY",
        amount=Decimal("100"),
        occurred_on=D,
        actor="pytest",
    )
    before = (account.status, account.inventory_status)

    with pytest.raises(Validation, match="登记事件"):
        cancel_order(seeded_db, order.id, actor="pytest", reason="不能直接取消")

    seeded_db.refresh(account)
    assert (account.status, account.inventory_status) == before


def test_dg_platform_offsale_keeps_account_in_stock(seeded_db):
    """代挂「平台下架」只终止本系统订单，账号仍在平台挂出，不退出库存。"""
    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.data_center import data_center_summary
    from app.finance.overview.finance_overview import finance_overview_summary
    from app.core.security import DEV_USERS

    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="DG",
        trade_date=D,
        actor="pytest",
        account_snapshot=_snapshot("dg-platform-offsale"),
    )
    account = seeded_db.get(Account, order.account_id)

    create_cashflow(seeded_db, order_id=order.id, pool_id=1, occurred_on=D, actor="pytest",
                    direction="OUT", category="OTHER", accounting_attribute="OTHER_EXPENSE", amount="25.50")
    cancel_order(
        seeded_db,
        order.id,
        actor="pytest",
        reason="平台下架",
        form_extra_scope="INVOID",
        form_extra={"platform_unlist_scope": "PLATFORM"},
    )
    seeded_db.refresh(account)

    assert account.status == AccountStatus.WAITING.value
    assert account.inventory_status == "IN_STOCK"
    ledger = inventory_service.inventory_ledger(seeded_db, keyword=account.game_account)
    assert ledger["total"] == 0
    assert ledger["stats"]["in_transit_cost"] == Decimal("25.50")
    assert data_center_summary(seeded_db)["in_transit_cost"] == Decimal("25.50")
    assert finance_overview_summary(seeded_db, user=DEV_USERS["admin"])["in_transit_cost"] == Decimal("25.50")
    assert inventory_service.inventory_ledger(seeded_db, inventory_type="PICKUP")["stats"]["in_transit_cost"] == 0


@pytest.mark.parametrize("order_type", ["HS", "TH"])
def test_cancel_completed_sale_returns_account_to_inventory(seeded_db, order_type, cancellation_profit_rule):
    from app.business.profit_allocation.write import set_allocations
    from app.operations.reports.commission import commission_reconciliation

    snapshot = {**_snapshot(f"cancel-sale-{order_type}"), "bound_phone": "13700000001"}
    order = create_order(seeded_db, order_type=order_type, trade_date=D, actor="pytest", account_snapshot=snapshot, form_extra={"business_responsible_ids": [1], "intermediary_platform": "买号平台"})
    assert order.form_extra["bound_phone"] == "13700000001"
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=D, actor="pytest")
    sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=D, actor="pytest", bound_phone="13900000002", form_extra_context={"intermediary_platform": "第一次售出平台", "delivery_responsible_ids": [1]})
    assert order.form_extra["sell_intermediary_platform"] == "第一次售出平台"
    first_delivery, _ = post_event(
        seeded_db, order.id, event_type="DELIVER", delivery_direction="SELL",
        occurred_on=D, actor="pytest", note="第一次交付凭证", bound_phone="13900000002",
    )
    with pytest.raises(Validation, match="已经登记过卖号交付"):
        post_event(seeded_db, order.id, event_type="DELIVER", delivery_direction="SELL", occurred_on=D, actor="pytest", note="重复交付")
    post_event(seeded_db, order.id, event_type="CANCEL", amount=Decimal("200"), occurred_on=D, actor="pytest", offset_event_id=sell.id, pool_id=sell.pool_id, reason="取消售出")
    account = seeded_db.get(Account, order.account_id)
    assert account.status == AccountStatus.WAITING.value
    assert account.inventory_status == "IN_STOCK"
    assert account.id in _inventory_ids(seeded_db)
    assert order.status == "ACTIVE"
    resold, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("220"), occurred_on=date(2026, 11, 2), actor="pytest")
    assert resold.event_type == "SELL"
    assert order.form_extra["intermediary_platform"] == "买号平台"
    assert order.form_extra["bound_phone"] == "13700000001"
    assert order.form_extra["sell_intermediary_platform"] is None
    assert order.form_extra["sell_delivery_responsible_ids"] is None
    second_delivery, flow = post_event(
        seeded_db, order.id, event_type="DELIVER", delivery_direction="SELL",
        occurred_on=resold.occurred_on, actor="pytest", note="再次售出的交付凭证", bound_phone="13900000003",
    )
    assert flow is None
    assert first_delivery.id < resold.id < second_delivery.id
    assert first_delivery.form_extra["bound_phone"] == "13900000002"
    assert second_delivery.form_extra["bound_phone"] == "13900000003"
    assert order.form_extra["bound_phone"] == "13700000001"
    assert order.form_extra["sell_bound_phone"] == "13900000003"
    with pytest.raises(Validation, match="已经登记过卖号交付"):
        post_event(seeded_db, order.id, event_type="DELIVER", delivery_direction="SELL", occurred_on=resold.occurred_on, actor="pytest", note="再次重复交付")
    allocations = set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    assert order.profit_rule_id == cancellation_profit_rule.id
    assert {row["user_id"]: row["allocation_rate"] for row in allocations} == {1: "60.00", None: "40.00"}
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order.id)
    assert {row["user_id"]: row["profit_base"] for row in group["orders"]} == {1: Decimal("72.00"), None: Decimal("48.00")}
    assert group["outbound_date"] == date(2026, 11, 2)
    assert group["orders"][0]["outbound_date"] == date(2026, 11, 2)


@pytest.mark.parametrize("order_type", ["HS", "TH"])
def test_cancel_sale_with_partial_refund_returns_inventory(seeded_client, seeded_db, headers, order_type, cancellation_profit_rule):
    from app.business.profit_allocation.write import set_allocations
    from app.operations.reports.commission import commission_reconciliation
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest", account_snapshot=_snapshot(f"partial-sale-{order_type}"))
    operators = list(seeded_db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id).limit(2)))
    operator, previous_operator = operators
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=D, actor="pytest")
    sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=D, actor="pytest", operator_user_ids=[previous_operator.id])
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"event_type": "CANCEL", "amount": "150", "occurred_on": "2026-11-01", "offset_event_id": sell.id, "pool_id": sell.pool_id, "reason": "取消售出", "finalize_sale_cancel": True})
    assert response.status_code == 201, response.text
    seeded_db.flush()
    pending = seeded_db.scalar(select(Notification).where(Notification.recipient_user_id == previous_operator.id, Notification.notification_type == "PROFIT_PENDING", Notification.entity_id == order.order_no))
    assert pending.read_at is None
    assert seeded_db.get(Account, order.account_id).status == "WAITING"
    assert order.status == "ACTIVE"
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == -50
    resold, flow = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("220"),
                              occurred_on=D, actor="pytest", operator_user_ids=[operator.id])
    # 保留历史倒签单的读取与分润断言，当前售出接口已禁止生成这类数据。
    resold.occurred_on = flow.occurred_on = date(2026, 10, 31)
    seeded_db.flush()
    assert resold.event_type == "SELL"
    response = seeded_client.get("/api/orders", headers=headers, params={"keyword": order.order_no})
    assert response.status_code == 200, response.text
    item = next(item for item in response.json()["items"] if item["id"] == order.id)
    assert Decimal(str(item["sale_amount"])) == Decimal("220")
    assert item["sale_at"].startswith("2026-10-31")
    assert item["sale_operator"] == (operator.display_name or operator.username)
    assert Decimal(str(item["profit_base"])) == Decimal("170")
    for selected, expected_total in ((operator, 1), (previous_operator, 0)):
        filtered = seeded_client.get("/api/orders", headers=headers, params={"keyword": order.order_no, "sale_operator_ids": selected.id})
        assert filtered.status_code == 200, filtered.text
        assert filtered.json()["total"] == expected_total
        assert len(filtered.json()["items"]) == expected_total
        personal_user = CurrentUser.build(id=selected.id, username=selected.username, roles=["OPERATOR"], owner_scope="ALL")
        personal = list_orders(seeded_db, keyword=order.order_no, user=personal_user, mine=True).orders
        assert len(personal) == expected_total
        assert sum(order_status_counts(seeded_db, user=personal_user, mine=True, trade_date_from=D, trade_date_to=D).values()) == expected_total

    old_refund = {"event_type": "CANCEL", "amount": "50", "occurred_on": "2026-11-01", "offset_event_id": sell.id, "pool_id": sell.pool_id, "reason": "补退首次售出余款"}
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={**old_refund, "finalize_sale_cancel": True})
    assert response.status_code == 422, response.text
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json=old_refund)
    assert response.status_code == 201, response.text
    seeded_db.refresh(order)
    account = seeded_db.get(Account, order.account_id)
    seeded_db.refresh(account)
    assert order.status == "COMPLETED"
    assert (account.status, account.inventory_status) == ("SOLD", "OUT_OF_STOCK")
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == 120
    current_pending = seeded_db.scalar(select(Notification).where(Notification.recipient_user_id == operator.id, Notification.notification_type == "PROFIT_PENDING", Notification.entity_id == order.order_no))
    assert current_pending.read_at is None
    allocations = set_allocations(seeded_db, order.id, items=[{"user_id": operator.id, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    assert order.profit_rule_id == cancellation_profit_rule.id
    assert {row["user_id"]: row["allocation_rate"] for row in allocations} == {operator.id: "60.00", None: "40.00"}
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order.id)
    assert {row["user_id"]: row["profit_base"] for row in group["orders"]} == {operator.id: Decimal("72.00"), None: Decimal("48.00")}
    assert group["outbound_date"] == date(2026, 10, 31)


def test_partial_sale_refund_resale_profit_counts_cost_once_and_last_sale_month(seeded_client, seeded_db, headers):
    from app.operations.reports.profit import order_profit_detail
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest", account_snapshot=_snapshot("resale-profit-month"))
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=D, actor="pytest")
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=D, actor="pytest")
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "50", "occurred_on": "2026-11-02", "offset_event_id": sale.id,
        "pool_id": sale.pool_id, "reason": "售出退款回库", "finalize_sale_cancel": True,
    })
    assert response.status_code == 201, response.text
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    resale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("300"), occurred_on=date(2026, 12, 1), actor="pytest")
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("350")
    assert not [row for row in order_profit_detail(seeded_db, from_date=D, to_date=date(2026, 11, 30))["items"] if row["order_id"] == order.id]
    item = next(row for row in order_profit_detail(seeded_db, from_date=date(2026, 12, 1))["items"] if row["order_id"] == order.id)
    assert item["net_profit"] == Decimal("350")
    december = monthly_pnl_report(seeded_db, from_date=date(2026, 12, 1), to_date=date(2026, 12, 31))
    assert december["total"]["operating_profit"] == Decimal("350")
    account = seeded_db.get(Account, order.account_id)
    account.cost_amount = Decimal("120")
    seeded_db.flush()
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("350")
    account.cost_amount = Decimal("100")
    seeded_db.flush()
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "60", "occurred_on": "2026-12-02", "offset_event_id": resale.id,
        "pool_id": resale.pool_id, "reason": "再次退款回库", "finalize_sale_cancel": True,
    })
    assert response.status_code == 201, response.text
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("400"), occurred_on=date(2026, 12, 10), actor="pytest")
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("690")
    order.account_id = None
    seeded_db.flush()
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == Decimal("690")


@pytest.mark.parametrize("order_type", ["HS", "TH"])
def test_cancelled_sale_resold_on_installment_excludes_old_allocation_until_settled(seeded_client, seeded_db, headers, order_type, cancellation_profit_rule):
    from integration.shared.installment_service_data import _contract
    from app.business.installments.repayments.pay import pay
    from app.business.profit_allocation.write import set_allocations
    from app.operations.reports.commission import commission_reconciliation, personal_commission_total
    from app.core.security import CurrentUser
    from app.shared.orders.profit_allocation import order_allocation_block_reason

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest", account_snapshot=_snapshot(f"resale-unsettled-{order_type}"))
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=D, actor="pytest")
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=D, actor="pytest")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    assert commission_reconciliation(seeded_db, order_id=order.id)["order_groups"]
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "50", "occurred_on": D.isoformat(), "offset_event_id": sale.id,
        "pool_id": sale.pool_id, "reason": "售出退款回库", "finalize_sale_cancel": True,
    })
    assert response.status_code == 201, response.text
    assert not commission_reconciliation(seeded_db, order_id=order.id)["order_groups"]
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("300"), occurred_on=D, actor="pytest")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="300", down_payment="50", periods=1, per_period="250")
    pay(seeded_db, contract.id, pool_id=1, amount=Decimal("50"), paid_on=D, period_no=0, actor="pytest")
    assert order_allocation_block_reason(seeded_db, order) is not None
    assert not commission_reconciliation(seeded_db, order_id=order.id)["order_groups"]
    person = CurrentUser.build(id=1, username="pytest", roles=["OPERATOR"], owner_scope="ALL")
    assert personal_commission_total(seeded_db, user=person) == Decimal("0")
    export = seeded_client.get("/api/reports/commission/export.csv", params={"all_people": "true"}, headers=headers)
    assert export.status_code == 200 and order.order_no not in export.text
    pay(seeded_db, contract.id, pool_id=1, amount=Decimal("250"), paid_on=D, period_no=1, actor="pytest")
    assert order_allocation_block_reason(seeded_db, order) is None
    group, = commission_reconciliation(seeded_db, order_id=order.id)["order_groups"]
    assert group["profit_base"] == Decimal("350")
    assert personal_commission_total(seeded_db, user=person) == Decimal("210")
    export = seeded_client.get("/api/reports/commission/export.csv", params={"all_people": "true"}, headers=headers)
    assert export.status_code == 200 and order.order_no in export.text


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_sale_cancel_without_refund_returns_stock_and_preserves_sale_receipt(seeded_client, seeded_db, headers, order_type):
    from app.operations.reports.profit import order_profit_detail
    from app.shared.orders.order_amounts import order_cashflow_profit_by_order
    from app.domain.trade_models.cashflow import Cashflow

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=D, actor="pytest", account_snapshot=_snapshot(f"zero-sale-refund-{order_type}"))
    if order_type != "DG":
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=D, actor="pytest")
    sale, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=D, actor="pytest")
    original_flows = list(seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)))
    rejected = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "event_type": "CANCEL", "amount": "0", "occurred_on": D.isoformat(), "offset_event_id": sale.id,
        "reason": "无效零金额事件",
    })
    assert rejected.status_code == 422, rejected.text
    assert order.status == "COMPLETED"
    payload = {
        "event_type": "CANCEL", "amount": "0", "occurred_on": D.isoformat(), "offset_event_id": sale.id,
        "reason": "客户不退款", "finalize_sale_cancel": True,
    }
    key = uuid4().hex
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": key}, json=payload)
    assert response.status_code == 201, response.text
    replay = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": key}, json=payload)
    assert replay.status_code == 201 and replay.json()["event"]["id"] == response.json()["event"]["id"]
    duplicate = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert duplicate.status_code == 422
    assert Decimal(response.json()["event"]["amount"]) == 0
    assert list(seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id))) == original_flows
    assert order.status == "ACTIVE"
    assert seeded_db.get(Account, order.account_id).status == "WAITING"
    assert not [row for row in order_profit_detail(seeded_db)["items"] if row["order_id"] == order.id]
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("300"), occurred_on=D, actor="pytest")
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order.id])[order.id] == (Decimal("500") if order_type == "DG" else Decimal("400"))
