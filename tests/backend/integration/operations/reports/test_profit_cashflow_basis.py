"""PROFIT-02 分润基数 = 该订单所有收入 − 所有支出（2026-11-05 用户裁决）。

关键守卫：利润不再由 SELL/BUY/COST 事件推导。资金走向只有收入 / 支出两种，
返点按有效收入流水核算；未收分期款的坏账只保留为应收记录，不重复扣减利润；
且与订单详情「资金明细」同源——页面上多一笔独立收支，分润基数立刻跟着变。
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest

from app.core.errors import Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import (
    InstallmentContractType,
    InstallmentDispositionAction,
    InstallmentStatus,
    RebateType,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentDisposition
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.shared.orders.order_amounts import (
    event_totals,
    order_amounts,
    order_cashflow_profit_by_order,
    order_profit_flow_by_order,
)
from app.operations._shared import cashflow_totals_by_order
from app.business.orders.router_outputs.list_payload import order_list_payload
from app.business.profit_allocation import write as policy_allocations
from app.operations.reports.profit import order_profit_detail
from app.operations.reports.monthly_pnl import monthly_pnl_report
from app.operations.reports.commission import commission_reconciliation
from app.operations.reports.business_pnl import business_pnl_report
from app.business.inventory.account_create import create_account
from sqlalchemy import event, select

D = date(2026, 10, 17)


def _order_with_events(seeded_db, *, buy: str = "1000", sell: str = "1500", sale_date: date = D) -> int:
    account = create_account(
        seeded_db,
        game_account=f"cashbasis-{buy}-{sell}-{uuid4().hex[:6]}",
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
        occurred_on=sale_date, actor="pytest", pool_id=1,
    )
    return order.id


def _add_flow(seeded_db, order_id: int, direction: str, amount: str) -> None:
    """造一笔与业务事件无关的独立资金流水，只有资金明细口径才会把它算进去。"""
    seeded_db.add(
        Cashflow(
            flow_no=f"CF-PROFIT-{uuid4().hex[:10]}",
            pool_id=1,
            occurred_on=D,
            direction=direction,
            category="OTHER",
            amount=to_money(amount),
            order_id=order_id,
            created_by="pytest",
            updated_by="pytest",
        )
    )
    seeded_db.flush()


def _add_rebate(seeded_db, order_id: int, amount: str) -> None:
    from app.finance.rebates.rebate_create import create_rebate
    create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="SELL",
                  amount=Decimal(amount), collected_on=D, actor="pytest")


def _add_unposted_rebate(seeded_db, order_id: int, amount: str) -> None:
    seeded_db.add(
        RebateRecord(
            rebate_no=f"REB-{uuid4().hex[:10]}",
            source_order_id=order_id,
            rebate_type=RebateType.SELL.value,
            amount=to_money(amount),
            collected_on=D,
            created_by="pytest",
            updated_by="pytest",
        )
    )
    seeded_db.flush()


@pytest.mark.parametrize(("kind", "buy", "first_sale", "refund", "resale", "rebate", "expense", "profit"), [
    pytest.param("HS", "13700", "14535", "13005", "14060", "0", "0", "1890", id="recovery-partial"),
    pytest.param("HS", "9500", "9999", "9999", "9999", "499.95", "18.88", "980.07", id="recovery-legacy-rebate"),
    pytest.param("TH", "100", "160", "0", "200", "0", "0", "260", id="pickup-zero"),
    pytest.param("TH", "100", "160", "160", "200", "0", "0", "100", id="pickup-full"),
    pytest.param("DG", "0", "200", "200", "300", "100", "0", "400", id="consignment-full-with-rebate"),
])
def test_refunded_resale_counts_original_cost_once(
    seeded_client, seeded_db, headers, kind, buy, first_sale, refund, resale, rebate, expense, profit,
):
    """退款回库暂缓利润，再售核对实际流水、返点及原始成本。"""
    from app.domain.trade_models.account import Account
    from app.finance.rebates.rebate_create import create_rebate

    if kind == "HS":
        order_id = _order_with_events(seeded_db, buy=buy, sell=first_sale)
        order = seeded_db.get(Order, order_id)
    else:
        order = create_order(
            seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=kind, trade_date=D, actor="pytest",
            account_snapshot={"game_account": f"resale-{kind}", "game_type": "王者荣耀"},
        )
        order_id = order.id
        if kind == "TH":
            post_event(seeded_db, order_id, event_type="BUY", amount=Decimal(buy), occurred_on=D, actor="pytest", pool_id=1)
        post_event(seeded_db, order_id, event_type="SELL", amount=Decimal(first_sale), occurred_on=D, actor="pytest", pool_id=1)
        if kind == "DG":
            create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="SELL",
                          amount=Decimal(rebate), collected_on=D, actor="pytest")

    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL"))
    payload = {
        "event_type": "CANCEL", "amount": refund, "occurred_on": D.isoformat(), "offset_event_id": sale.id,
        "reason": "退款回库", "finalize_sale_cancel": True,
    }
    if Decimal(refund):
        payload["pool_id"] = sale.pool_id
    response = seeded_client.post(
        f"/api/orders/{order_id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload,
    )
    assert response.status_code == 201, response.text
    assert Decimal(str(response.json()["event"]["amount"])) == Decimal(refund)
    seeded_db.refresh(order)
    assert order.status == "ACTIVE"
    assert seeded_db.get(Account, order.account_id).status == "WAITING"
    assert not any(item["order_id"] == order_id for item in order_profit_detail(seeded_db)["items"])

    post_event(seeded_db, order_id, event_type="SELL", amount=Decimal(resale), occurred_on=D, actor="pytest", pool_id=1)
    if kind == "HS" and Decimal(rebate):
        _add_rebate(seeded_db, order_id, rebate)
    if Decimal(expense):
        _add_flow(seeded_db, order_id, "OUT", expense)

    if kind in ("TH", "DG"):
        expected = [("IN", Decimal(first_sale)), ("IN", Decimal(resale))]
        if Decimal(buy):
            expected.append(("OUT", Decimal(buy)))
        if Decimal(refund):
            expected.append(("OUT", Decimal(refund)))
        if Decimal(rebate):
            expected.append(("IN", Decimal(rebate)))
        flows = seeded_db.execute(select(Cashflow.direction, Cashflow.amount).where(Cashflow.order_id == order_id))
        assert sorted((direction, amount) for direction, amount in flows) == sorted(expected)
    totals = cashflow_totals_by_order(seeded_db, order_ids=[order_id])[order_id]
    assert totals[0] == Decimal(first_sale) + Decimal(resale) + Decimal(rebate)
    assert totals[1] == Decimal(buy) + Decimal(refund) + Decimal(expense)
    assert totals[0] - totals[1] == Decimal(profit)
    assert order_cashflow_profit_by_order(seeded_db, order_ids=[order_id])[order_id] == Decimal(profit)


def _add_bad_debt(seeded_db, order_id: int, amount: str) -> None:
    """分期回收确认坏账损失，同样不生成资金流水。"""
    order = seeded_db.get(Order, order_id)
    contract = Installment(
        inst_no=f"INST-{uuid4().hex[:10]}",
        order_id=order_id,
        contract_type=InstallmentContractType.STOCK_SALE.value,
        principal=to_money("1000"),
        down_payment=to_money("0"),
        service_fee=to_money("0"),
        periods=1,
        per_period_service_fee=to_money("0"),
        per_period=to_money("1000"),
        paid_amount=to_money("0"),
        waived_amount=to_money("0"),
        bad_debt_amount=to_money(amount),
        status=InstallmentStatus.CLOSED.value,
        first_due_on=D,
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(contract)
    seeded_db.flush()
    seeded_db.add(
        InstallmentDisposition(
            installment_id=contract.id,
            account_id=order.account_id,
            action=InstallmentDispositionAction.RECOVER.value,
            occurred_on=D,
            note="pytest 坏账确认",
            created_by="pytest",
            updated_by="pytest",
        )
    )
    seeded_db.flush()


def test_expense_changes_ledger_and_allocation_profit_without_changing_sale(seeded_client, seeded_db, headers):
    """事件口径仍是 500，资金明细多一笔 200 支出后利润变成 300。"""
    order_id = _order_with_events(seeded_db)
    events = list(
        seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
    )
    income, buy = event_totals(events)
    assert income - buy == Decimal("500.00")
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("500.00")

    order = seeded_db.get(Order, order_id)
    sale = order_list_payload(seeded_db, [order])[0]
    assert sale["sale_amount"] == Decimal("1500.00")
    assert "event_total" not in sale

    _add_flow(seeded_db, order_id, "OUT", "200")

    amounts = order_amounts(seeded_db, order_id)
    assert amounts["PROFIT"] == Decimal("300.00")
    # 成交额 / 本金仍按事件口径，不受资金明细影响。
    assert amounts["GROSS"] == Decimal("1500.00")
    assert amounts["PRINCIPAL"] == Decimal("1000.00")
    assert order_list_payload(seeded_db, [order])[0]["profit_base"] == amounts["PROFIT"]

    response = seeded_client.get(
        f"/api/orders/{order_id}/profit-allocations", headers=headers
    )

    assert response.status_code == 200, response.text
    assert Decimal(response.json()["order_profit"]) == amounts["PROFIT"]


def test_profit_counts_all_income_and_expense(seeded_db):
    """独立收入同样计入；收支相等为 0，只有支出为负。"""
    order = create_order(
        seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=D, actor="pytest"
    )
    assert order_amounts(seeded_db, order.id)["PROFIT"] == Decimal("0.00")

    _add_flow(seeded_db, order.id, "OUT", "800")
    assert order_amounts(seeded_db, order.id)["PROFIT"] == Decimal("-800.00")

    _add_flow(seeded_db, order.id, "IN", "800")
    assert order_amounts(seeded_db, order.id)["PROFIT"] == Decimal("0.00")

    _add_flow(seeded_db, order.id, "IN", "1200")
    assert order_amounts(seeded_db, order.id)["PROFIT"] == Decimal("1200.00")


def test_allocation_amount_boundary_uses_cashflow_profit(seeded_db):
    """利润 300、公司 40%：人员最多分 180，超过此金额须拒绝。"""
    order_id = _order_with_events(seeded_db)
    _add_flow(seeded_db, order_id, "OUT", "200")

    with pytest.raises(Validation, match="超过扣除公司比例后的可分配利润"):
        policy_allocations.set_allocations(
            seeded_db, order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "181"}],
        )

    rows = policy_allocations.set_allocations(
        seeded_db, order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "180"}],
    )
    assert sum(Decimal(row["allocation_amount"]) for row in rows) == Decimal("180.00")




def test_future_company_rate_preserves_existing_order_allocations(seeded_client, seeded_db):
    from app.domain.trade_models.cashflow import OrderProfitAllocation
    order_id = _order_with_events(seeded_db)
    _add_flow(seeded_db, order_id, "OUT", "200")
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "30"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "30"},
    ])
    headers = {"X-Dev-User": "admin"}
    url = "/api/profit-allocation/rules"
    rule = next(item for item in seeded_client.get(url, headers=headers).json() if item["rule_type"] == "profit_allocation_rule_02")
    saved = seeded_client.put(f"{url}/{rule['id']}", json={"rule_type": "profit_allocation_rule_02", "starts_on": "2026-10-01", "ends_on": "2026-12-31", "profit_rate": "40", "loss_rate": "50"}, headers=headers)
    assert saved.status_code == 200, saved.text
    new_rule = seeded_client.post(url, json={"rule_type": "profit_allocation_rule_02", "starts_on": "2027-01-01", "ends_on": None, "profit_rate": "25", "loss_rate": "50"}, headers=headers)
    assert new_rule.status_code == 201, new_rule.text
    report = commission_reconciliation(seeded_db)
    group = next(row for row in report["order_groups"] if row["order_id"] == order_id)
    amounts = {row["user_id"]: row["profit_base"] for row in group["orders"]}
    assert amounts == {None: Decimal("120.00"), 1: Decimal("90.00"), 2: Decimal("90.00")}
    stored = seeded_db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order_id).order_by(OrderProfitAllocation.id)).all()
    assert [row.allocation_rate for row in stored] == [Decimal("30.00"), Decimal("30.00"), Decimal("40.00")]
    view = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers).json()
    assert view["company_rate"] == "40.00"
    assert sorted(Decimal(row["allocation_amount"]) for row in view["items"]) == [Decimal("90.00"), Decimal("90.00"), Decimal("120.00")]
    later_id = _order_with_events(seeded_db, sale_date=date(2027, 1, 1))
    later = seeded_client.get(f"/api/orders/{later_id}/profit-allocations", headers=headers).json()
    assert later["company_rate"] == "25.00"
    # 修改本期比例时仅本期人员同比重算。
    updated = seeded_client.put(f"{url}/{rule['id']}", json={"rule_type": "profit_allocation_rule_02", "starts_on": "2026-10-01", "ends_on": "2026-12-31", "profit_rate": "30", "loss_rate": "50"}, headers=headers)
    assert updated.status_code == 200, updated.text
    seeded_db.expire_all()
    group = next(g for g in commission_reconciliation(seeded_db)["order_groups"] if g["order_id"] == order_id)
    assert {r["user_id"]: r["profit_base"] for r in group["orders"]} == {None: 90, 1: 105, 2: 105}
    assert seeded_client.get(f"/api/orders/{later_id}/profit-allocations", headers=headers).json()["company_rate"] == "25.00"

    # 亏损固定金额保留前序配置，余数分给最后一人。
    from app.business.profit_allocation.calculation import calculate_distribution
    fixed = [OrderProfitAllocation(id=10, order_id=999, user_id=1, role="OWNER", allocation_amount=Decimal("-20"), allocation_rate=0),
             OrderProfitAllocation(id=11, order_id=999, user_id=2, role="OWNER", allocation_amount=Decimal("-10"), allocation_rate=0)]
    _, effective, _, _ = calculate_distribution(fixed, Decimal("-100.01"), Decimal("50"))
    assert effective == {-999: Decimal("-50.00"), 10: Decimal("-20.00"), 11: Decimal("-30.01")}
    # 通用词典接口不能绕过公司分润的校验和权限。
    assert seeded_client.put("/api/option-sets/COMPANY_PROFIT_SHARE", json={"options": [{"value": "profit_rate", "label": "999"}]}, headers=headers).status_code == 422
    assert seeded_client.delete("/api/option-sets/COMPANY_PROFIT_SHARE", headers=headers).status_code == 422
    from app.domain.foundation import AuditLog
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_type == "profit_allocation_rule")) is not None
    invalid = {"rule_type": "profit_allocation_rule_02", "starts_on": "2028-01-01", "profit_rate": "101", "loss_rate": "50"}
    assert seeded_client.post(url, json=invalid, headers=headers).status_code == 422
    assert seeded_client.post(url, json=invalid, headers={"X-Dev-User": "viewer"}).status_code == 403




def test_recovery_valuation_is_assigned_to_each_orders_sale_month(seeded_db):
    """回收估值计入原单收入和新单账号成本，限定单侧查询时不得带出另一单。"""
    from integration.shared.query_counts import count_selects
    from app.business.shared.order_detail.view.finance import build_finance_summary

    original_id = _order_with_events(seeded_db, buy="100", sell="50")
    _add_bad_debt(seeded_db, original_id, "100")
    assert order_amounts(seeded_db, original_id)["PROFIT"] == Decimal("-50.00")
    contract = seeded_db.scalar(select(Installment).where(Installment.order_id == original_id))
    resale_id = _order_with_events(seeded_db, buy="0", sell="60", sale_date=date(2026, 11, 10))
    seeded_db.add(OrderEvent(
        event_no=f"REC-{uuid4().hex[:10]}", order_id=resale_id, event_type="BUY", amount=to_money("40"),
        portion="GROSS", occurred_on=date(2026, 11, 1), is_posted=True,
        source_type="INSTALLMENT_RECOVERY", source_id=contract.inst_no, created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()

    day = date(2026, 11, 1)
    assert order_profit_flow_by_order(seeded_db, order_ids=[original_id], from_date=day, to_date=day) == {
        original_id: (Decimal("40.00"), Decimal("0.00")),
    }
    assert order_profit_flow_by_order(seeded_db, order_ids=[original_id], to_date=date(2026, 10, 31)) == {}
    original = (Decimal("90"), Decimal("100"), Decimal("100"))
    resale = (Decimal("60"), Decimal("40"), Decimal("40"))
    assert cashflow_totals_by_order(seeded_db, order_ids=[resale_id]) == {resale_id: resale}
    assert cashflow_totals_by_order(seeded_db, order_ids=[original_id]) == {original_id: original}
    with count_selects(seeded_db) as queries:
        buckets = cashflow_totals_by_order(seeded_db, order_ids=[original_id, resale_id, original_id])
    assert buckets == {original_id: original, resale_id: resale}
    assert all(value.as_tuple().exponent == -2 for values in buckets.values() for value in values)
    assert queries.total() <= 3  # 现金流水、返点凭证链、分期回收各一次
    with count_selects(seeded_db) as queries:
        summary = build_finance_summary(
            seeded_db, order_ids=[original_id, resale_id, original_id], event_cashflows={},
            order_cashflows={}, order_rebates={}, deposit_loss_flow_nos=set(),
        )
    assert summary.recovery_income == summary.total_income == summary.total_expense == Decimal("40")
    assert summary.net_amount == Decimal("0")
    assert queries.total() <= 2
    totals = monthly_pnl_report(seeded_db)
    months = {row["month"]: row for row in totals["items"]}
    assert months["2026-10"]["operating_profit"] == Decimal("-10.00")
    assert months["2026-11"]["operating_profit"] == Decimal("20.00")
    assert totals["total"]["operating_profit"] == Decimal("10.00")


def test_rebate_and_bad_debt_match_ledger_reports_and_commission(seeded_client, seeded_db, headers):
    """返点计入收入，未收款坏账不重复扣减利润。"""
    order_id = _order_with_events(seeded_db)
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("500.00")

    flow_count = len(
        seeded_db.scalars(
            select(Cashflow).where(Cashflow.order_id == order_id)
        ).all()
    )
    _add_rebate(seeded_db, order_id, "100")
    _add_unposted_rebate(seeded_db, order_id, "75")
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("600.00")

    _add_bad_debt(seeded_db, order_id, "400")
    assert order_amounts(seeded_db, order_id)["PROFIT"] == Decimal("600.00")
    # 返点生成一条收入流水，坏账不生成额外支出。
    assert len(
        seeded_db.scalars(
            select(Cashflow).where(Cashflow.order_id == order_id)
        ).all()
    ) == flow_count + 1

    order = seeded_db.get(Order, order_id)
    assert order_list_payload(seeded_db, [order])[0]["profit_base"] == Decimal("600.00")
    response = seeded_client.get(
        f"/api/orders/{order_id}/execution-detail", headers=headers
    )

    assert response.status_code == 200, response.text
    summary = response.json()["finance_summary"]
    assert Decimal(summary["rebate_income"]) == Decimal("100.00")
    assert Decimal(summary["total_income"]) == Decimal("1600.00")
    assert Decimal(summary["total_expense"]) == Decimal("1000.00")
    assert Decimal(summary["net_amount"]) == Decimal("600.00")
    _assert_rebate_reports(seeded_db, order_id)
    _assert_rebate_commission(seeded_db, order_id)


def _assert_rebate_reports(seeded_db, order_id):
    detail = order_profit_detail(seeded_db)
    item = next(row for row in detail["items"] if row["order_id"] == order_id)
    assert item["income"] == Decimal("1600.00")  # 1500 售出 + 100 返点
    assert item["cost"] == Decimal("1000.00")  # 只计实际采购支出
    assert item["rebate"] == Decimal("100.00")
    assert item["net_profit"] == Decimal("600.00")

    # 跨报表一致性契约仍成立（既有红线）。
    business_report = business_pnl_report(seeded_db)
    assert business_report["total"]["main_profit"] == detail["total"]["net_profit"]

    monthly = monthly_pnl_report(seeded_db)
    oct_item = next(row for row in monthly["items"] if row["month"] == "2026-10")
    assert oct_item["rebate_income"] == Decimal("100.00")
    # 返点已含在销售收入里，不重复加回经营利润。
    assert oct_item["operating_profit"] == (
        oct_item["sales_income"]
        - oct_item["cost"]
        - oct_item["operating_expense"]
    )


def _assert_rebate_commission(seeded_db, order_id):
    policy_allocations.set_allocations(
        seeded_db, order_id,
        items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "30"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "30"},
        ],
    )

    report = commission_reconciliation(seeded_db)
    entries = [
        row
        for group in report["order_groups"]
        for row in group["orders"]
        if row["order_id"] == order_id
    ]
    assert sorted(row["profit_base"] for row in entries) == [
        Decimal("180.00"), Decimal("180.00"), Decimal("240.00"),
    ]


def test_profit_reuses_posted_rebate_links_when_legacy_rebates_exist(seeded_db):
    """同单混合已入账和无流水返点时，利润及其中项只认已入账部分。"""
    from integration.shared.query_counts import count_selects
    from app.finance.rebates.rebate_create import create_rebate

    order_id = _order_with_events(seeded_db, buy="100", sell="150")
    create_rebate(seeded_db, pool_id=1, source_order_id=order_id, rebate_type="SELL",
                  amount=Decimal("3.01"), collected_on=D, actor="pytest")
    _add_unposted_rebate(seeded_db, order_id, "2.02")
    with count_selects(seeded_db) as queries:
        profits = order_cashflow_profit_by_order(seeded_db, order_ids=[order_id])
    assert profits == {order_id: Decimal("53.01")}
    assert order_profit_detail(seeded_db)["total"]["rebate"] == Decimal("3.01")
    assert monthly_pnl_report(seeded_db)["total"]["rebate_income"] == Decimal("3.01")
    # 现金、返点及关联、审计、未关联流水校验、回收各一次。
    assert queries.total() <= 5


def test_monthly_rebate_column_counts_action_model_rebate_like_profit_detail(seeded_db):
    """月度损益「其中返点」列与利润明细同源：新模型返点(自动生成IN流水)也必须进列。

    回归：旧口径 月度损益 的 rebate_income 复用 order_profit_flow_by_date 的 extra_income，
    而后者对「已生成资金流水的新模型返点」continue 防重复，连带把其中项展示也跳过，
    导致同一笔新模型返点在 月度损益 列=0、利润明细列=amount 口径打架（2026-11-12 修）。
    """
    from app.finance.rebates.rebate_create import create_rebate

    order_id = _order_with_events(seeded_db)  # HS，BUY+SELL，D=2026-10-17
    # 新模型返点：create_rebate 同时生成 IN 资金流水（amount 计入 sales_income）
    create_rebate(
        seeded_db, pool_id=1, source_order_id=order_id, rebate_type="SELL",
        amount=Decimal("250"),
        collected_on=D, actor="pytest",
    )

    # 利润明细「其中返点」列 = 250
    detail = order_profit_detail(seeded_db)
    ditem = next(row for row in detail["items"] if row["order_id"] == order_id)
    assert ditem["rebate"] == Decimal("250.00")
    assert ditem["income"] >= Decimal("250.00")  # 已含在收入大类

    # 月度损益「其中返点」列必须与利润明细同源 = 250（改动前这里是 0）
    rebate_reads = []
    connection = seeded_db.connection()

    def record(_conn, _cursor, sql, _params, _ctx, _many):
        if sql.lstrip().startswith("SELECT rebate_records."):
            rebate_reads.append(sql)

    event.listen(connection, "before_cursor_execute", record)
    try:
        monthly = monthly_pnl_report(seeded_db)
    finally:
        event.remove(connection, "before_cursor_execute", record)
    assert len(rebate_reads) == 1
    oct_item = next(row for row in monthly["items"] if row["month"] == "2026-10")
    assert oct_item["rebate_income"] == ditem["rebate"] == Decimal("250.00")
    # 其中项只作展示，不重复加回经营利润
    assert oct_item["operating_profit"] == (
        oct_item["sales_income"]
        - oct_item["cost"]
        - oct_item["operating_expense"]
    )


def test_profit_and_report_totals_share_same_cashflow_basis(seeded_db):
    """利润权威取数口与报表取数口数值同源（PROFIT-02 / REPORT-01 铁律）。

    ``order_cashflow_profit_by_order``（分润基数/订单列表）与
    ``cashflow_totals_by_order``（报表 各经营报表）共用底层汇总，必须保持
    同一口径：收入 IN 含已入账返点、支出 OUT，未收坏账不重复扣减。
    本用例覆盖全部四类来源，锁定二者数值恒等，防止任一处口径漂移。
    """
    order_id = _order_with_events(seeded_db, buy="1000", sell="1500")
    _add_flow(seeded_db, order_id, "IN", "80")      # 额外流入
    _add_flow(seeded_db, order_id, "OUT", "30")     # 额外流出
    _add_rebate(seeded_db, order_id, "100")         # 返点收入
    _add_bad_debt(seeded_db, order_id, "50")        # 坏账记录

    profits = order_cashflow_profit_by_order(seeded_db, order_ids=[order_id])
    totals = cashflow_totals_by_order(seeded_db, order_ids=[order_id])

    by_order = totals[order_id]
    assert profits[order_id] == by_order[0] - by_order[1]
    # 独立核对金额（IN 1500+80 + 返点100；OUT 1000+30；坏账不重复扣减）
    assert profits[order_id] == Decimal("650.00")
    assert by_order[0] == Decimal("1680.00")
    assert by_order[1] == Decimal("1030.00")

    # 返点和回收两端探测只传一次订单数组，第二单不能混入第一单的返点。
    other = _order_with_events(seeded_db, sell="900")
    ids = [order_id, other]
    bindings = []
    recovery_reads = []
    connection = seeded_db.connection()

    def record(_conn, _cursor, statement, params, _ctx, _many):
        if "FROM order_events LEFT OUTER JOIN installments" in statement and "has_recovery" not in statement:
            recovery_reads.append(statement)
        if "has_recovery" in statement and "has_rebate" in statement:
            bindings.append(sum(value == ids for value in params.values()))

    event.listen(connection, "before_cursor_execute", record)
    try:
        batch = cashflow_totals_by_order(seeded_db, order_ids=ids)
    finally:
        event.remove(connection, "before_cursor_execute", record)
    assert bindings == [1]
    assert not recovery_reads
    assert batch[order_id] == by_order
    assert batch[other][0] - batch[other][1] == Decimal("-100.00")


@pytest.mark.parametrize("expense,expected", [("135", "-95.40"), ("0", "39.60"), ("39.60", "0")])
def test_final_cancellation_recognizes_actual_flows_once(seeded_db, seeded_client, headers, expense, expected):
    """卖出退款回库暂缓，最终取消退回本金后按实际净额归期，仅非零利润进入分润。"""
    order_id = _order_with_events(seeded_db, buy="1150", sell="1320")
    buy, sale = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id).order_by(OrderEvent.id))
    _add_flow(seeded_db, order_id, "IN", "39.60")
    if Decimal(expense):
        _add_flow(seeded_db, order_id, "OUT", expense)
    post_event(seeded_db, order_id, event_type="CANCEL", amount="1320", occurred_on=D,
               actor="pytest", offset_event_id=sale.id, reason="退款回库")
    assert not order_profit_detail(seeded_db)["items"]
    from app.business.orders.querying.queries import list_orders
    from app.finance.payroll.commission_orders import shares_by_period
    from app.business.profit_allocation.view import get_allocations_view

    def matches(status):
        return order_id in [row.id for row in list_orders(seeded_db, allocation_status=status).orders]

    assert not matches("pending")
    end = date(2026, 12, 2)
    post_event(seeded_db, order_id, event_type="CANCEL", amount="1150", occurred_on=end,
               actor="pytest", offset_event_id=buy.id, reason="退回本金")
    assert not monthly_pnl_report(seeded_db, to_date=D)["items"]
    detail, = order_profit_detail(seeded_db)["items"]
    assert (detail["status"], detail["sale_date"], detail["net_profit"]) == ("CANCELLED", end.isoformat(), Decimal(expected))
    assert detail["income"] == Decimal("2509.60") and detail["cost"] == Decimal("2470") + Decimal(expense)
    assert business_pnl_report(seeded_db)["total"]["main_profit"] == Decimal(expected)
    for daily in (True, False):
        report = monthly_pnl_report(seeded_db, from_date=end, to_date=end, group_by_day=daily)
        assert report["total"]["net_profit"] == report["total"]["operating_profit"] == Decimal(expected)
    assert not commission_reconciliation(seeded_db, from_date=end, to_date=end)["order_groups"]

    view = get_allocations_view(seeded_db, order_id)
    row, = seeded_client.get("/api/orders", headers=headers).json()["items"]
    assert row["cancellation_profit_date"] == end.isoformat()
    assert Decimal(row["profit_base"]) == Decimal(expected)
    assert row["profit_allocation_allowed"] == bool(Decimal(expected))
    assert row["allocation_status"] == ("pending" if Decimal(expected) else None)
    assert view["allocation_allowed"] == matches("pending") == bool(Decimal(expected))
    items = [{"user_id": 1, "role": "OWNER", "allocation_rate": "50" if Decimal(expected) < 0 else "60"}]
    if not Decimal(expected):
        limited = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], pool_ids=frozenset())
        hidden, = order_list_payload(seeded_db, [seeded_db.get(Order, order_id)], user=limited)
        assert hidden["profit_base"] is None and hidden["cancellation_profit_date"] is None
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=items)
        return
    policy_allocations.set_allocations(seeded_db, order_id, items=items)
    assert matches("allocated") and not matches("pending")
    group, = commission_reconciliation(seeded_db, from_date=end, to_date=end)["order_groups"]
    assert group["order_id"] == order_id
    start = date(2026, 11, 16)
    period = shares_by_period(seeded_db, [start], date(2026, 12, 16))[start]
    assert period.amounts[1] == (Decimal("-47.70") if Decimal(expected) < 0 else Decimal("23.76"))


def test_final_cancellation_without_refund_uses_inventory_exit_date(seeded_client, seeded_db, headers):
    """零退回也有实际亏损，按取消入库日期归期，不能沿用旧售出退款日。"""
    order_id = _order_with_events(seeded_db)
    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL"))
    post_event(seeded_db, order_id, event_type="CANCEL", amount="1500", occurred_on=D,
               actor="pytest", offset_event_id=sale.id, reason="退款回库")
    response = seeded_client.post(f"/api/orders/{order_id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "零退回", "amount": "0", "occurred_on": "2026-12-03", "unlisted_at": "2026-12-03T10:00"})
    assert response.status_code == 200, response.text
    view = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers).json()
    assert view["allocation_allowed"] and view["sale_date"] == "2026-12-03"
    item, = order_profit_detail(seeded_db)["items"]
    assert item["sale_date"] == "2026-12-03" and item["net_profit"] == Decimal("-1000")


def test_inventory_cancellation_allocation_without_sale(seeded_client, seeded_db, headers):
    """未售出取消入库，部分退回产生的亏损可以通过台账分润表单分配给入库人。"""
    account = create_account(seeded_db, game_account="cancel-before-sale", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=D, actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("1000"), occurred_on=D,
                     actor="pytest", pool_id=1, operator_user_ids=[1])
    response = seeded_client.post(f"/api/orders/{order.id}/inventory-offsale",
        headers={**headers, "Idempotency-Key": uuid4().hex},
        json={"reason": "部分退回", "amount": "900", "pool_id": 1, "offset_event_id": buy.id,
              "occurred_on": "2026-12-04", "unlisted_at": "2026-12-04T10:00"})
    assert response.status_code == 200, response.text
    url = f"/api/orders/{order.id}/profit-allocations"
    view = seeded_client.get(url, headers=headers).json()
    assert view["allocation_allowed"] and Decimal(view["order_profit"]) == -100
    saved = seeded_client.put(url, headers=headers, json={
        "expected_revision": view["revision"], "amounts_changed": True, "items": [
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "-50"},
            {"allocation_type": "SELL", "employee_ids": [], "role": "SALES", "allocation_amount": "0"},
            {"allocation_type": "OPERATION", "employee_ids": [], "role": "SERVICE", "allocation_amount": "0"},
        ],
    })
    assert saved.status_code == 200, saved.text
    row, = seeded_client.get("/api/orders", headers=headers, params={"allocation_status": "allocated"}).json()["items"]
    assert row["id"] == order.id and row["status"] == "CANCELLED"


@pytest.mark.parametrize("valuation", ["30", "0"])
def test_final_cancellation_of_recovered_inventory_recognizes_noncash_loss(seeded_db, seeded_client, headers, valuation):
    """分期回收新单零退款退出，按实际退出日确认非现金成本及工资，保留原单估值。"""
    from app.finance.payroll.commission_orders import shares_by_period
    from app.shared.orders.profit_allocation import allocation_dates, order_allocation_block_reason

    db = seeded_db
    account = create_account(db, game_account="cancel-recovered", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=D, actor="pytest", account_id=account.id)
    post_event(db, order.id, event_type="BUY", amount=Decimal("70"), occurred_on=D, actor="pytest", pool_id=1)

    def post(url, **values):
        response = seeded_client.post(url, headers={**headers, "Idempotency-Key": uuid4().hex}, json=values)
        assert response.status_code in (200, 201), response.text
        return response.json()

    contract = post("/api/installments/stock-sale", order_id=order.id, principal="100", down_payment="0",
                    periods=1, per_period="100", paid_on="2026-10-18", first_due_on="2026-11-01")
    recovery = post(f"/api/installments/{contract['id']}/recover", occurred_on="2026-11-24",
                    recovery_cost=valuation, note="逾期回收")
    child = db.get(Order, recovery["related_order_id"])
    cost = Decimal(valuation)
    original, = order_profit_detail(db)["items"]
    assert original["order_id"] == order.id and original["net_profit"] == cost - 70
    assert not allocation_dates(db, [child.id])
    end = date(2026, 12, 18)
    post(f"/api/orders/{child.id}/inventory-offsale", reason="零退回", amount="0",
         occurred_on=end.isoformat(), unlisted_at="2026-12-18T12:00")
    db.refresh(child)
    assert child.status == "CANCELLED"
    assert not db.scalar(select(Cashflow.id).where(Cashflow.order_id == child.id))
    assert not order_profit_detail(db, from_date=date(2026, 11, 1), to_date=date(2026, 12, 17))["items"]
    rows = order_profit_detail(db, from_date=end, to_date=end, limit=10)["items"]
    if not cost:
        assert not rows and not allocation_dates(db, [child.id])
        assert order_allocation_block_reason(db, child)
        return
    row, = rows
    assert (row["order_id"], row["sale_date"], row["income"], row["cost"], row["net_profit"]) == (
        child.id, end.isoformat(), 0, cost, -cost)
    assert monthly_pnl_report(db, from_date=end, to_date=end)["total"]["net_profit"] == -cost
    assert business_pnl_report(db)["total"]["main_profit"] == -70
    assert allocation_dates(db, [child.id]) == {child.id: end}
    assert order_allocation_block_reason(db, child) is None
    policy_allocations.set_allocations(db, child.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "50"}])
    group, = commission_reconciliation(db, from_date=end, to_date=end)["order_groups"]
    assert group["order_id"] == child.id
    before, current = date(2026, 11, 16), date(2026, 12, 16)
    shares = shares_by_period(db, [before, current], date(2027, 1, 16))
    assert child.id not in shares[before].directions
    assert shares[current].directions[child.id] == "LOSS" and shares[current].amounts[1] == Decimal("-15")


def test_returned_stock_with_legacy_cancel_status_defers_profit(seeded_db):
    """历史退款回库单状态为已取消时，仍在库的成本不得同时计入经营亏损。"""
    from app.business.inventory.transit_cost import in_transit_cost_by_entry_date
    from app.finance.overview.balances import pool_balance
    from app.operations.data_center import data_center_summary
    from app.shared.orders.profit_allocation import allocation_dates

    opening = pool_balance(seeded_db, 1)["available"]
    order_id = _order_with_events(seeded_db)
    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL"))
    post_event(seeded_db, order_id, event_type="CANCEL", amount="1500", occurred_on=D,
               actor="pytest", offset_event_id=sale.id, reason="售出退款回库")
    # 模拟旧数据中订单已取消、账号仍在库的组合。
    seeded_db.get(Order, order_id).status = "CANCELLED"
    seeded_db.flush()
    assert pool_balance(seeded_db, 1)["available"] == opening - Decimal("1000")
    assert in_transit_cost_by_entry_date(seeded_db) == Decimal("1000")
    assert not allocation_dates(seeded_db, [order_id])
    row, = order_list_payload(seeded_db, [seeded_db.get(Order, order_id)])
    assert row["cancellation_profit_date"] is None
    assert not order_profit_detail(seeded_db)["items"]
    assert monthly_pnl_report(seeded_db)["total"]["operating_profit"] == 0
    assert business_pnl_report(seeded_db)["total"]["main_profit"] == 0
    summary = data_center_summary(seeded_db)
    assert summary["account_sale_profit"] == 0
    assert summary["in_transit_cost"] == Decimal("1000")


def test_order_cashflow_totals_match_detail_after_reassignment_and_delete(seeded_db):
    """大批量整单读取与逐单明细一致，改挂和删除不留下旧订单金额。"""
    from app.shared.cashflow_totals import totals_ready
    from app.shared.orders.order_amounts import cashflow_buckets_by_order

    assert totals_ready(seeded_db)
    first, second = [
        create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]},
                     trade_date=D, actor="pytest").id for _ in range(2)
    ]
    _add_flow(seeded_db, first, "OUT", "150.27")
    row = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == first))

    def compare():
        ids = [first, second]
        batch = cashflow_buckets_by_order(seeded_db, order_ids=ids + list(range(900001, 900033)))
        assert batch == cashflow_buckets_by_order(seeded_db, order_ids=ids)
        return batch

    assert compare() == {first: (0, Decimal("150.27"), 0)}
    row.order_id = second
    row.category = "BUY"
    seeded_db.flush()
    assert compare() == {second: (0, Decimal("150.27"), Decimal("150.27"))}
    seeded_db.delete(row)
    seeded_db.flush()
    assert compare() == {}


@pytest.mark.parametrize("locked,paid,corrected", [
    (False, False, date(2026, 11, 15)),
    (True, False, date(2026, 10, 30)),
    (True, True, date(2026, 11, 15)),
])
def test_salary_snapshot_survives_sale_before_payroll_start(seeded_db, seeded_client, headers, locked, paid, corrected):
    """售出日更正至分润起算日前，锁薪分润随订单归期，未锁草稿不追溯。"""
    from app.finance.overview.balances import pool_balance
    from app.finance.payroll.batches import calculate_batch
    from app.finance.payroll.reading import period_commissions
    from app.finance.payroll.disbursement import pay
    from app.operations.reports.daily_pnl import daily_pnl_report
    from app.operations.reports.monthly_details import monthly_details
    from integration.shared.execution_snapshot import event_original

    db = seeded_db
    start, end = date(2026, 11, 16), date(2026, 11, 30)
    oid = _order_with_events(db, buy="100", sell="200", sale_date=date(2026, 11, 25))
    sale = db.scalar(select(OrderEvent).where(OrderEvent.order_id == oid, OrderEvent.event_type == "SELL"))
    policy_allocations.set_allocations(db, oid, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}])
    preview = calculate_batch(db, start, end)
    assert Decimal(preview["total"]) == 60
    balance = pool_balance(db, 1)["available"]
    if locked:
        calculate_batch(db, start, end, actor="pytest", revision=preview["revision"])
    if paid:
        from app.finance.payroll.reading import period_commissions
        revision = period_commissions(db, start.isoformat(), employee_id=1)["items"][0]["revision"]
        pay(db, expected_revision=revision, month=start.isoformat(), user_id=1, pool_id=1, occurred_on=date(2026, 12, 3),
            amount=Decimal(60), actor="pytest", user=CurrentUser.build(id=1, username="admin", roles=["ADMIN"]), note=None)
    db.commit()
    edited = seeded_client.patch(f"/api/orders/{oid}/execution-edit", headers=headers, json={"events": [{
        "id": sale.id, "expected_amount": "200", "amount": "200", "occurred_at": f"{corrected}T12:00:00",
        "expected": event_original(db, sale.id, "occurred_at"),
    }]})
    assert edited.status_code == 200, edited.text
    db.expire_all()
    assert pool_balance(db, 1)["available"] == balance - (60 if paid else 0)
    wages = period_commissions(db, start.isoformat())["items"]
    if locked:
        wage, = wages
        assert (Decimal(wage["payable"]), Decimal(wage["paid"])) == (60, 60 if paid else 0)
    else:
        assert wages == []
    cost = 60 if locked else 0
    detail, = order_profit_detail(db, from_date=corrected, to_date=corrected)["items"]
    assert (detail["net_profit"], detail["personnel_cost"], detail["order_net_profit"]) == (100, cost, 100 - cost)
    daily, = daily_pnl_report(db, from_date=corrected, to_date=corrected, user=None)["items"]
    monthly, = monthly_pnl_report(db)["items"]
    assert monthly["month"] == corrected.strftime("%Y-%m")
    for row in (daily, monthly):
        assert (row["operating_profit"], row["order_net_profit"], row["net_profit"]) == (100, 100 - cost, 100 - cost)
    expenses = monthly_details(db, "recognized_expense", corrected, corrected, None)
    assert [r["amount"] for r in expenses if r["source"] == "人员分润"] == ([60] if locked else [])


def test_mixed_payroll_dates_keep_signed_locked_costs(seeded_db):
    """混合区间只取授权订单，起算日前保留已锁亏损分润，不追溯普通旧单。"""
    from app.domain.payroll import PayrollOrderLock
    from app.operations.reports.payroll_costs import personnel_costs
    from integration.shared.query_counts import count_selects

    db = seeded_db
    prior = date(2026, 11, 15)
    start = date(2026, 11, 16)
    loss = _order_with_events(db, buy="120", sell="100", sale_date=prior)
    old = _order_with_events(db, buy="100", sell="200", sale_date=prior)
    current = _order_with_events(db, buy="100", sell="200", sale_date=start)
    db.add(PayrollOrderLock(order_id=loss, month=start, snapshot={"amounts": {"1": "-6.50", "2": "-3.50"}},
                            created_by="pytest", updated_by="pytest"))
    db.flush()
    policy_allocations.set_allocations(db, current, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}])
    flows = cashflow_totals_by_order(db, order_ids=[loss, old, current])
    with count_selects(db) as queries:
        assert personnel_costs(db, {loss: prior, old: prior}, flows) == {loss: -10}
    assert queries.total() == 1
    assert personnel_costs(db, {old: prior, current: start}, flows) == {current: 60}
    assert personnel_costs(db, {loss: prior, old: prior, current: start}, flows) == {loss: -10, current: 60}
