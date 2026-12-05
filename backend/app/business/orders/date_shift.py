"""订单业务日期变更后的关联账期平移。"""
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.errors import Conflict
from app.shared.order_sale import latest_sale_event
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord
from app.domain.trade_models.installment import Installment, InstallmentDisposition, InstallmentSchedule
from app.domain.trade_models.order import Order, OrderEvent


def _shift_extra_times(extra: dict, keys: tuple[str, ...], shift: timedelta) -> dict:
    result = dict(extra)
    for key in keys:
        value = result.get(key)
        if isinstance(value, str):
            try:
                result[key] = (datetime.fromisoformat(value) + shift).isoformat()
            except ValueError:
                pass  # 保留无法识别的历史值。
    return result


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
    # 分期收款和交付先锁合约；本路径已持有订单锁，遇到在办业务时退出，避免反向等待。
    try:
        contracts = session.scalars(
            select(Installment).where(Installment.order_id == order.id).order_by(Installment.id)
            .with_for_update(nowait=True).execution_options(populate_existing=True)
        ).all()
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict("分期合约正在更新，请稍后重试修改订单日期") from exc
        raise
    if order.status == "CANCELLED" and (order.form_extra or {}).get("platform_unlisted_at"):
        order.form_extra = _shift_extra_times(order.form_extra, ("platform_unlisted_at",), shift)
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
            keys = ("listed_at", "platform_unlisted_at") if event.event_type == "OPERATE" else ("historical_sale_at",)
            event.form_extra = _shift_extra_times(event.form_extra, keys, shift)
        event.updated_by = actor
    latest_sale = latest_sale_event(order.order_type, (event for event in events if event.is_posted))
    if latest_sale:
        from app.business.profit_allocation.rules import assign_sale_rule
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

    for contract in contracts:
        if contract.delivered_on is not None:
            contract.delivered_on += shift
            contract.updated_by = actor
    if contracts:
        schedules = session.scalars(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id.in_([contract.id for contract in contracts]),
            InstallmentSchedule.received_on.is_not(None),
        ).with_for_update().execution_options(populate_existing=True)).all()
        for schedule in schedules:
            schedule.received_on += shift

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
    buy = max((event for event in events if event.event_type == "BUY" and event.is_posted),
              key=lambda event: event.id, default=None)
    if order.account_id is not None and delta:
        account = session.get(Account, order.account_id)
        if account is not None:
            if buy is not None:
                account.inventory_entry_at = business_timestamp(buy.occurred_on, buy.posted_at or buy.created_at)
                if account.buy_date is not None:
                    account.buy_date += shift
            else:
                account.inventory_entry_at = business_timestamp(new_trade_date, order.created_at)
            account.updated_by = actor

    return {
        "shifted_days": delta,
        "shifted_events": len(events),
        "shifted_cashflows": len(flows),
        "shifted_deposits": len(deposits),
        "shifted_bad_debts": len(dispositions),
        "shifted_rebates": len(rebates),
    }
