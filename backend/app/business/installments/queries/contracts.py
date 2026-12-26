"""合约列表分页和总笔数，共用与导出及合计相同的筛选条件。"""
from __future__ import annotations

from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order

from .filters import apply_installment_filters


def list_installments(
    session: Session,
    *,
    keyword: str | None = None, inst_no: str | None = None,
    status: str | None = None,
    order_id: int | None = None,
    contract_type: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    limit: int | None = None,
    offset: int = 0,
    sort_desc: bool = False,
) -> list[Installment]:
    stmt = apply_installment_filters(
        select(Installment).join(Order, Order.id == Installment.order_id),
        session=session, keyword=keyword, inst_no=inst_no,
        status=status,
        order_id=order_id,
        contract_type=contract_type,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        user=user,
    )
    ordering = Installment.id.desc() if sort_desc else Installment.id.asc()
    return list(session.scalars(stmt.order_by(ordering).limit(limit).offset(offset)).all())


def count_installments(
    session: Session, *, keyword: str | None = None, inst_no: str | None = None, status: str | None = None, order_id: int | None = None,
    contract_type: str | None = None, trade_date_from: date | None = None,
    trade_date_to: date | None = None, user: CurrentUser | None = None,
) -> int:
    stmt = apply_installment_filters(
        select(func.count(Installment.id)).join(Order, Order.id == Installment.order_id),
        session=session, keyword=keyword, inst_no=inst_no, status=status, order_id=order_id, contract_type=contract_type,
        trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=user,
    )
    return int(session.scalar(stmt) or 0)
