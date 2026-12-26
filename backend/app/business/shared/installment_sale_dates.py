"""分期售出、终止后全款再售与订单改期共用的库存周期校验。"""
from collections.abc import Sequence
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.shared.installment_payments import reversed_cashflow_condition
from app.core.errors import Validation
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


def _termination_days(db: Session, contracts: Sequence[Installment]) -> dict[str, date]:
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


def _check_full_resale(sale: date, terminated: date | None) -> None:
    if terminated and sale < terminated:
        raise Validation("全款再售日期不能早于上一份分期合约的终止日期")


def latest_termination_day(db: Session, order_id: int) -> date | None:
    """全款再售和退出库存共用最近一份已终止合约的业务日。"""
    previous = db.scalar(select(Installment).where(
        Installment.order_id == order_id, Installment.status == "CANCELLED",
    ).order_by(Installment.id.desc()).limit(1))
    return _termination_days(db, [previous]).get(previous.inst_no) if previous else None


def validate_full_resale(db: Session, order_id: int, sale: date) -> None:
    """新登记的全款售出在该订单所有已终止合约之后。"""
    _check_full_resale(sale, latest_termination_day(db, order_id))


def validate_installment_sale_dates(db: Session, order_id: int, contracts: Sequence[Installment],
                                    sold: dict[int, date]) -> None:
    """按登记顺序还原各次售出前的入库、退回及分期终止，允许同日再售。"""
    if not sold:
        return
    events = db.execute(select(
        OrderEvent.id, OrderEvent.event_type, OrderEvent.occurred_on,
        OrderEvent.form_extra["sale_mode"].as_string(), OrderEvent.offset_event_id, OrderEvent.source_type,
        OrderEvent.form_extra["sale_cancel_finalized"].as_boolean(),
    ).where(OrderEvent.order_id == order_id, OrderEvent.is_posted.is_(True),
            OrderEvent.event_type.in_(("BUY", "SELL", "CANCEL"))).order_by(OrderEvent.id)).all()
    # 仅最后一个库存周期可以参考当前账号入库时间，不能反过来约束更早的合约。
    entry = db.scalar(select(Account.inventory_entry_at).join(Order, Order.account_id == Account.id)
                      .where(Order.id == order_id))
    last_buy = max((row.id for row in events if row.event_type == "BUY"), default=0)
    latest_sale = None
    bounds = []
    full_resales = []
    bought = returned = None
    recovery = False
    for event_id, kind, day, mode, original, source, finalized in events:
        if kind == "BUY":
            bought, recovery = day, source == "INSTALLMENT_RECOVERY"
            latest_sale = None
        elif kind == "CANCEL" and original and original == latest_sale:
            returned = day
            # 已退货后的补退款仅影响资金，不再次回库。
            if finalized:
                latest_sale = None
        elif kind == "SELL":
            latest_sale = event_id
            if mode == "INSTALLMENT":
                if event_id > last_buy and entry and (not bought or bought < entry.date()):
                    bought = entry.date()
                bounds.append((bought, returned, recovery))
            elif bounds:
                # 按登记顺序关联当时的前一份分期，后续再签的合约不约束更早的全款售出。
                full_resales.append((len(bounds) - 1, day))
    # 只有合约与事件逐一对应时才配对历史数据。末份在履行合约必然对应最近分期售出。
    checks = dict(zip((c.id for c in contracts), bounds)) if len(contracts) == len(bounds) else {}
    if bounds and contracts[-1].status != "CANCELLED":
        checks[contracts[-1].id] = bounds[-1]
    ended = _termination_days(db, contracts)
    if len(contracts) == len(bounds):
        for index, day in full_resales:
            _check_full_resale(day, ended.get(contracts[index].inst_no))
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
