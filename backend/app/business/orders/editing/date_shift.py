"""订单业务日期变更后的关联账期平移。"""
from datetime import date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.business.shared.installment_operation_keys import operation_action, payment_key
from app.business.shared.order_detail.timestamps import business_timestamp
from app.business.shared.order_detail.funding_access import can_change_funding
from app.core.errors import Conflict, PermissionDenied
from app.core.security import CurrentUser
from app.domain.foundation import BusinessOperationOperator, Pool
from app.shared.orders.order_sale import latest_sale_event
from app.business.shared.recovered_sale import reconcile_resale
from .recovery_dates import shift_recovery_entry, shift_source_recovery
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
    user: CurrentUser | None,
    new_trade_date: date,
) -> dict[str, int]:
    """成交日期变更时按天数差平移账期，并按新成交日重取规则快照。

    用「天数差」而不是把每个 occurred_on 统一改成新日期：保留事件之间的相对
    时间关系（成交日后第 3 天的收款，改日期后仍是第 3 天）。
    分期合约的 first_due_on / 期次 due_on 属客户还款计划，不随单据日期平移。
    """
    delta = (new_trade_date - order.trade_date).days
    shift = timedelta(days=delta)
    # 与分期写入统一按订单、合约的顺序加锁，遇到在办业务及时退出。
    try:
        contracts = session.scalars(
            select(Installment).where(Installment.order_id == order.id).order_by(Installment.id)
            .with_for_update(nowait=True).execution_options(populate_existing=True)
        ).all()
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict("分期合约正在更新，请稍后重试修改订单日期") from exc
        raise
    # 与流水编辑、对账保持同一账户锁顺序。先锁账户再锁流水。
    pool_ids = select(Cashflow.pool_id).where(Cashflow.order_id == order.id)
    session.scalars(select(Pool.id).where(Pool.id.in_(pool_ids)).order_by(Pool.id).with_for_update(key_share=True)).all()
    deposits = session.scalars(
        select(Deposit).where(Deposit.source_order_id == order.id).order_by(Deposit.id)
        .with_for_update().execution_options(populate_existing=True)
    ).all()
    events = session.scalars(
        select(OrderEvent).where(OrderEvent.order_id == order.id)
    ).all()
    flows = session.scalars(
        select(Cashflow).where(Cashflow.order_id == order.id).order_by(Cashflow.id)
        .with_for_update().execution_options(populate_existing=True)
    ).all()

    if user is not None and (
        any(not can_change_funding(user, flow.source_type, flow.pool_id, flow.category) for flow in flows)
        or any(not can_change_funding(user, "DEPOSIT", dep.pool_id) for dep in deposits)
        or any(not user.can_change_action(event.event_type) for event in events)
        or any(event.pool_id is not None and not user.can_see_pool(event.pool_id) for event in events)
    ):
        raise PermissionDenied("无权调整全部关联资金记录的日期")
    if order.status == "CANCELLED" and (order.form_extra or {}).get("platform_unlisted_at"):
        order.form_extra = _shift_extra_times(order.form_extra, ("platform_unlisted_at",), shift)
    for event in events:
        event.occurred_on = event.occurred_on + shift
        if event.event_type in {"OPERATE", "SELL"} and event.form_extra:
            keys = ("listed_at", "platform_unlisted_at") if event.event_type == "OPERATE" else ("historical_sale_at",)
            event.form_extra = _shift_extra_times(event.form_extra, keys, shift)
        event.updated_by = actor
    latest_sale = latest_sale_event(order.order_type, (event for event in events if event.is_posted))
    for flow in flows:
        flow.occurred_on = flow.occurred_on + shift
        flow.updated_by = actor
    for deposit in deposits:
        for field in ("paid_on", "expected_release_on", "released_on", "lost_on"):
            value = getattr(deposit, field)
            if value is not None:
                setattr(deposit, field, value + shift)
        deposit.updated_by = actor

    if contracts or deposits:
        _shift_operations(session, contracts, deposits, flows, shift, actor)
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
        .where(Installment.order_id == order.id, InstallmentDisposition.action == "RECOVER")
    ).all()
    for disposition in dispositions:
        if disposition.occurred_on is not None:
            shift_recovery_entry(session, disposition, disposition.occurred_on + shift, actor, user)
    recovered_buy = next((e for e in events if e.source_type == "INSTALLMENT_RECOVERY" and e.is_posted), None)
    if recovered_buy is not None:
        shift_source_recovery(session, order, recovered_buy.occurred_on, actor, user)
        session.flush()
        reconcile_resale(session, order, actor)

    # 同步登记日期与上方已平移的返点事件、收入流水，保持三者归期一致。
    rebates = session.scalars(
        select(RebateRecord).where(RebateRecord.source_order_id == order.id)
    ).all()
    for rebate in rebates:
        if rebate.collected_on is not None:
            rebate.collected_on = rebate.collected_on + shift
            rebate.updated_by = actor

    # 买入日与入库时间跟随本单最后一次有效买入，保留相对成交日的偏移。
    # 只在「本单确有已过账 BUY 事件」时同步：同一账号的 SELL 单平移不应改动买入日期。
    buy = max((event for event in events if event.event_type == "BUY" and event.is_posted),
              key=lambda event: event.id, default=None)
    if order.account_id is not None and delta:
        account = session.get(Account, order.account_id)
        if account is not None:
            if buy is not None:
                account.inventory_entry_at = business_timestamp(buy.occurred_on, buy.posted_at or buy.created_at)
                account.buy_date = buy.occurred_on
            else:
                account.inventory_entry_at = business_timestamp(new_trade_date, order.created_at)
            account.updated_by = actor

    if latest_sale:
        from app.business.profit_allocation.rules import assign_sale_rule
        session.flush()
        assign_sale_rule(session, order, latest_sale.occurred_on)

    return {
        "shifted_days": delta,
        "shifted_events": len(events),
        "shifted_cashflows": len(flows),
        "shifted_deposits": len(deposits),
        "shifted_bad_debts": len(dispositions),
        "shifted_rebates": len(rebates),
    }


def _shift_operations(session: Session, contracts: list[Installment], deposits: list[Deposit],
                      flows: list[Cashflow], shift: timedelta, actor: str) -> None:
    """有流水的动作取已平移的业务日。保留原登记时分，展期、减免审计时间不变。"""
    numbers = {item.inst_no for item in contracts}
    deposit_ids = {str(item.id) for item in deposits}
    rows = session.scalars(select(BusinessOperationOperator).where(
        ((BusinessOperationOperator.entity_type == "installment") & BusinessOperationOperator.entity_id.in_(numbers))
        | ((BusinessOperationOperator.entity_type == "deposit") & BusinessOperationOperator.entity_id.in_(deposit_ids))
    ).with_for_update()).all()
    payments = {}
    days = {}
    for flow in flows:
        if flow.source_type == "INSTALLMENT":
            if flow.category == "INSTALLMENT_PAYMENT":
                payments[flow.source_id, flow.flow_no] = flow.occurred_on
            elif flow.category == "REFUND":
                days["installment", flow.source_id, "CANCEL"] = flow.occurred_on
        elif flow.source_type == "DEPOSIT":
            key = {"DEPOSIT_HOLD": "CREATE", "DEPOSIT_RELEASE": "RELEASE", "DEPOSIT_CANCEL": "CANCEL"}.get(flow.category, "LOSS")
            days["deposit", flow.source_id, key] = flow.occurred_on
    for row in rows:
        action = operation_action(row.operation_key)
        if action not in {"CREATE", "PAY", "CANCEL", "RELEASE", "LOSS", "DELIVER", "RECOVER", "SETTLE", "CONFIRM_RECOVERY"}:
            continue
        day = days.get((row.entity_type, row.entity_id, action))
        if action == "PAY" and (flow_no := payment_key(row.operation_key).flow_no):
            day = payments.get((row.entity_id, flow_no))
        row.occurred_at = business_timestamp(day, row.occurred_at) if day else row.occurred_at + shift
        row.updated_by = actor
