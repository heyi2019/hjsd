"""分期列表、统计与导出共用的筛选条件。"""
from datetime import date

from fastapi import Query


def installment_filters(
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
) -> dict:
    return {
        "status": status, "order_id": order_id, "contract_type": contract_type,
        "trade_date_from": trade_date_from, "trade_date_to": trade_date_to,
    }
