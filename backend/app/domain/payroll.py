"""工资项目、工资单及工资明细。"""
from datetime import date, datetime

from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.money import Amount
from app.domain.base import AuditMixin, Base


class PayrollSettings(Base, AuditMixin):
    __tablename__ = "payroll_settings"
    __table_args__ = (CheckConstraint("id = 1", name="payroll_settings_singleton"),
                      CheckConstraint("payday BETWEEN 1 AND 31", name="payroll_settings_payday"))
    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    payday: Mapped[int] = mapped_column(Integer, nullable=False)


class PayrollPeriodPolicy(Base, AuditMixin):
    __tablename__ = "payroll_period_policies"
    __table_args__ = (UniqueConstraint("team_id", "effective_from", name="uq_payroll_period_effective", postgresql_nulls_not_distinct=True),
                      CheckConstraint("start_day BETWEEN 1 AND 31", name="payroll_period_start_day"))
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    effective_from: Mapped[date] = mapped_column(Date, nullable=False)
    start_day: Mapped[int] = mapped_column(Integer, nullable=False)


class PayrollProject(Base, AuditMixin):
    __tablename__ = "payroll_projects"
    __table_args__ = (CheckConstraint("kind IN ('BONUS', 'DEDUCTION')", name="payroll_project_kind"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class PayrollStatement(Base, AuditMixin):
    __tablename__ = "payroll_statements"
    __table_args__ = (UniqueConstraint("team_id", "month", "user_id", name="uq_payroll_month_user", postgresql_nulls_not_distinct=True),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    month: Mapped[date] = mapped_column(Date, nullable=False)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    locked_at: Mapped[datetime | None] = mapped_column(DateTime)
    snapshot: Mapped[dict | None] = mapped_column(JSON)


class PayrollItem(Base, AuditMixin):
    __tablename__ = "payroll_items"
    __table_args__ = (CheckConstraint("amount > 0", name="payroll_item_positive"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    statement_id: Mapped[int] = mapped_column(ForeignKey("payroll_statements.id", ondelete="RESTRICT"), nullable=False)
    project_id: Mapped[int] = mapped_column(ForeignKey("payroll_projects.id", ondelete="RESTRICT"), nullable=False)
    project_name: Mapped[str] = mapped_column(String(100), nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    amount: Mapped[object] = mapped_column(Amount, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime)


class PayrollOrderLock(Base, AuditMixin):
    __tablename__ = "payroll_order_locks"
    __table_args__ = (UniqueConstraint("order_id", name="uq_payroll_order_lock"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id", ondelete="RESTRICT"), nullable=False)
    month: Mapped[date] = mapped_column(Date, nullable=False)
    snapshot: Mapped[dict] = mapped_column(JSON, nullable=False)


class PayrollPayment(Base, AuditMixin):
    __tablename__ = "payroll_payments"
    __table_args__ = (UniqueConstraint("cashflow_id", name="uq_payroll_payment_cashflow"),
                      CheckConstraint("amount > 0", name="payroll_payment_positive"))
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    statement_id: Mapped[int] = mapped_column(ForeignKey("payroll_statements.id", ondelete="RESTRICT"), nullable=False)
    cashflow_id: Mapped[int] = mapped_column(ForeignKey("cashflow.id", ondelete="RESTRICT"), nullable=False)
    deduction_cashflow_id: Mapped[int | None] = mapped_column(ForeignKey("cashflow.id", ondelete="RESTRICT"))
    amount: Mapped[object] = mapped_column(Amount, nullable=False)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime)


class PayrollAdjustment(Base, AuditMixin):
    __tablename__ = "payroll_adjustments"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    statement_id: Mapped[int] = mapped_column(ForeignKey("payroll_statements.id", ondelete="RESTRICT"), nullable=False)
    order_lock_id: Mapped[int | None] = mapped_column(ForeignKey("payroll_order_locks.id", ondelete="RESTRICT"))
    amount: Mapped[object] = mapped_column(Amount, nullable=False)
    detail: Mapped[dict] = mapped_column(JSON, nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime)
