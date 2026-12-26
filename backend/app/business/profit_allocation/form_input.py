"""根据最新利润和编辑意图决定分润按金额还是比例提交。"""
from __future__ import annotations

from decimal import Decimal
from typing import Any

from app.core.errors import Conflict, ErrorCode


def allocation_form_values(
    profit: Decimal,
    *,
    items: list[dict[str, Any]],
    amounts_changed: bool,
    rates_changed: bool = False,
    expected_order_profit: Decimal | None = None,
) -> list[dict[str, Any]]:
    """根据最新订单利润与表单修改状态，确定金额或比例写入口径。"""
    if expected_order_profit is not None and expected_order_profit != profit:
        raise Conflict("订单利润已变化，请重新打开分润配置", code=ErrorCode.VERSION_CONFLICT)
    preserve_rates = ((profit == 0 or rates_changed) and not amounts_changed
                      and any(Decimal(str(item.get("allocation_rate") or 0)) != 0 for item in items))
    return [
        {**item,
         "allocation_rate": (item.get("allocation_rate") if str(item.get("allocation_type") or "").upper() == "COMPANY"
                             else (item.get("allocation_rate") or Decimal("0")) if preserve_rates else None),
         "allocation_amount": None if preserve_rates or str(item.get("allocation_type") or "").upper() == "COMPANY" else item.get("allocation_amount")}
        for item in items
    ]
