"""订单利润核算日期，供订单台账、经营报表和客户利润共用。"""
from sqlalchemy import Date, and_, case, cast, exists, func, or_, select

from app.domain.enums import AccountStatus, CONSIGNMENT_ORDER_TYPE, InstallmentStatus, InventoryStatus, InventoryType, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.order_sale import recognized_sale_date_expression


def pending_installment_expression():
    """未结束的分期及缺少有效合约的分期订单，暂缓核算利润。"""
    active_installment = exists(select(Installment.id).where(
        Installment.order_id == Order.id,
        Installment.status != InstallmentStatus.CANCELLED.value,
    ).correlate(Order))
    unfinished_installment = exists(select(Installment.id).where(
        Installment.order_id == Order.id,
        Installment.status.notin_((InstallmentStatus.CANCELLED.value, InstallmentStatus.SETTLED.value,
                                   InstallmentStatus.DELIVERED.value, InstallmentStatus.CLOSED.value)),
    ).correlate(Order))
    return or_(unfinished_installment, and_(Order.status == OrderStatus.INSTALLMENT.value, ~active_installment))


def recognized_profit_date_expression(*, include_unfinished_installments: bool = False, sale_date=None):
    """售出利润按售出日，结束代挂的利润按实际本系统下架日核算。"""
    offsale_at = Order.form_extra["platform_unlisted_at"].as_string()
    offsale_date = func.substr(offsale_at, 1, 10)
    retired_account = exists(select(Account.id).where(
        Account.id == Order.account_id,
        Account.status == AccountStatus.VOID.value,
        Account.inventory_status == InventoryStatus.OUT_OF_STOCK.value,
        Account.inventory_type == InventoryType.CONSIGNMENT.value,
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
        (inconsistent_sale_account, None),
        else_=recognized_sale_date_expression(sale_date=sale_date),
    )
