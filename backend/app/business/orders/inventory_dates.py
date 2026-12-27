"""按登记顺序还原库存周期，核对全款售出和实际退出库存的业务日。"""
from collections.abc import Sequence
from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session, load_only

from app.business.shared.installments.sale_dates import latest_termination_day
from app.business.shared.listing_state import check_listing_intervals
from app.core.errors import Validation
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent


def inventory_events(db: Session, order_id: int) -> Sequence[OrderEvent]:
    """同一次编辑共用按登记顺序排列的有效买入、售出、退款、交付和寄售事件。"""
    return db.scalars(select(OrderEvent).options(load_only(
        OrderEvent.id, OrderEvent.event_type, OrderEvent.occurred_on, OrderEvent.offset_event_id,
        OrderEvent.is_posted, OrderEvent.form_extra,
    )).where(OrderEvent.order_id == order_id, OrderEvent.is_posted.is_(True),
             OrderEvent.event_type.in_(("BUY", "SELL", "CANCEL", "DELIVER", "OPERATE"))).order_by(OrderEvent.id)).all()


def _check(day: date, action: str, entered: date, returned: date | None, terminated: date | None = None) -> None:
    for boundary, label in ((terminated, "上一份分期合约的终止日期"), (returned, "上次退款回库日期"), (entered, "入库日期")):
        if boundary and day < boundary:
            raise Validation(f"{action}日期不能早于{label}", details={"field": "occurred_on"})


def _check_repurchase(day: date, previous_sale: date | None, returned: date | None) -> None:
    if returned and day < returned:
        raise Validation("重新买入日期不能早于上次退款回库日期")
    if previous_sale is not None and day < previous_sale:
        raise Validation("重新买入日期不能早于上次售出日期", details={"field": "occurred_on"})


def validate_inventory_dates(
    db: Session, order: Order, *, sale_on: date | None = None, exit_on: date | None = None,
    exit_at: datetime | None = None, installment_sale: bool = False,
    events: Sequence[OrderEvent] | None = None, buy_on: date | None = None, listing_id: int | None = None,
) -> None:
    """登记时只核对新动作。编辑时以同一事务内最终日期核对前后交易，允许当日回库再售。"""
    editing = sale_on is None and exit_on is None and buy_on is None and listing_id is None
    if events is None:
        events = inventory_events(db, order.id)
    last_buy = next((item for item in reversed(events) if item.event_type == "BUY"), None)
    account = db.get(Account, order.account_id) if order.account_id is not None else None
    entry = account.inventory_entry_at if account else None
    # 建单默认写入时间不能当作补录交易的业务日。明确登记的当前入库时间不约束历史轮次。
    explicit = entry.date() if entry and entry != order.created_at.replace(microsecond=0) else None
    entered = order.trade_date
    if last_buy is None and account:
        entered = account.buy_date or entered
        if explicit:
            entered = max(entered, explicit)

    current_sale = returned = purchase_refund = previous_sale = None
    latest_listing = None
    originals = {}
    for event in events:
        if event.event_type in {"BUY", "SELL"}:
            originals[event.id] = event.occurred_on
        if event.event_type == "BUY":
            if editing:
                _check_repurchase(event.occurred_on, previous_sale, returned)
            entered = event.occurred_on
            if event is last_buy and explicit:
                entered = max(entered, explicit)
            # 连续追加买入也不能抹去既有回库边界。
            current_sale = purchase_refund = None
        elif event.event_type == "SELL":
            if editing and latest_listing and event.occurred_on < latest_listing:
                raise Validation("售出日期不能早于本轮上架日期")
            latest_listing = None
            current_sale = event.id
            previous_sale = event.occurred_on
            # 分期终止前再售由共享的合约日期校验处理。
            if editing and (event.form_extra or {}).get("sale_mode") != "INSTALLMENT":
                _check(event.occurred_on, "全款售出", entered, returned)
            returned = None
        elif event.event_type == "OPERATE" and (event.form_extra or {}).get("operation_type") == "CONSIGNMENT":
            latest_listing = max(latest_listing, event.occurred_on) if latest_listing else event.occurred_on
            if editing or event.id == listing_id:
                _check(event.occurred_on, "上架", entered, returned,
                       latest_termination_day(db, order.id) if event.id == listing_id else None)
        elif event.event_type == "CANCEL":
            if editing and event.offset_event_id in originals and event.occurred_on < originals[event.offset_event_id]:
                raise Validation("退款日期不能早于原交易")
            if current_sale is not None and event.offset_event_id == current_sale:
                returned = event.occurred_on
                # 已确认退货后补退的只是差额。后续流水不得再次改变回库日期。
                if (event.form_extra or {}).get("sale_cancel_finalized"):
                    current_sale = None
            elif last_buy and event.offset_event_id == last_buy.id:
                purchase_refund = event.occurred_on

    if buy_on is not None:
        _check_repurchase(buy_on, previous_sale, returned)
        terminated = latest_termination_day(db, order.id)
        if terminated and buy_on < terminated:
            raise Validation("重新买入日期不能早于上一份分期合约的终止日期")
    if sale_on is not None:
        if latest_listing and sale_on < latest_listing:
            raise Validation("售出日期不能早于本轮上架日期")
        if not installment_sale:
            _check(sale_on, "全款售出", entered, returned)
    if editing and order.status == "CANCELLED":
        stamp = (order.form_extra or {}).get("platform_unlisted_at")
        if stamp:
            try:
                exit_at = datetime.fromisoformat(stamp)
                exit_on = exit_at.date()
                if len(stamp) == 10:
                    exit_at = None
            except (TypeError, ValueError) as exc:
                raise Validation("库存退出日期无效，请先核对") from exc
        else:
            exit_on = purchase_refund
    if editing or listing_id is not None or exit_on is not None:
        check_listing_intervals(events, exit_on, exit_at)
    if exit_on is not None:
        action = "本系统下架" if order.order_type == "DG" else "取消入库"
        _check(exit_on, action, entered, returned, latest_termination_day(db, order.id))
