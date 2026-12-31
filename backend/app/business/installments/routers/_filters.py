"""分期列表、统计与导出共用的筛选条件。"""
from datetime import date

from fastapi import Query

from app.core.schemas import MAX_DATABASE_ID


# 仅组装已校验的参数，列表和合计均无需为此切换工作线程。
async def installment_filters(
    keyword: str | None = Query(default=None),
    inst_no: str | None = Query(default=None, min_length=1, max_length=64),
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
) -> dict:
    return {
        "keyword": keyword, "inst_no": inst_no, "status": status, "order_id": order_id, "contract_type": contract_type,
        "trade_date_from": trade_date_from, "trade_date_to": trade_date_to,
    }
