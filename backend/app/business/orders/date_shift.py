"""订单业务日期变更后的关联账期平移。"""
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord
from app.domain.trade_models.installment import Installment, InstallmentDisposition
from app.domain.trade_models.order import Order, OrderEvent


def shift_accounting_dates(
    session: Session,
    order: Order,
    *,
    actor: str,
    new_trade_date: date,
) -> dict[str, int]:
    """成交日期变更时按天数差平移账期，并按新成交日重取规则快照。

    用「天数差」而不是把每个 occurred_on 统一改成新日期：保留事件之间的相对
    时间关系（成交日后第 3 天的收款，改日期后仍是第 3 天）。
    分期合约的 first_due_on / 期次 due_on 属客户还款计划，不随单据日期平移。
    """
    delta = (new_trade_date - order.trade_date).days
    shift = timedelta(days=delta)
    deposits = session.scalars(
        select(Deposit).where(Deposit.source_order_id == order.id).order_by(Deposit.id)
        .with_for_update().execution_options(populate_existing=True)
    ).all()
    events = session.scalars(
        select(OrderEvent).where(OrderEvent.order_id == order.id)
    ).all()
    flows = session.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id)
    ).all()

    for event in events:
        event.occurred_on = event.occurred_on + shift
        if event.event_type in {"OPERATE", "SELL"} and event.form_extra:
            extra = dict(event.form_extra)
            keys = ("listed_at", "platform_unlisted_at") if event.event_type == "OPERATE" else ("historical_sale_at",)
            for key in keys:
                value = extra.get(key)
                if isinstance(value, str):
                    try:
                        extra[key] = (datetime.fromisoformat(value) + shift).isoformat()
                    except ValueError:
                        pass  # 保留无法识别的历史值，不影响订单其他账期。
            event.form_extra = extra
        event.updated_by = actor
    sale_events = [event for event in events if event.event_type == "SELL" and event.is_posted]
    if sale_events:
        from app.business.profit_allocation.rules import assign_sale_rule
        latest_sale = max(sale_events, key=lambda event: event.id) if order.order_type in IN_STOCK_ORDER_TYPES else max(
            sale_events, key=lambda event: (event.occurred_on, event.id)
        )
        assign_sale_rule(session, order, latest_sale.occurred_on)
    for flow in flows:
        flow.occurred_on = flow.occurred_on + shift
        flow.updated_by = actor
    for deposit in deposits:
        for field in ("paid_on", "expected_release_on", "released_on", "lost_on"):
            value = getattr(deposit, field)
            if value is not None:
                setattr(deposit, field, value + shift)
        deposit.updated_by = actor

    # #6 分期坏账按回收处置日（InstallmentDisposition.occurred_on）归期；
    # 只平移事件与流水会让坏账留在旧月份，跨期口径撕裂。
    dispositions = session.scalars(
        select(InstallmentDisposition)
        .join(Installment, Installment.id == InstallmentDisposition.installment_id)
        .where(Installment.order_id == order.id)
    ).all()
    for disposition in dispositions:
        if disposition.occurred_on is not None:
            disposition.occurred_on = disposition.occurred_on + shift
            disposition.updated_by = actor

    # #7 旧模型返点按 collected_on 归期；新模型返点走 REBATE 事件
    # （已在上面 events 平移），此处覆盖旧模型无事件的返点记录。
    rebates = session.scalars(
        select(RebateRecord).where(RebateRecord.source_order_id == order.id)
    ).all()
    for rebate in rebates:
        if rebate.collected_on is not None:
            rebate.collected_on = rebate.collected_on + shift
            rebate.updated_by = actor

    # #18 账号 buy_date 在 BUY 时被置为 order.trade_date（events_rules._apply_account_effect），
    # 成交日期平移后须同步，否则账号台账「买入日期」与订单成交日期脱节。
    # 只在「本单确有已过账 BUY 事件」时同步：同一账号的 SELL 单平移不应改动买入日期。
    has_posted_buy = any(
        e.event_type == "BUY" and e.is_posted for e in events
    )
    if order.account_id is not None and delta != 0 and has_posted_buy:
        account = session.get(Account, order.account_id)
        if account is not None and account.buy_date is not None:
            account.buy_date = account.buy_date + shift
            account.updated_by = actor

    return {
        "shifted_days": delta,
        "shifted_events": len(events),
        "shifted_cashflows": len(flows),
        "shifted_deposits": len(deposits),
        "shifted_bad_debts": len(dispositions),
        "shifted_rebates": len(rebates),
    }
