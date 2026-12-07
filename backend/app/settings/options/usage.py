"""工作室科目使用情况，用于保护已有流水。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.cashflow import Cashflow

STUDIO_CATEGORY_DIRECTIONS = {"STUDIO_INCOME_ITEM": "IN", "STUDIO_EXPENSE_ITEM": "OUT"}


def used_studio_categories(session: Session, code: str) -> set[str]:
    direction = STUDIO_CATEGORY_DIRECTIONS.get(code)
    if not direction:
        return set()
    return set(session.scalars(select(Cashflow.category).where(
        Cashflow.ledger_type == "STUDIO", Cashflow.direction == direction,
    ).distinct()).all())
