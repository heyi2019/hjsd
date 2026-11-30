"""订单台账列表与导出共用的筛选参数。"""
from datetime import date
from typing import Any

from fastapi import Query


def order_list_filters(
    order_type: str | None = Query(default=None),
    status: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    owner_id: int | None = Query(default=None, gt=0),
    pool_id: int | None = Query(default=None, gt=0),
    keyword: str | None = Query(default=None, max_length=128),
    inventory_operator_ids: list[int] | None = Query(default=None),
    sale_operator_ids: list[int] | None = Query(default=None),
    business_mode: str | None = Query(default=None),
    game_type: str | None = Query(default=None),
    account_status: str | None = Query(default=None),
    sort_desc: bool | None = Query(default=None),
    mine: bool = Query(default=False),
) -> dict[str, Any]:
    return {
        "order_type": order_type, "status": status,
        "trade_date_from": trade_date_from, "trade_date_to": trade_date_to,
        "owner_id": owner_id, "pool_id": pool_id, "keyword": keyword,
        "inventory_operator_ids": inventory_operator_ids, "sale_operator_ids": sale_operator_ids,
        "business_mode": business_mode, "game_type": game_type, "account_status": account_status,
        "sort_desc": sort_desc, "mine": mine,
    }
