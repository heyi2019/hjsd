"""订单台账的当前出库时间表达式，列表排序和展示共用。"""
from sqlalchemy import DateTime, String, and_, case, cast, func

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_sale import latest_posted_sale, latest_posted_sales


def _sale_timestamp():
    historical = OrderEvent.form_extra["historical_sale_at"].as_string()
    valid_historical = and_(
        historical.op("~")(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?)?$"),
        func.pg_input_is_valid(historical, "timestamp without time zone"),
        func.substr(historical, 1, 10) == cast(OrderEvent.occurred_on, String),
    )
    recorded = func.coalesce(OrderEvent.posted_at, OrderEvent.created_at)
    return case(
        (valid_historical, cast(historical, DateTime)),
        else_=cast(OrderEvent.occurred_on, DateTime) + (recorded - func.date_trunc("day", recorded)),
    )


def report_sales():
    """日报按订单批量选定同一条售出事件的日期和出库时刻。"""
    return latest_posted_sales(_sale_timestamp().label("sold_at"))


def ledger_sale():
    """分润筛选和出库排序共用同一条售出事件，保留没有售出事件的历史订单。"""
    return latest_posted_sale(OrderEvent.occurred_on, _sale_timestamp().label("sold_at")).lateral()


def sold_outbound_time(sale_time):
    """已售出或分期订单仅在账号已离库时显示出库时间，兼容未关联账号的订单。"""
    left_stock = Order.account_id.is_(None) | ((Account.status == "SOLD") & (Account.inventory_status == "OUT_OF_STOCK"))
    return case((left_stock, sale_time))


def outbound_time_expression(*, sale_time=None):
    if sale_time is None:
        sale_time = latest_posted_sale(_sale_timestamp()).scalar_subquery()
    offsale = Order.form_extra["platform_unlisted_at"].as_string()
    valid_offsale = and_(
        Order.order_type == "DG", Order.status == "CANCELLED", Account.status == "VOID",
        Account.inventory_type == "CONSIGNMENT", Account.inventory_status == "OUT_OF_STOCK",
        Order.form_extra["platform_unlist_scope"].as_string() == "SYSTEM",
        offsale.op("~")(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?)?$"),
        func.pg_input_is_valid(offsale, "timestamp without time zone"),
    )
    return case(
        (valid_offsale, cast(offsale, DateTime)),
        (Order.status.in_(("COMPLETED", "INSTALLMENT")), sold_outbound_time(sale_time)),
        else_=None,
    )
