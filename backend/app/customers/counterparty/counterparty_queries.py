"""合作方列表、数量和选择器查询。"""
from __future__ import annotations

from collections.abc import Sequence
from datetime import date
from typing import Any

from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session

from app.core.like_pattern import like_contains
from app.domain.enums import CounterpartyStatus
from app.domain.parties import Counterparty
from app.shared.user_identity import actor_names
from app.domain.options import OptionSet
from ..shared.party_fields import apply_created_range, created_range_conditions, creation_counts


def _keyword_filter(stmt: Select[Any], keyword: str | None) -> Select[Any]:
    if not keyword:
        return stmt
    pattern, escape = like_contains(keyword)
    return stmt.where(or_(*(
        column.ilike(pattern, escape=escape)
        for column in (Counterparty.counterparty_no, Counterparty.display_name, Counterparty.contact_name,
                       Counterparty.phone, Counterparty.wechat, Counterparty.qq)
    )))


def _filter_counterparties(
    session: Session, stmt: Select[Any], *, type: str | None, status: str | None,
    created_by: Sequence[str] | None, keyword: str | None,
    created_from: date | None, created_to: date | None,
) -> Select[Any]:
    stmt = _keyword_filter(apply_created_range(stmt, Counterparty.created_at, created_from, created_to), keyword)
    if type:
        stmt = stmt.where(Counterparty.type == type)
    if status:
        stmt = stmt.where(Counterparty.status == status)
    if created_by:
        stmt = stmt.where(Counterparty.created_by.in_(actor_names(session, created_by)))
    return stmt


def list_counterparties(
    session: Session,
    *,
    type: str | None = None,
    status: str | None = None,
    created_by: Sequence[str] | None = None,
    keyword: str | None = None,
    limit: int,
    offset: int = 0,
    sort_desc: bool = False,
    created_from: date | None = None,
    created_to: date | None = None,
) -> list[Counterparty]:
    stmt = _filter_counterparties(session, select(Counterparty), type=type, status=status,
                                  created_by=created_by, keyword=keyword,
                                  created_from=created_from, created_to=created_to)
    stmt = stmt.limit(limit).offset(offset)
    return list(session.scalars(stmt.order_by(Counterparty.created_at.desc() if sort_desc else Counterparty.created_at.asc(), Counterparty.id.desc() if sort_desc else Counterparty.id.asc())).all())


def list_counterparty_options(
    session: Session, *, type: str | None = None, keyword: str = "", exact: bool = False,
    include_contact_hint: bool = False,
):
    name = keyword.strip()
    # 合并候选从同一份档案快照计算版本，普通选择器仍只查三列。
    stmt = select(Counterparty) if include_contact_hint else select(
        Counterparty.id, Counterparty.counterparty_no, Counterparty.display_name,
    )
    stmt = stmt.where(Counterparty.status == CounterpartyStatus.ACTIVE.value)
    types = session.scalar(select(OptionSet).where(OptionSet.code == "COUNTERPARTY_TYPE"))
    if types is not None:
        enabled = [item["value"] for item in types.options or [] if isinstance(item, dict) and not item.get("disabled") and "value" in item]
        stmt = stmt.where(Counterparty.type.in_(enabled))
    if type:
        stmt = stmt.where(Counterparty.type == type)
    if exact:
        stmt = stmt.where(Counterparty.display_name == name)
    elif name:
        pattern, escape = like_contains(name)
        stmt = stmt.where(or_(Counterparty.counterparty_no.ilike(pattern, escape=escape),
                              Counterparty.display_name.ilike(pattern, escape=escape)))
        stmt = stmt.order_by((func.lower(Counterparty.counterparty_no) == name.lower()).desc())
    result = session.execute(stmt.order_by(Counterparty.created_at, Counterparty.id).limit(20))
    return result.scalars().all() if include_contact_hint else result.all()


def counterparty_counts(
    session: Session, *, today_date: date, type: str | None, status: str | None,
    created_by: Sequence[str] | None, keyword: str | None,
    created_from: date | None = None, created_to: date | None = None,
) -> dict[str, int]:
    # 只有分页总数限定创建日期，三项汇总保留其他筛选条件。
    created = Counterparty.created_at
    stmt = select(
        func.count().filter(*created_range_conditions(created, created_from, created_to)).label("total"),
        *creation_counts(created, today_date),
    ).select_from(Counterparty)
    stmt = _filter_counterparties(
        session, stmt, type=type, status=status, created_by=created_by, keyword=keyword,
        created_from=None, created_to=None,
    )
    return dict(session.execute(stmt).mappings().one())
