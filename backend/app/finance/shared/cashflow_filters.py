"""现金流查询共享基建：筛选条件与方向汇总。

铁律：`_apply_cashflow_filters` 是明细与合计共用的**同一份**条件，
保证合计与列表口径不漂移。
"""
from __future__ import annotations
from collections.abc import Iterable
from datetime import date
from typing import Any, TypedDict
import re

from sqlalchemy import Select, and_, case, func, or_, select
from sqlalchemy.orm import Session, aliased
from app.core.errors import Validation
from app.core.like_pattern import like_contains
from app.core.security import (
    PERM_ORDER_READ, PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, CurrentUser,
)
from app.shared.scope import order_scope_filter, visible_pool_ids
from app.domain.enums import CashflowLedgerType, CashflowSourceType
from app.domain.payroll import PayrollPayment
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.user_identity import actor_names
from app.shared.amount_search import amount_keyword
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.orders.party_search import order_party_keyword_conditions


class CashflowFilters(TypedDict, total=False):
    """明细、合计和导出的公共筛选项，不包含排序和分页。"""
    pool_id: int | None
    order_id: int | None
    direction: str | None
    balance_flows: bool
    exclude_transfers: bool
    occurred_from: date | None
    occurred_to: date | None
    ledger_type: str | None
    accounting_attribute: str | None
    category: str | None
    created_by: str | None
    keyword: str | None
    user: CurrentUser | None


def payroll_flow_links():
    """发放和扣款共用流水关联，已作废的历史凭证仍属工资。"""
    payment = PayrollPayment
    fields = payment.statement_id, payment.id.label("payment_id"), payment.voided_at
    return select(payment.cashflow_id.label("flow_id"), *fields).union_all(
        select(payment.deduction_cashflow_id, *fields).where(payment.deduction_cashflow_id.is_not(None))
    ).subquery()


def payroll_flow_filter(flow=Cashflow):
    """来源标记和两类发放关联任一命中即为工资，不能按科目名称推断。"""
    return or_(flow.entry_source.is_not_distinct_from("PAYROLL"),
               flow.id.in_(select(payroll_flow_links().c.flow_id)))


def payroll_reversal_filter():
    original = aliased(Cashflow)
    return and_(Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                select(original.id).where(original.flow_no == Cashflow.source_id,
                                          original.team_id.is_not_distinct_from(Cashflow.team_id),
                                          payroll_flow_filter(original)).exists())


def reversal_exists(flow=Cashflow):
    reversal = aliased(Cashflow)
    return select(reversal.id).where(
        reversal.source_type == CashflowSourceType.REVERSAL.value,
        reversal.source_id == flow.flow_no,
        reversal.team_id.is_not_distinct_from(flow.team_id),
    ).exists()


def ledger_total_amount():
    """押金损失只作重分类。仅调整聚合金额，保留原始流水、笔数和分页。"""
    return case((business_cashflow_filter(), Cashflow.amount), else_=0)


def _apply_cashflow_filters(
    stmt: Select[Any],
    *,
    session: Session,
    pool_id: int | None = None,
    proof_numbers: list[str] | None = None,
    pool_ids: Iterable[int] | None = None,
    order_id: int | None = None,
    direction: str | None = None,
    balance_flows: bool = False,
    exclude_transfers: bool = False,
    occurred_from: date | None = None,
    occurred_to: date | None = None,
    ledger_type: str | None = None,
    accounting_attribute: str | None = None,
    category: str | None = None,
    created_by: str | None = None,
    keyword: str | None = None,
    user: CurrentUser | None = None,
) -> Select[Any]:
    """把资金流水的整套筛选条件套到任意 select 上。

    要求传入的 `stmt` 已 `outerjoin(Order, Order.id == Cashflow.order_id)`：订单归属
    范围（`order_scope_filter`）与关键字里的订单号都依赖这个 join。

    抽成公共函数的原因：明细查询与合计查询必须用**同一份**条件，否则合计会和列表
    口径漂移（这正是原先由前端各算一遍导致的隐患）。
    """
    stmt = stmt.where(Cashflow.deleted_at.is_(None))
    if proof_numbers is not None:
        stmt = stmt.where(Cashflow.flow_no.in_(proof_numbers))
    if balance_flows:
        stmt = stmt.where(business_cashflow_filter())
    if exclude_transfers:
        stmt = stmt.where(Cashflow.source_type.is_distinct_from(CashflowSourceType.TRANSFER.value))
    if pool_id is not None:
        stmt = stmt.where(Cashflow.pool_id == pool_id)
    elif pool_ids is not None:
        stmt = stmt.where(Cashflow.pool_id.in_(list(pool_ids)))
    permitted_pools = visible_pool_ids(user)
    if permitted_pools is not None:
        stmt = stmt.where(Cashflow.pool_id.in_(permitted_pools))
    if order_id is not None:
        stmt = stmt.where(Cashflow.order_id == order_id)
    if user is not None:
        scope = order_scope_filter(user, session)
        if scope is not None:
            stmt = stmt.where(Cashflow.order_id.is_(None) | scope)
    if direction is not None:
        stmt = stmt.where(Cashflow.direction == direction)
    if occurred_from is not None:
        stmt = stmt.where(Cashflow.occurred_on >= occurred_from)
    if occurred_to is not None:
        stmt = stmt.where(Cashflow.occurred_on <= occurred_to)
    if ledger_type is not None:
        try:
            ledger_type = CashflowLedgerType(ledger_type).value
        except ValueError as exc:
            raise Validation(
                f"ledger_type 必须为 {CashflowLedgerType.values()}",
                details={"field": "ledger_type", "value": ledger_type},
            ) from exc
        stmt = stmt.where(Cashflow.ledger_type == ledger_type)
    if accounting_attribute is not None:
        stmt = stmt.where(Cashflow.accounting_attribute == accounting_attribute)
    if category is not None:
        stmt = stmt.where(Cashflow.category == category)
    if created_by is not None:
        stmt = stmt.where(Cashflow.created_by.in_(actor_names(session, [created_by])))
    if keyword is not None and re.fullmatch(r"TRF-[0-9A-F]{20}", keyword.strip(), re.IGNORECASE):
        stmt = stmt.where(Cashflow.source_type == CashflowSourceType.TRANSFER.value, Cashflow.source_id == keyword.strip().upper())
    elif keyword is not None and keyword.strip():
        pattern, escape = like_contains(keyword.lower())
        amount = amount_keyword(keyword)
        note_match = func.lower(func.coalesce(Cashflow.note, "")).like(pattern, escape=escape)
        if user is not None and not (user.has(PERM_PAYROLL_READ) and user.has(PERM_PAYROLL_READ_ALL)):
            note_match = and_(~payroll_flow_filter(), ~payroll_reversal_filter(), note_match)
        conditions = [
            func.lower(Cashflow.flow_no).like(pattern, escape=escape),
            func.lower(Cashflow.category).like(pattern, escape=escape),
            note_match,
            func.lower(Order.order_no).like(pattern, escape=escape),
        ]
        if user is None or user.has(PERM_ORDER_READ):
            conditions.extend(order_party_keyword_conditions(
                session, Cashflow.order_id, keyword.lower(), user, include_source=False,
            ))
        if amount is not None:
            conditions.append(Cashflow.amount == amount)
        stmt = stmt.where(
            or_(*conditions)
        )
    return stmt
