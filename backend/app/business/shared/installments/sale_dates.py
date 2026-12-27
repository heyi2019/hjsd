"""分期售出、终止后全款再售与订单改期共用的库存周期校验。"""
from collections.abc import Sequence
from datetime import date

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.business.shared.installments.payments import reversed_cashflow_condition
from app.core.errors import Validation
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


def termination_days(db: Session, contracts: Sequence[Installment]) -> dict[str, date]:
    numbers = {item.inst_no for item in contracts if item.status == "CANCELLED"}
    if not numbers:
        return {}
    # 整单改期同步业务动作和退款流水；两者都缺失时才取原始终止审计。
    team_id = contracts[0].team_id
    op = BusinessOperationOperator
    days = {number: stamp.date() for number, stamp in db.execute(select(op.entity_id, op.occurred_at).where(
        op.team_id == team_id, op.entity_type == "installment", op.entity_id.in_(numbers), op.operation_key == "CANCEL",
    ))}
    missing = numbers - days.keys()
    if missing:
        days.update(db.execute(select(Cashflow.source_id, func.max(Cashflow.occurred_on)).where(
            Cashflow.order_id == contracts[0].order_id, Cashflow.source_type == "INSTALLMENT",
            Cashflow.source_id.in_(missing), Cashflow.category == "REFUND", Cashflow.direction == "OUT",
            Cashflow.deleted_at.is_(None), ~reversed_cashflow_condition(),
        ).group_by(Cashflow.source_id)).all())
        missing = numbers - days.keys()
    if missing:
        for number, occurred in db.execute(select(
            AuditLog.entity_id, AuditLog.after_json["occurred_on"].as_string(),
        ).where(AuditLog.team_id == team_id, AuditLog.entity_type == "installment", AuditLog.entity_id.in_(missing),
                AuditLog.action == "INSTALLMENT_CANCEL")):
            if occurred:
                try:
                    days[number] = date.fromisoformat(occurred)
                except ValueError as exc:
                    raise Validation(f"合约 {number} 的历史终止日期无效，请先核对") from exc
    return days


def _check_full_resale(sale: date, terminated: date | None, returned: date | None = None) -> None:
    if terminated and sale < terminated:
        raise Validation("全款再售日期不能早于上一份分期合约的终止日期")
    if returned and sale < returned:
        raise Validation("全款再售日期不能早于上次退款回库日期")


def _inventory_history(db: Session, order_id: int):
    """按登记顺序还原每次售出前的实际回库日期，退货后的补退款不再变更库存。"""
    events = db.execute(select(
        OrderEvent.id, OrderEvent.event_no, OrderEvent.event_type, OrderEvent.occurred_on,
        OrderEvent.form_extra["sale_mode"].as_string().label("mode"), OrderEvent.offset_event_id,
        OrderEvent.source_type, OrderEvent.form_extra["sale_cancel_finalized"].as_boolean().label("finalized"),
    ).where(OrderEvent.order_id == order_id, OrderEvent.is_posted.is_(True),
            or_(OrderEvent.event_type.in_(("BUY", "SELL", "CANCEL")),
                and_(OrderEvent.event_type == "OPERATE",
                     OrderEvent.form_extra["operation_type"].as_string() == "CONSIGNMENT")),
    ).order_by(OrderEvent.id)).all()
    latest_sale = returned = None
    before_sale = {}
    for event in events:
        if event.event_type == "BUY":
            latest_sale = None
        elif event.event_type == "SELL":
            before_sale[event.id] = returned
            latest_sale = event.id
        elif event.offset_event_id and event.offset_event_id == latest_sale:
            returned = event.occurred_on
            if event.finalized:
                latest_sale = None
    return events, before_sale, returned


def _check_stock_day(kind: str, day: date, terminated: date | None) -> None:
    if terminated and day < terminated:
        label = "重新买入" if kind == "BUY" else "上架"
        raise Validation(f"{label}日期不能早于上一份分期合约的终止日期")


def _check_incomplete_history(db: Session, contracts: Sequence[Installment], full_sales: dict[str, date],
                              stock_actions: dict[str, tuple[str, date]], ended: dict[str, date]) -> None:
    """缺少分期售出事件时，按审计顺序识别终止后的全款、重新买入和上架。"""
    if not ended or not (full_sales or stock_actions):
        return
    previous = None
    for action, number in db.execute(select(AuditLog.action, AuditLog.entity_id).where(
        AuditLog.team_id == contracts[0].team_id,
        or_(and_(AuditLog.entity_type == "installment", AuditLog.entity_id.in_(ended),
                 AuditLog.action.in_(("INSTALLMENT_CREATE", "INSTALLMENT_CANCEL"))),
            and_(AuditLog.entity_type == "order_event", AuditLog.entity_id.in_(full_sales.keys() | stock_actions.keys()),
                 AuditLog.action == "EVENT_POST")),
    ).order_by(AuditLog.id)):
        if action != "EVENT_POST":
            previous = ended[number]
        elif number in full_sales:
            _check_full_resale(full_sales[number], previous)
        else:
            kind, day = stock_actions[number]
            _check_stock_day(kind, day, previous)
    # 未留业务审计时，仍可确定当前已完成的全款售出发生在末份终止合约之后。
    latest = contracts[-1]
    if full_sales and latest.status == "CANCELLED" and db.scalar(select(Order.status).where(Order.id == latest.order_id)) == "COMPLETED":
        _check_full_resale(next(reversed(full_sales.values())), ended.get(latest.inst_no))


def latest_termination_day(db: Session, order_id: int) -> date | None:
    """全款再售和退出库存共用最近一份已终止合约的业务日。"""
    previous = db.scalar(select(Installment).where(
        Installment.order_id == order_id, Installment.status == "CANCELLED",
    ).order_by(Installment.id.desc()).limit(1))
    return termination_days(db, [previous]).get(previous.inst_no) if previous else None


def validate_full_resale(db: Session, order_id: int, sale: date) -> None:
    """新登记的全款售出在该订单所有已终止合约之后。"""
    previous = db.scalar(select(Installment).where(
        Installment.order_id == order_id, Installment.status == "CANCELLED",
    ).order_by(Installment.id.desc()).limit(1))
    if previous:
        _, _, returned = _inventory_history(db, order_id)
        _check_full_resale(sale, termination_days(db, [previous]).get(previous.inst_no), returned)


def validate_installment_sale_dates(db: Session, order_id: int, contracts: Sequence[Installment],
                                    sold: dict[int, date]) -> dict[str, date]:
    """按登记顺序还原各次售出前的入库、退回及分期终止，允许同日再售。"""
    if not contracts:
        return {}
    events, before_sale, _ = _inventory_history(db, order_id)
    # 仅最后一个库存周期可以参考当前账号入库时间，不能反过来约束更早的合约。
    entry = db.scalar(select(Account.inventory_entry_at).join(Order, Order.account_id == Account.id)
                      .where(Order.id == order_id))
    last_buy = max((row.id for row in events if row.event_type == "BUY"), default=0)
    bounds = []
    full_resales = []
    stock_actions = []
    bought = None
    recovery = False
    for event in events:
        if event.event_type in {"BUY", "OPERATE"}:
            stock_actions.append((len(bounds) - 1, event.event_no, event.event_type, event.occurred_on))
        if event.event_type == "BUY":
            bought, recovery = event.occurred_on, event.source_type == "INSTALLMENT_RECOVERY"
        elif event.event_type == "SELL":
            returned = before_sale[event.id]
            if event.mode == "INSTALLMENT":
                if event.id > last_buy and entry and (not bought or bought < entry.date()):
                    bought = entry.date()
                bounds.append((bought, returned, recovery))
            else:
                full_resales.append((len(bounds) - 1, event.event_no, event.occurred_on, returned))
    # 只有合约与事件逐一对应时才配对历史数据。末份在履行合约必然对应最近分期售出。
    checks = dict(zip((c.id for c in contracts), bounds)) if len(contracts) == len(bounds) else {}
    if bounds and contracts[-1].status != "CANCELLED":
        checks[contracts[-1].id] = bounds[-1]
    ended = termination_days(db, contracts)
    if len(contracts) == len(bounds):
        for index, _, kind, day in stock_actions:
            if index >= 0:
                _check_stock_day(kind, day, ended.get(contracts[index].inst_no))
    for index, _, day, returned in full_resales:
        # 只用当时上一份分期约束全款售出，不套用后来才签订的合约。
        previous = ended.get(contracts[index].inst_no) if index >= 0 and len(contracts) == len(bounds) else None
        _check_full_resale(day, previous, returned)
    if len(contracts) != len(bounds):
        _check_incomplete_history(db, contracts, {number: day for _, number, day, _ in full_resales},
                                  {number: (kind, day) for _, number, kind, day in stock_actions}, ended)
    previous_end = None
    for item in contracts:
        sale = sold.get(item.id)
        if sale:
            bought, returned, recovery = checks.get(item.id, (None, None, False))
            if bought and sale < bought:
                raise Validation("回收账号转售日不能早于回收日" if recovery else "分期售出日期不能早于入库日期")
            if returned and sale < returned:
                raise Validation("分期售出日期不能早于上次退款回库日期")
            if previous_end and sale < previous_end:
                raise Validation("分期售出日期不能早于上一份合约的终止日期")
        if item.inst_no in ended:
            previous_end = ended[item.inst_no]
    return ended
