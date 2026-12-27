"""在同一个数据库快照中读取本页流水和全部匹配流水的合计。"""
from collections.abc import Sequence
from typing import Any

from sqlalchemy import asc, desc, func, select, true
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.core.money import to_money_or_zero
from app.domain.attachments import Attachment
from app.domain.enums import Direction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order

from ..rows import flow_row
from ._shared import _apply_cashflow_filters, ledger_total_amount, reversal_exists


def cashflow_page(
    session: Session, *, sort_desc: bool, limit: int, offset: int,
    conditions: Sequence[ColumnElement[bool]] = (),
    include_proof_hint: bool = False,
    sum_direction=Cashflow.direction, sum_amount=None, **filters: Any,
) -> dict[str, Any]:
    if sum_amount is None:
        sum_amount = ledger_total_amount()
    matched = _apply_cashflow_filters(
        select(Cashflow.id, Cashflow.occurred_on,
               sum_direction.label("direction"), sum_amount.label("amount"))
        .outerjoin(Order, Order.id == Cashflow.order_id),
        session=session, **filters,
    ).where(*conditions).cte("matched_flows")

    incoming = matched.c.direction == Direction.IN.value
    outgoing = matched.c.direction == Direction.OUT.value
    totals = select(
        func.count().label("flow_count"),
        func.count().filter(incoming).label("count_in"),
        func.count().filter(outgoing).label("count_out"),
        func.sum(matched.c.amount).filter(incoming).label("income"),
        func.sum(matched.c.amount).filter(outgoing).label("expense"),
    ).select_from(matched).subquery("totals")
    order = desc if sort_desc else asc
    page = (
        select(matched.c.id)
        .order_by(order(matched.c.occurred_on), order(matched.c.id))
        .limit(limit).offset(offset).subquery("page")
    )
    # 汇总始终有一行，即使当前页为空也能返回正确的笔数和金额。
    stmt = (
        select(Cashflow, Order.order_no, reversal_exists().label("is_reversed"),
               totals.c.flow_count, totals.c.count_in, totals.c.count_out, totals.c.income, totals.c.expense)
        .select_from(totals)
        .outerjoin(page, true())
        .outerjoin(Cashflow, Cashflow.id == page.c.id)
        .outerjoin(Order, Order.id == Cashflow.order_id)
        .order_by(order(Cashflow.occurred_on), order(Cashflow.id))
        .execution_options(populate_existing=True)
    )
    if include_proof_hint:
        # 只对分页后的流水按附件实体索引探测，避免多张凭证放大金额和笔数。
        has_proof = select(Attachment.id).where(
            Attachment.entity_type == "cashflow", Attachment.entity_id == Cashflow.flow_no,
            Attachment.deleted_at.is_(None),
        ).exists()
        stmt = stmt.add_columns(has_proof.label("has_proof"))
    rows = session.execute(stmt).all()
    items = [
        {**flow_row(row.Cashflow, row.order_no), "is_reversed": row.is_reversed,
         **({"has_proof": row.has_proof} if include_proof_hint else {})}
        for row in rows if row.Cashflow is not None
    ]
    summary = rows[0]
    income = to_money_or_zero(summary.income)
    expense = to_money_or_zero(summary.expense)
    return {
        "items": items, "count": summary.flow_count,
        "count_in": summary.count_in, "count_out": summary.count_out,
        "income": income, "expense": expense, "net": income - expense,
    }
