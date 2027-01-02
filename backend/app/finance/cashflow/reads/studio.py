"""工作室运营面板按实际发生日期分页并汇总。"""
from __future__ import annotations
from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.shared.scope import visible_pool_ids

from .page import cashflow_page
from .studio_rollup import studio_totals

from .studio_scope import effective_studio_category, effective_studio_values, studio_operating_scope


def studio_summary(
    session: Session,
    *,
    pool_ids: Iterable[int] | None = None,
    occurred_from: date | None = None,
    occurred_to: date | None = None,
    category: str | None = None,
    effective_direction: str | None = None,
    sort_desc: bool = True,
    limit: int = 200,
    offset: int = 0,
    user: CurrentUser | None = None,
) -> dict[str, Any]:
    """工作室收支面板：一次返回明细与已入账汇总。

    为什么单独一个函数：这面板原先在前端发两次 `/cashflows`（收入一次、支出一次），
    自己按 `source === "OTHER"` 过滤、再对当页 reduce 出收入/支出/净额。「哪些流水
    算工作室收支」是业务口径，散在组件里既会随属性调整而漂移，也吃 `limit` 截断。

    返回的 items 与 `list_cashflows` 同结构（含 source/form_extra），前端直接渲染。
    """
    selected_pool_ids = None
    if pool_ids is not None:
        selected_pool_ids = list(pool_ids)
        permitted_pools = visible_pool_ids(user)
        if permitted_pools is not None:
            permitted = set(permitted_pools)
            selected_pool_ids = [pool for pool in selected_pool_ids if pool in permitted]
        if not selected_pool_ids:
            # 选了池但一个都无权看：给空结果，而不是放宽成全部池。
            return {
                "items": [],
                "income": Decimal("0"),
                "expense": Decimal("0"),
                "net": Decimal("0"),
                "count": 0,
                "count_in": 0,
                "count_out": 0,
            }

    conditions = [studio_operating_scope()]
    if category is not None:
        effective_category = effective_studio_category() == category
        conditions.append(effective_category if effective_direction else or_(Cashflow.category == category, effective_category))
    direction, amount = effective_studio_values(include_payroll=False)
    if effective_direction is not None:
        conditions.append(direction == effective_direction)
    totals = studio_totals(
        session, user=user, conditions=conditions, occurred_from=occurred_from, occurred_to=occurred_to,
        pool_ids=selected_pool_ids, category=category, effective_direction=effective_direction,
    )
    return cashflow_page(
        session, sort_desc=sort_desc, limit=limit, offset=offset, conditions=conditions, totals=totals,
        sum_direction=direction, sum_amount=amount, pool_ids=selected_pool_ids,
        occurred_from=occurred_from, occurred_to=occurred_to, user=user,
    )
