"""资金流水收入/支出合计（与明细共用筛选条件）。"""
from __future__ import annotations
from decimal import Decimal
from typing import Unpack
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.domain.enums import Direction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.core.money import to_money_or_zero
from app.finance.shared.cashflow_filters import CashflowFilters, _apply_cashflow_filters, ledger_total_amount


def cashflow_totals(
    session: Session,
    **filters: Unpack[CashflowFilters],
) -> tuple[Decimal, Decimal]:
    """按与明细**完全相同**的筛选条件，返回 (收入合计, 支出合计)。

    为什么必须在服务端算：列表有 `limit` 上限（当前 2000），前端对当页求和会在流水
    超过上限时静默少算且没有任何提示；聚合走 SQL SUM 也避免前端用浮点累加金额。

    与分页接口共用实际收支金额，押金损失不重复计入支出。
    """
    stmt = _apply_cashflow_filters(
        select(Cashflow.direction, func.sum(ledger_total_amount())).outerjoin(
            Order, Order.id == Cashflow.order_id
        ),
        session=session, **filters,
    ).group_by(Cashflow.direction)
    sums = dict(session.execute(stmt).all())
    return to_money_or_zero(sums.get(Direction.IN.value)), to_money_or_zero(sums.get(Direction.OUT.value))
