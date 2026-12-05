"""订单台账列表与导出共用的筛选参数。"""
from datetime import date
from app.business.profit_allocation.ledger_status import AllocationStatus
from typing import Any

from fastapi import Depends, Query

from app.core.schemas import MAX_DATABASE_ID


def order_ledger_filters(
    order_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    keyword: str | None = Query(default=None, max_length=128),
    inventory_operator_ids: list[int] | None = Query(default=None),
    sale_operator_ids: list[int] | None = Query(default=None),
    business_mode: str | None = Query(default=None),
    game_type: str | None = Query(default=None),
    account_status: str | None = Query(default=None),
    allocation_status: AllocationStatus | None = Query(default=None),
    mine: bool = Query(default=False),
) -> dict[str, Any]:
    return {
        "order_type": order_type,
        "trade_date_from": trade_date_from, "trade_date_to": trade_date_to,
        "keyword": keyword,
        "inventory_operator_ids": inventory_operator_ids, "sale_operator_ids": sale_operator_ids,
        "business_mode": business_mode, "game_type": game_type, "account_status": account_status,
        "allocation_status": allocation_status, "mine": mine,
    }


def order_list_filters(
    status: str | None = Query(default=None),
    owner_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    sort_desc: bool | None = Query(default=None),
    ledger_filters: dict[str, Any] = Depends(order_ledger_filters),
) -> dict[str, Any]:
    return {**ledger_filters, "status": status, "owner_id": owner_id, "pool_id": pool_id, "sort_desc": sort_desc}
