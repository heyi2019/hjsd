"""配置选项使用情况，用于保护已有业务数据。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.cashflow import Cashflow
from app.domain.parties import Counterparty

STUDIO_CATEGORY_DIRECTIONS = {"STUDIO_INCOME_ITEM": "IN", "STUDIO_EXPENSE_ITEM": "OUT"}


def used_studio_categories(session: Session, code: str) -> set[str]:
    direction = STUDIO_CATEGORY_DIRECTIONS.get(code)
    if not direction:
        return set()
    return set(session.scalars(select(Cashflow.category).where(
        Cashflow.ledger_type == "STUDIO", Cashflow.direction == direction,
    ).distinct()).all())


def used_counterparty_types(session: Session) -> set[str]:
    return set(session.scalars(select(Counterparty.type).distinct()).all())
