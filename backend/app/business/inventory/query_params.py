"""库存台账列表与导出共用的筛选参数。"""
from datetime import date
from typing import Any

from fastapi import Query

from app.core.errors import Validation


def inventory_ledger_filters(
    business_mode: str | None = Query(default=None),
    inventory_type: str | None = Query(default=None),
    game_type: str | None = Query(default=None),
    keyword: str | None = Query(default=None, max_length=128),
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    inventory_operator_ids: list[int] | None = Query(default=None),
    age_gt_days: int | None = Query(default=None, gt=0),
    nonzero_transit_cost: bool = Query(default=False),
    sort_desc: bool = Query(default=True),
) -> dict[str, Any]:
    if age_gt_days is not None and age_gt_days >= date.today().toordinal():
        raise Validation("库存账龄天数超出日期范围", details={"field": "age_gt_days"})
    return {
        "business_mode": business_mode, "inventory_type": inventory_type,
        "game_type": game_type, "keyword": keyword, "date_from": date_from, "date_to": date_to,
        "inventory_operator_ids": inventory_operator_ids, "age_gt_days": age_gt_days,
        "nonzero_transit_cost": nonzero_transit_cost,
        "sort_desc": sort_desc,
    }
