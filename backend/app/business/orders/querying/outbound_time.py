"""订单台账的当前出库时间表达式，列表排序和展示共用。"""
from sqlalchemy import DateTime, String, and_, case, cast, func, select

from app.domain.enums import SALE_RETURN_ORDER_TYPES
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent


def outbound_time_expression():
    historical = OrderEvent.form_extra["historical_sale_at"].as_string()
    valid_historical = and_(
        historical.op("~")(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}([ T][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?)?$"),
        func.pg_input_is_valid(historical, "timestamp without time zone"),
        func.substr(historical, 1, 10) == cast(OrderEvent.occurred_on, String),
    )
    recorded = func.coalesce(OrderEvent.posted_at, OrderEvent.created_at)
    event_time = case(
        (valid_historical, cast(historical, DateTime)),
        else_=cast(OrderEvent.occurred_on, DateTime) + (recorded - func.date_trunc("day", recorded)),
    )
    sale_time = (
        select(event_time)
        .where(OrderEvent.order_id == Order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True))
        .order_by(
            case((Order.order_type.in_(SALE_RETURN_ORDER_TYPES), OrderEvent.id), else_=None).desc().nullslast(),
            OrderEvent.occurred_on.desc(), OrderEvent.id.desc(),
        ).limit(1).correlate(Order).scalar_subquery()
    )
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
        (and_(Order.status.in_(("COMPLETED", "INSTALLMENT")),
              (Order.account_id.is_(None) | ((Account.status == "SOLD") & (Account.inventory_status == "OUT_OF_STOCK")))), sale_time),
        else_=None,
    )
