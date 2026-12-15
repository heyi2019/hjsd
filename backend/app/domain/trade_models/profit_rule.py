"""按有效期生效的订单分润规则。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import CheckConstraint, Date, Integer, Numeric, String
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.base import AuditMixin, Base


class ProfitAllocationRule(Base, AuditMixin):
    __tablename__ = "profit_allocation_rules"
    __table_args__ = (
        CheckConstraint("direction IN ('BOTH', 'PROFIT', 'LOSS')", name="profit_rule_direction_valid"),
        CheckConstraint("rule_type IN ('profit_allocation_rule_01', 'profit_allocation_rule_02')", name="profit_rule_type_valid"),
        CheckConstraint("starts_on IS NULL OR ends_on IS NULL OR starts_on <= ends_on", name="profit_rule_dates_valid"),
        CheckConstraint(
            "(rule_type = 'profit_allocation_rule_01' AND profit_rate IS NULL AND loss_rate IS NULL) OR "
            "(rule_type = 'profit_allocation_rule_02' "
            "AND (profit_rate IS NOT NULL) = (direction <> 'LOSS') "
            "AND (loss_rate IS NOT NULL) = (direction <> 'PROFIT') "
            "AND (profit_rate IS NULL OR profit_rate BETWEEN 0 AND 100) "
            "AND (loss_rate IS NULL OR loss_rate BETWEEN 0 AND 100))",
            name="profit_rule_rates_valid",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    direction: Mapped[str] = mapped_column(String(6), nullable=False, server_default="BOTH")
    rule_type: Mapped[str] = mapped_column(String(32), nullable=False)
    starts_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    ends_on: Mapped[date | None] = mapped_column(Date, nullable=True)
    profit_rate: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
    loss_rate: Mapped[Decimal | None] = mapped_column(Numeric(5, 2), nullable=True)
