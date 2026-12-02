"""资金账户余额投影：所有资金账户卡片与可用余额的唯一计算入口。"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.order_amounts import business_cashflow_filter


def cashflow_totals_query(pool_ids, *, as_of: date | None = None):
    """按账户聚合业务流水；余额与总览共用此查询口径。"""
    def amount(direction: str, source: str | None = None):
        condition = Cashflow.direction == direction
        if source is not None:
            condition = condition & (Cashflow.source_type == source)
        return func.coalesce(func.sum(case((condition, Cashflow.amount), else_=0)), 0)

    return (
        select(
            Cashflow.pool_id.label("pool_id"),
            amount(Direction.IN.value).label("income"),
            amount(Direction.OUT.value).label("expense"),
            amount(Direction.IN.value, CashflowSourceType.TRANSFER.value).label("transfer_in"),
            amount(Direction.OUT.value, CashflowSourceType.TRANSFER.value).label("transfer_out"),
        )
        .where(Cashflow.pool_id.in_(pool_ids), Cashflow.deleted_at.is_(None),
               Cashflow.occurred_on <= (as_of or date.today()), business_cashflow_filter())
        .group_by(Cashflow.pool_id)
    )


def deposit_totals_query(pool_ids, *, in_stock_order_ids=None):
    """按账户汇总未退还、未损失的押金占用。"""
    outstanding = Deposit.paid_amount - Deposit.returned_amount - Deposit.lost_amount
    columns = [Deposit.pool_id.label("pool_id"), func.coalesce(func.sum(outstanding), 0).label("held")]
    if in_stock_order_ids is not None:
        held_in_stock = func.sum(outstanding).filter(Deposit.source_order_id.in_(in_stock_order_ids))
        columns.append(func.coalesce(held_in_stock, 0).label("held_in_stock"))
    return (
        select(*columns)
        .where(Deposit.pool_id.in_(pool_ids))
        .group_by(Deposit.pool_id)
    )


def pool_balances(
    session: Session, pool_ids: Iterable[int], user: CurrentUser | None = None
) -> dict[int, dict[str, Any]]:
    """批量聚合资金账户余额，避免逐池查询。"""
    ids = list(dict.fromkeys(pool_ids))
    if not ids:
        return {}
    pools = {
        pool.id: pool
        for pool in session.scalars(select(Pool).where(Pool.id.in_(ids)))
    }
    for pool_id in ids:
        if pool_id not in pools or (user is not None and not user.can_see_pool(pool_id)):
            raise NotFound(f"资金账户 {pool_id} 不存在", details={"pool_id": pool_id})

    flows = {row.pool_id: row for row in session.execute(cashflow_totals_query(ids))}
    deposits = {row.pool_id: to_money(row.held or 0) for row in session.execute(deposit_totals_query(ids))}

    result: dict[int, dict[str, Any]] = {}
    for pool_id in ids:
        flow = flows.get(pool_id)
        income = to_money(flow.income if flow else 0)
        expense = to_money(flow.expense if flow else 0)
        pool = pools[pool_id]
        result[pool_id] = {
            "pool_id": pool.id,
            "pool_code": pool.code,
            "pool_name": pool.name,
            "income": income,
            "expense": expense,
            "transfer_in": to_money(flow.transfer_in if flow else 0),
            "transfer_out": to_money(flow.transfer_out if flow else 0),
            "cash_balance": income - expense,
            "deposit_held": deposits.get(pool_id, Decimal("0.00")),
            "available": income - expense,
        }
    return result


def pool_balance(
    session: Session, pool_id: int, user: CurrentUser | None = None
) -> dict[str, Any]:
    """返回单个资金账户余额投影。"""
    return pool_balances(session, [pool_id], user=user)[pool_id]


def pool_balance_summary(
    session: Session, user: CurrentUser | None = None
) -> tuple[list[dict[str, Any]], dict[str, Decimal]]:
    """返回当前用户可见资金账户及服务端汇总。"""
    pools = list(session.scalars(select(Pool).order_by(Pool.id)))
    visible = [pool for pool in pools if user is None or user.can_see_pool(pool.id)]
    balances = pool_balances(session, [pool.id for pool in visible], user=user) if visible else {}
    items = [balances[pool.id] for pool in visible]
    zero = Decimal("0.00")
    totals = {
        "pool_count": len(visible),
        "cash_balance": sum((item["cash_balance"] for item in items), zero),
        "available": sum((item["available"] for item in items), zero),
        "deposit_held": sum((item["deposit_held"] for item in items), zero),
    }
    return items, totals


__all__ = ["pool_balances", "pool_balance", "pool_balance_summary"]
