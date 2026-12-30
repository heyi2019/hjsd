"""订单利润核算日期，供订单台账、经营报表和客户利润共用。"""
from sqlalchemy import Date, and_, case, cast, exists, func, or_, select

from sqlalchemy.orm import aliased

from app.domain.enums import AccountStatus, AuditAction, CONSIGNMENT_ORDER_TYPE, EventType, InstallmentStatus, InventoryStatus, InventoryType, OrderStatus
from app.domain.foundation import AuditLog
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_noncash import has_recovery_cost
from app.shared.orders.order_sale import recognized_sale_date_expression


def pending_installment_expression():
    """未结束的分期及缺少有效合约的分期订单，暂缓核算利润。"""
    active_installment = exists(select(Installment.id).where(
        Installment.order_id == Order.id,
        Installment.status != InstallmentStatus.CANCELLED.value,
    ).correlate(Order))
    # 分期合约的 order_id 非空。按集合判断未结案订单，避免按每条普通订单反复探测合约。
    unfinished_installment = Order.id.in_(select(Installment.order_id).where(
        Installment.status.notin_((InstallmentStatus.CANCELLED.value, InstallmentStatus.SETTLED.value,
                                   InstallmentStatus.DELIVERED.value, InstallmentStatus.CLOSED.value)),
    ).correlate(None))
    return or_(unfinished_installment, and_(Order.status == OrderStatus.INSTALLMENT.value, ~active_installment))


def cancelled_profit_date_expression():
    """零退回取消入库不产生退款事件，优先取本次退出库存日期，避免误取历史售出退款日。"""
    exit_at = Order.form_extra["platform_unlisted_at"].as_string()
    exit_day = func.substr(exit_at, 1, 10)
    inventory_cancel = case((and_(
        Order.order_type != CONSIGNMENT_ORDER_TYPE,
        exit_at.op("~")(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?$"),
        func.pg_input_is_valid(exit_at, "timestamp without time zone"),
        func.pg_input_is_valid(exit_day, "date"),
    ), cast(exit_day, Date)))
    cancellation = aliased(OrderEvent, name="final_cancellation")
    event_date = (select(cancellation.occurred_on).where(
        cancellation.order_id == Order.id, cancellation.event_type == EventType.CANCEL.value,
        cancellation.is_posted.is_(True),
    ).order_by(cancellation.id.desc()).limit(1).correlate(Order).scalar_subquery())
    audit_date = (select(cast(AuditLog.occurred_at, Date)).where(
        AuditLog.entity_type == "order", AuditLog.entity_id == Order.order_no,
        AuditLog.action == AuditAction.ORDER_CANCEL.value,
    ).order_by(AuditLog.id.desc()).limit(1).correlate(Order).scalar_subquery())
    # 回收新单零退款退出时可能完全没有现金流水，实际退出库存后仍应结转回收成本。
    recovered_exit = and_(
        Order.order_type != CONSIGNMENT_ORDER_TYPE,
        has_recovery_cost(),
        exists(select(Account.id).where(
            Account.id == Order.account_id, Account.status == AccountStatus.VOID.value,
            Account.inventory_status == InventoryStatus.OUT_OF_STOCK.value,
        ).correlate(Order)),
    )
    return (select(func.coalesce(inventory_cancel, event_date, audit_date, func.max(Cashflow.occurred_on))).where(
        Cashflow.order_id == Order.id, Cashflow.deleted_at.is_(None),
    ).having(or_(func.count() > 0, recovered_exit)).correlate(Order).scalar_subquery())


def recognized_profit_date_expression(*, include_unfinished_installments: bool = False, sale_date=None):
    """售出、最终取消、代挂退出库存分别按售出日、取消日、本系统下架日核算。"""
    offsale_at = Order.form_extra["platform_unlisted_at"].as_string()
    offsale_date = func.substr(offsale_at, 1, 10)
    retired_account = exists(select(Account.id).where(
        Account.id == Order.account_id,
        Account.status == AccountStatus.VOID.value,
        Account.inventory_status == InventoryStatus.OUT_OF_STOCK.value,
        or_(Order.order_type != CONSIGNMENT_ORDER_TYPE, Account.inventory_type == InventoryType.CONSIGNMENT.value),
    ).correlate(Order))
    is_system_offsale = and_(
        Order.order_type == CONSIGNMENT_ORDER_TYPE,
        Order.status == OrderStatus.CANCELLED.value,
        Order.form_extra["platform_unlist_scope"].as_string() == "SYSTEM",
        retired_account,
        offsale_date.op("~")(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
        # PostgreSQL 的 timestamp without time zone 会忽略时区，须先限定为本地时间。
        offsale_at.op("~")(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?)?$"),
        func.pg_input_is_valid(offsale_at, "timestamp without time zone"),
        func.pg_input_is_valid(offsale_date, "date"),
    )
    # 退款回库的历史订单可能仍标记为已取消，关联账号实际作废出库后才结转利润。
    final_cancellation = and_(
        Order.status == OrderStatus.CANCELLED.value,
        Order.form_extra["platform_unlist_scope"].as_string().is_(None),
        or_(Order.account_id.is_(None), retired_account),
    )
    inconsistent_sale_account = and_(
        Order.order_type == CONSIGNMENT_ORDER_TYPE,
        exists(select(Account.id).where(
            Account.id == Order.account_id,
            or_(Account.status != AccountStatus.SOLD.value,
                Account.inventory_status != InventoryStatus.OUT_OF_STOCK.value,
                Account.inventory_type.is_distinct_from(InventoryType.CONSIGNMENT.value)),
        ).correlate(Order)),
    )
    return case(
        *([(pending_installment_expression(), None)] if not include_unfinished_installments else []),
        (is_system_offsale, cast(offsale_date, Date)),
        (final_cancellation, cancelled_profit_date_expression()),
        (inconsistent_sale_account, None),
        else_=recognized_sale_date_expression(sale_date=sale_date),
    )
