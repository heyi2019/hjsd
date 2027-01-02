"""在同一个数据库快照中读取本页流水和全部匹配流水的合计。"""
from collections.abc import Sequence
from typing import Any

from sqlalchemy import asc, desc, func, select, text, true
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.core.money import to_money_or_zero
from app.domain.attachments import Attachment
from app.domain.enums import AccountingAttribute, Direction
from app.domain.trade_models.account_daily import AccountDailyPart, READY_SQL
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.scope import visible_pool_ids
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order

from ..rows import flow_row
from app.finance.shared.cashflow_filters import _apply_cashflow_filters, ledger_total_amount, reversal_exists


def _daily_totals(session, filters):
    """仅替代日额能够完整表达的筛选。其它条件继续与明细共用原查询。"""
    user = filters.get("user")
    if user is None or not (user.is_admin or user.owner_scope == "ALL"):
        return None
    for key, value in filters.items():
        if key in {"user", "occurred_from", "occurred_to"} or value is None:
            continue
        if key in {"balance_flows", "exclude_transfers"} and value is False:
            continue
        return None
    if not session.scalar(text("SELECT " + READY_SQL)):
        return None

    part = AccountDailyPart
    pools = visible_pool_ids(user)

    def scope(query, model, day):
        if pools is not None:
            query = query.where(model.pool_id.in_(pools))
        if filters.get("occurred_from") is not None:
            query = query.where(day >= filters["occurred_from"])
        if filters.get("occurred_to") is not None:
            query = query.where(day <= filters["occurred_to"])
        return query

    # 日额不含押金损失重分类。明细保留这些支出的笔数，金额仍为零。
    excluded = select(func.count()).select_from(Cashflow).where(
        Cashflow.deleted_at.is_(None), Cashflow.accounting_attribute == AccountingAttribute.DEPOSIT.value,
        ~business_cashflow_filter(),
    )
    losses = scope(excluded, Cashflow, Cashflow.occurred_on).scalar_subquery()
    incoming = part.direction == Direction.IN.value
    outgoing = part.direction == Direction.OUT.value
    amounts = scope(select(
        func.coalesce(func.sum(part.entries).filter(incoming), 0).label("count_in"),
        (func.coalesce(func.sum(part.entries).filter(outgoing), 0) + losses).label("count_out"),
        func.sum(part.amount).filter(incoming).label("income"),
        func.sum(part.amount).filter(outgoing).label("expense"),
    ), part, part.day).subquery()
    return select(
        (amounts.c.count_in + amounts.c.count_out).label("flow_count"), *amounts.c,
    ).subquery("totals")


def cashflow_page(
    session: Session, *, sort_desc: bool, limit: int, offset: int,
    conditions: Sequence[ColumnElement[bool]] = (),
    include_proof_hint: bool = False,
    include_proof_files: bool = False,
    sum_direction=Cashflow.direction, sum_amount=None, totals=None, **filters: Any,
) -> dict[str, Any]:
    has_summary = totals is not None
    if totals is None and not conditions and sum_direction is Cashflow.direction and sum_amount is None:
        totals = _daily_totals(session, filters)
    if sum_amount is None:
        sum_amount = ledger_total_amount()
    matched = _apply_cashflow_filters(
        select(Cashflow.id, Cashflow.occurred_on,
               sum_direction.label("direction"), sum_amount.label("amount"))
        .outerjoin(Order, Order.id == Cashflow.order_id),
        session=session, **filters,
    ).where(*conditions).cte("matched_flows")

    # 普通分页让 PostgreSQL 分别规划汇总与有序取页，避免复制全部匹配行再排序。
    # 复杂检索只执行一次，供汇总和分页共用。
    if (limit <= 100 and offset <= 100 and not conditions and sum_direction is Cashflow.direction
            and not any(filters.get(key) for key in (
                "keyword", "proof_numbers", "balance_flows", "exclude_transfers", "order_id",
                "pool_id", "pool_ids", "category", "created_by", "accounting_attribute",
            ))):
        matched = matched.prefix_with("NOT MATERIALIZED", dialect="postgresql")

    if totals is None:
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
    page_ids = select(matched.c.id)
    if has_summary:
        # 已有独立汇总时，空分类或翻过末页无需再扫描全部历史明细。
        page_ids = page_ids.where(select(totals.c.flow_count).scalar_subquery() > offset)
    page = (
        page_ids.order_by(order(matched.c.occurred_on), order(matched.c.id))
        .limit(limit).offset(offset).subquery("page")
    )
    # 汇总始终有一行，即使当前页为空也能返回正确的笔数和金额。
    # 响应只使用投影字段，避免百条页面逐行构造 ORM 实例。
    stmt = (
        select(Cashflow.id, Cashflow.flow_no, Cashflow.pool_id, Cashflow.occurred_on,
               Cashflow.created_at, Cashflow.ledger_type, Cashflow.accounting_attribute,
               Cashflow.category, Cashflow.direction, Cashflow.amount, Cashflow.source_type,
               Cashflow.entry_source, Cashflow.source_id, Cashflow.reviewed_by, Cashflow.reviewed_at,
               Cashflow.order_id, Cashflow.note, Cashflow.form_extra, Cashflow.created_by,
               Cashflow.operator_user_ids, Order.order_no, reversal_exists().label("is_reversed"),
               totals.c.flow_count, totals.c.count_in, totals.c.count_out, totals.c.income, totals.c.expense)
        .select_from(totals)
        .outerjoin(page, true())
        .outerjoin(Cashflow, Cashflow.id == page.c.id)
        .outerjoin(Order, Order.id == Cashflow.order_id)
        .order_by(order(Cashflow.occurred_on), order(Cashflow.id))
    )
    if include_proof_files or include_proof_hint:
        # 仅对本页已授权的流水取凭证索引，不展开一对多关联，避免影响合计和分页。
        proofs = select(Attachment.id).where(
            Attachment.entity_type == "cashflow", Attachment.entity_id == Cashflow.flow_no,
            Attachment.deleted_at.is_(None),
        )
        if include_proof_files:
            file = func.json_build_object("id", Attachment.id, "file_name", Attachment.file_name)
            ordered = aggregate_order_by(file, Attachment.created_at, Attachment.id)
            files = proofs.with_only_columns(func.json_agg(ordered)).scalar_subquery()
            stmt = stmt.add_columns(files.label("proof_files"))
        else:
            stmt = stmt.add_columns(proofs.exists().label("has_proof"))
    rows = session.execute(stmt).all()
    items = []
    for row in rows:
        if row.id is None:
            continue
        item = flow_row(row, row.order_no)
        item["is_reversed"] = row.is_reversed
        if include_proof_files:
            item.update(proof_files=row.proof_files or [], has_proof=bool(row.proof_files))
        elif include_proof_hint:
            item["has_proof"] = row.has_proof
        items.append(item)
    summary = rows[0]
    income = to_money_or_zero(summary.income)
    expense = to_money_or_zero(summary.expense)
    return {
        "items": items, "count": summary.flow_count,
        "count_in": summary.count_in, "count_out": summary.count_out,
        "income": income, "expense": expense, "net": income - expense,
    }
