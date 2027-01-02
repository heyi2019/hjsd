"""PROFIT-02 订单利润与 月度损益 报表归类口径。

口径（勿凭直觉改，详见 orders/amounts.py 顶部）：
- 只有收入大类、支出大类两个池子；售出价/返点是收入子类型，提号价/回收价/
  直接费用是支出子类型；未收款坏账不重复扣减利润。
- 返点登记即收入确认；退回走真实 OUT 支出流水，不改写已确认收入。

验证范围：
- #2 月度损益 冲销经营收入生成的 OUT 流水不得误记运营费用；
- #8 挂订单的运营费用流水只进订单支出大类（直接成本），不在 月度损益 运营费用重复计。
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import event

from app.core.money import to_money
from app.domain.enums import (
    RebateType,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.finance.cashflow.writes.create import create_cashflow
from integration.shared.historical_reversal import historical_reversal as reverse_cashflow
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.operations.reports.monthly_pnl import monthly_pnl_report

D = date(2026, 10, 17)


def _bare_order(seeded_db) -> int:
    order = create_order(
        seeded_db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=D, actor="pytest"
    )
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="0", occurred_on=D, actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1", occurred_on=D, actor="pytest")
    return order.id


def _add_rebate(seeded_db, order_id: int, amount: str) -> RebateRecord:
    rec = RebateRecord(
        rebate_no=f"REB-{uuid4().hex[:10]}",
        source_order_id=order_id,
        rebate_type=RebateType.SELL.value,
        amount=to_money(amount),
        collected_on=D,
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(rec)
    seeded_db.flush()
    return rec


def _flow(seeded_db, *, direction, amount, accounting_attribute=None,
          category="OTHER", order_id=None) -> Cashflow:
    flow = Cashflow(
        flow_no=f"CF-{uuid4().hex[:10]}",
        pool_id=1,
        occurred_on=D,
        accounting_attribute=accounting_attribute,
        category=category,
        direction=direction,
        amount=to_money(amount),
        order_id=order_id,
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(flow)
    seeded_db.flush()
    return flow


# --------------------------------------------------------------- #2 月度损益 冲销经营收入不串列
def test_monthly_reversal_of_business_income_not_counted_as_operating(seeded_db):
    """冲销经营收入生成 OUT 的 REVERSAL 流水，不得凭空记成运营费用。

    原经营收入（IN 独立流水）+ 其冲销（反向 OUT，accounting=REVERSAL），
    两者都不属于 OPERATING_EXPENSE/OPERATING_COST 类；月度损益 运营费用应保持 0。
    """
    start = monthly_pnl_report(seeded_db)
    before = next((r for r in start["items"] if r["month"] == "2026-10"), None)
    before_op = before["operating_expense"] if before else Decimal("0.00")

    income = create_cashflow(
        seeded_db, pool_id=1, occurred_on=D, direction="IN", accounting_attribute="SELF_REVENUE",
        category="CUSTOMER_RECEIPT", amount=Decimal("800"), actor="pytest", note="经营收款",
    )
    reverse_cashflow(
        seeded_db, income.id, reversed_on=D, actor="pytest", reason="误收冲销",
    )

    after = monthly_pnl_report(seeded_db)
    oct_item = next((r for r in after["items"] if r["month"] == "2026-10"), None)
    after_op = oct_item["operating_expense"] if oct_item else Decimal("0.00")
    assert after_op == before_op, (
        f"[BUG] 冲销经营收入后运营费用从 {before_op} 变成 {after_op}，凭空多记"
    )


# --------------------------------------------------------------- #8 月度损益 挂单运营费不双算
def test_monthly_order_linked_operating_expense_not_double_counted(seeded_db):
    """挂订单的运营费用流水只进订单支出大类（月度损益 直接成本），不在运营费用重复计。"""
    order_id = _bare_order(seeded_db)
    start = monthly_pnl_report(seeded_db)
    before = next((r for r in start["items"] if r["month"] == "2026-10"), None)
    before_cost = before["cost"] if before else Decimal("0.00")
    before_op = before["operating_expense"] if before else Decimal("0.00")

    _flow(
        seeded_db, direction="OUT", amount="300",
        accounting_attribute="OPERATING_EXPENSE", category="OPERATING_COST",
        order_id=order_id,
    )

    after = monthly_pnl_report(seeded_db)
    oct_item = next(r for r in after["items"] if r["month"] == "2026-10")
    # 直接成本 +300（挂单支出归该单支出大类），运营费用不变（不重复计）。
    assert oct_item["cost"] == before_cost + Decimal("300.00")
    assert oct_item["operating_expense"] == before_op


# --------------------------------------------------------------- #8 独立运营费仍计运营费用（守卫）
def test_monthly_standalone_operating_expense_still_counted(seeded_db):
    """守卫：不挂订单的独立运营费用仍进运营费用列（order_id is None 不过滤掉）。"""
    start = monthly_pnl_report(seeded_db)
    before = next((r for r in start["items"] if r["month"] == "2026-10"), None)
    before_op = before["operating_expense"] if before else Decimal("0.00")

    _flow(
        seeded_db, direction="OUT", amount="250",
        accounting_attribute="OPERATING_EXPENSE", category="OPERATING_COST",
        order_id=None,
    )

    after = monthly_pnl_report(seeded_db)
    oct_item = next(r for r in after["items"] if r["month"] == "2026-10")
    assert oct_item["operating_expense"] == before_op + Decimal("250.00")
    from app.operations.data_center import data_center_summary
    from app.operations.reports.daily_pnl import daily_pnl_report

    _flow(seeded_db, direction="IN", amount="80", category="OTHER")
    period = dict(from_date=D, to_date=D, user=None)
    month = monthly_pnl_report(seeded_db, **period)["total"]
    day, = daily_pnl_report(seeded_db, **period)["items"]
    overview = data_center_summary(seeded_db, **period)
    for report in (month, day, overview):
        assert report["operating_profit"] == Decimal("0.00")
        assert report["net_profit"] == Decimal("0.00")


def test_monthly_loads_only_period_flows_and_cross_period_reversal_original(seeded_db):
    """短周期报表按列归集跨期冲销，不加载整条流水对象。"""
    original = create_cashflow(
        seeded_db, pool_id=1, occurred_on=date(2026, 9, 20), direction="OUT",
        accounting_attribute="OPERATING_EXPENSE", category="OFFICE",
        amount=Decimal("80"), actor="pytest",
    )
    reverse_cashflow(
        seeded_db, original.id, reversed_on=D, actor="pytest", reason="跨期冲销",
    )
    create_cashflow(
        seeded_db, pool_id=1, occurred_on=D, direction="OUT",
        accounting_attribute="OPERATING_EXPENSE", category="OFFICE",
        amount=Decimal("30"), actor="pytest",
    )
    for day in (date(2026, 9, 1), date(2026, 11, 1)):
        create_cashflow(
            seeded_db, pool_id=1, occurred_on=day, direction="OUT",
            accounting_attribute="OPERATING_EXPENSE", category="OFFICE",
            amount=Decimal("10"), actor="pytest",
        )
    seeded_db.flush()
    seeded_db.expunge_all()
    loaded_flow_nos = set()

    def record_load(_session, instance):
        if isinstance(instance, Cashflow):
            loaded_flow_nos.add(instance.flow_no)

    event.listen(seeded_db, "loaded_as_persistent", record_load)
    try:
        report = monthly_pnl_report(
            seeded_db, from_date=date(2026, 10, 1), to_date=date(2026, 10, 31),
        )
    finally:
        event.remove(seeded_db, "loaded_as_persistent", record_load)

    assert report["total"]["operating_expense"] == Decimal("-50.00")
    assert [row["month"] for row in report["items"]] == ["2026-10"]
    assert report["total"]["recognized_income"] == Decimal("0.00")
    assert report["total"]["recognized_expense"] == Decimal("0.00")
    assert report["total"]["net_profit"] == Decimal("0.00")
    assert not loaded_flow_nos


def test_monthly_operating_cost_reversals_follow_original_expense(seeded_db):
    """跨月冲销只冲减当初计入运营费用的支出，保留押金重分类和收入的原有归属。"""
    previous = date(2026, 9, 28)
    for direction, attribute, source, amount in (
        ("OUT", "OPERATING_EXPENSE", "MANUAL", "30"),
        ("OUT", "DEPOSIT", "DEPOSIT", "50"),
        ("IN", "SELF_REVENUE", "MANUAL", "20"),
    ):
        flow = _flow(seeded_db, direction=direction, amount=amount,
                     accounting_attribute=attribute, category="OPERATING_COST")
        flow.occurred_on = previous
        flow.source_type = source
        seeded_db.flush()
        reverse_cashflow(seeded_db, flow.id, reversed_on=D, actor="pytest", reason="跨月冲销")

    before = monthly_pnl_report(seeded_db, from_date=previous, to_date=previous)["total"]
    after = monthly_pnl_report(seeded_db, from_date=D, to_date=D)["total"]
    assert before["operating_expense"] == Decimal("30")
    assert after["operating_expense"] == Decimal("-30")
    assert before["studio_net"] == after["studio_net"] == Decimal("0")
    assert before["operating_profit"] == after["operating_profit"] == Decimal("0")
    assert before["net_profit"] == Decimal("0.00")
    assert after["net_profit"] == Decimal("0.00")


def test_order_report_date_refresh_rebuild_and_detail_fallback(seeded_db):
    from datetime import timedelta
    from sqlalchemy import select, text
    from app.domain.trade_models.order import OrderEvent
    from app.domain.trade_models.order_report_dates import OrderReportDate

    oid = _bare_order(seeded_db)
    read = select(OrderReportDate.profit_day, OrderReportDate.allocation_day).where(OrderReportDate.order_id == oid)
    assert seeded_db.execute(read).one() == (D, D)
    later = D + timedelta(days=32)
    seeded_db.execute(OrderEvent.__table__.update().where(
        OrderEvent.order_id == oid, OrderEvent.event_type == "SELL").values(occurred_on=later))
    assert seeded_db.execute(read).one() == (later, later)
    before = monthly_pnl_report(seeded_db, from_date=later, to_date=later)
    seeded_db.execute(text("ALTER TABLE order_events DISABLE TRIGGER report_date_order_events_update"))
    seeded_db.execute(text("UPDATE order_report_dates SET profit_day=NULL WHERE order_id=:id"), {"id": oid})
    assert monthly_pnl_report(seeded_db, from_date=later, to_date=later) == before
    seeded_db.execute(text("SELECT refresh_order_report_dates(NULL)"))
    seeded_db.execute(text("ALTER TABLE order_events ENABLE TRIGGER report_date_order_events_update"))
    assert seeded_db.execute(read).one() == (later, later)
    assert monthly_pnl_report(seeded_db, from_date=later, to_date=later) == before


def test_report_date_mixed_team_sale_uses_only_visible_events(seeded_db):
    from sqlalchemy import select, text
    from app.core.security import CurrentUser
    from app.domain.trade_models.order_report_dates import OrderReportDate
    from app.domain.users import Team
    from app.shared.team_scope import bind_team
    from app.operations.reports.profit import order_profit_detail

    oid = _bare_order(seeded_db)
    teams = [Team(code=f"dates-{uuid4().hex[:8]}", name="日期验证") for _ in range(2)]
    seeded_db.add_all(teams)
    seeded_db.flush()
    first, second = [team.id for team in teams]
    seeded_db.execute(text("UPDATE orders SET team_id=:team WHERE id=:id"), {"team": first, "id": oid})
    seeded_db.execute(text("UPDATE order_events SET team_id=:team WHERE order_id=:id"), {"team": second, "id": oid})
    assert seeded_db.scalar(select(OrderReportDate.mixed_scope).where(OrderReportDate.order_id == oid))
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    bind_team(seeded_db, first, actor=user)
    assert order_profit_detail(seeded_db, user=user, from_date=D, to_date=D)["items"] == []
