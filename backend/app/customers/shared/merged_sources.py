from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.parties import Customer
from app.shared.scope import owner_scope_filter


def visible_merged_customers(db: Session, customer_id: int, user: CurrentUser) -> list[int]:
    """查询客户及可见的历史合并来源，不将来源状态当成目标状态。"""
    ancestors = select(Customer.id).where(Customer.id == customer_id).cte(recursive=True)
    ancestors = ancestors.union(select(Customer.id).where(Customer.merged_into_id == ancestors.c.id))
    stmt = select(Customer.id).where(Customer.id.in_(select(ancestors.c.id)))
    scope = owner_scope_filter(Customer.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return list(db.scalars(stmt).all())


def mark_merged_sources(db: Session, rows: list[dict], customer_id: int | None,
                         source_ids: list[int] | None = None) -> list[dict]:
    """仅对已经过客户和会话或需求范围过滤的当页记录补充合并前的档案号。"""
    if source_ids is None:
        source_ids = [row["customer_id"] for row in rows]
    sources = {source for source in source_ids if source is not None and source != customer_id}
    if sources:
        numbers = dict(db.execute(select(Customer.id, Customer.customer_no).where(Customer.id.in_(sources))).all())
        for row, source in zip(rows, source_ids, strict=True):
            if source in numbers:
                row["source_customer_no"] = numbers[source]
    return rows
