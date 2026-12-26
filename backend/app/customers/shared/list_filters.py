"""客户中心查询的日期和档案筛选。"""
from datetime import date

from fastapi import Depends, Query

from app.core.errors import Validation


def created_date_filter(
    created_from: date | None = Query(default=None),
    created_to: date | None = Query(default=None),
) -> dict:
    if (created_from is None) != (created_to is None) or (created_from is not None and created_to is not None and created_from > created_to):
        raise Validation("请选择有效的创建日期范围")
    return {"created_from": created_from, "created_to": created_to}


def mine_order_filter(
    mine_orders: bool = Query(default=False),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
) -> dict:
    if mine_orders and ((trade_date_from is None) != (trade_date_to is None) or (trade_date_from is not None and trade_date_to is not None and trade_date_from > trade_date_to)):
        raise Validation("请选择有效的订单日期范围")
    return {"mine_orders": mine_orders, "trade_date_from": trade_date_from, "trade_date_to": trade_date_to}


def customer_filters(
    keyword: str | None = Query(default=None),
    status: str | None = Query(default=None),
    created_by: list[str] | None = Query(default=None),
    order_filter: dict = Depends(mine_order_filter),
    created_filter: dict = Depends(created_date_filter),
) -> dict:
    return {"keyword": keyword, "status": status, "created_by": created_by, **order_filter, **created_filter}
