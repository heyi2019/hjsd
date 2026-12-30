"""合约列表分页和总笔数，共用与导出及合计相同的筛选条件。"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session, load_only

from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.domain.trade_models.account import Account

from .filters import apply_installment_filters


def _contract_query(session: Session, sort_desc: bool, **filters):
    stmt = apply_installment_filters(
        select(Installment).join(Order, Order.id == Installment.order_id),
        session=session, **filters,
    )
    ordering = Installment.id.desc() if sort_desc else Installment.id.asc()
    return stmt, ordering


def list_installments(
    session: Session, *, limit: int | None = None, offset: int = 0, sort_desc: bool = False, **filters,
) -> list[Installment]:
    stmt, ordering = _contract_query(session, sort_desc, **filters)
    return list(session.scalars(stmt.order_by(ordering).limit(limit).offset(offset)))


def installment_page(
    session: Session, *, limit: int, offset: int, sort_desc: bool, **filters,
) -> tuple[list[Installment], int, dict[int, tuple[Order, Account | None]]]:
    stmt, ordering = _contract_query(session, sort_desc, **filters)
    count = stmt.with_only_columns(func.count(Installment.id), maintain_column_froms=True)
    # 普通翻页在同一快照中独立计数，允许有序扫描拿够一页即停。
    # 关键字与状态涉及客户快照或期次匹配，只评估一次这类复杂筛选。
    if filters.get("keyword") or filters.get("status"):
        total = func.count().over()
    else:
        total = count.correlate(None).scalar_subquery()
    page = stmt.with_only_columns(
        Installment.id, total.label("total"), maintain_column_froms=True,
    ).order_by(ordering).limit(limit).offset(offset).subquery()
    rows = session.execute(
        # 先分页，再按主键补齐本页订单和账号。无账号的历史合约仍使用订单快照。
        select(Installment, page.c.total, Order, Account)
        .select_from(Installment).join(page, page.c.id == Installment.id)
        .join(Order, Order.id == Installment.order_id).outerjoin(Account, Account.id == Order.account_id)
        .options(
            load_only(Order.id, Order.order_no, Order.order_type, Order.trade_date, Order.account_id,
                      Order.account_snapshot, Order.form_extra),
            load_only(Account.id, Account.game_type, Account.game_account, Account.business_mode, Account.bound_phone),
        ).order_by(ordering)
    ).all()
    if rows:
        related = {order.id: (order, account) for _, _, order, account in rows}
        return [item for item, *_ in rows], rows[0].total, related
    # 仅越界空页缺失总数，前端需要真实笔数才能退回最后一页。
    if not offset:
        return [], 0, {}
    return [], int(session.scalar(count) or 0), {}
