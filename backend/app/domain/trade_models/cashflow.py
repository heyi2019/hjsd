"""现金流、对账与利润分配（FIN-01~04）。"""

from __future__ import annotations

from app.domain.base import TeamOwnershipMixin
from app.domain.base import Base
from app.core.money import Amount
from app.domain.base import (
    AuditMixin,
    TimestampMixin,
)
from app.domain.enums import (
    AccountingAttribute,
    AllocationRole,
    CashflowLedgerType,
    CashflowSourceType,
    Direction,
    ReconciliationStatus,
)
from datetime import (
    date,
    datetime,
)
from sqlalchemy import (
    ARRAY,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    text,
    UniqueConstraint,
)
from sqlalchemy.orm import (
    Mapped,
    mapped_column,
)

# 普通收支与报表明细补集共用同一谓词。NULL 分类也必须由明细分支处理。
_ORDINARY = """{prefix}order_id IS NULL AND {prefix}ledger_type='STUDIO' AND {prefix}source_type='MANUAL'
            AND {prefix}entry_source IS DISTINCT FROM 'PAYROLL'
            AND {prefix}category NOT IN ('REBATE','DEPOSIT_HOLD','DEPOSIT_RELEASE','DEPOSIT_LOSS','TRANSFER')
            AND (({prefix}direction='IN' AND {prefix}accounting_attribute='SELF_REVENUE' AND {prefix}category<>'投资款')
              OR ({prefix}direction='OUT' AND {prefix}accounting_attribute='OPERATING_EXPENSE' AND {prefix}category<>'利润提取'))"""
ORDINARY_STUDIO_SQL = _ORDINARY.format(prefix="")
REPORT_SPECIAL_SQL = f"({_ORDINARY.format(prefix='cashflow.')}) IS NOT TRUE"


class Cashflow(Base, AuditMixin):
    """现金流：必属池；每笔流水可追溯到来源订单或订单事件。"""

    __tablename__ = "cashflow"
    __table_args__ = (
        CheckConstraint(
            f"ledger_type IN {CashflowLedgerType.values()!r}".replace("[", "(").replace("]", ")"),
            name="cashflow_ledger_type_valid",
        ),
        CheckConstraint(
            f"accounting_attribute IN {AccountingAttribute.values()!r}"
            .replace("[", "(")
            .replace("]", ")"),
            name="cashflow_accounting_attribute_valid",
        ),
        CheckConstraint(
            f"direction IN {Direction.values()!r}".replace("[", "(").replace("]", ")"),
            name="cashflow_direction_valid",
        ),
        CheckConstraint(
            "source_type != 'TRANSFER' OR source_id IS NOT NULL",
            name="transfer_source_required",
        ),
        UniqueConstraint("team_id", "flow_no", name="uq_cashflow_no", postgresql_nulls_not_distinct=True),
        # 业务事件可关联多条流水；普通售出只登记一笔收款。
        Index("ix_cashflow_pool_date", "pool_id", "occurred_on"),
        Index("ix_cashflow_order", "order_id"),
        Index("ix_cashflow_source", "source_type", "source_id"),
        Index("ix_cashflow_ledger_type", "ledger_type"),
        Index("ix_cashflow_accounting_attribute", "accounting_attribute"),
        CheckConstraint("amount >= 0", name="amount_nonneg"),
        Index("ix_cashflow_day_id", "occurred_on", "id"),
        Index("ix_cashflow_studio_special", "occurred_on", "id", postgresql_where=text(
            "ledger_type='STUDIO' AND order_id IS NULL AND deleted_at IS NULL "
            "AND (entry_source='PAYROLL' OR source_type='REVERSAL')")),
        Index("ix_cashflow_report_special", "occurred_on", postgresql_where=text(
            f"deleted_at IS NULL AND ({ORDINARY_STUDIO_SQL}) IS NOT TRUE")),
        CheckConstraint(
            f"source_type IN {CashflowSourceType.values()!r}".replace("[", "(").replace("]", ")"),
            name="cashflow_source_type_valid",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    flow_no: Mapped[str] = mapped_column(String(32), nullable=False)
    pool_id: Mapped[int] = mapped_column(
        ForeignKey("pools.id", ondelete="RESTRICT"), nullable=False
    )
    occurred_on: Mapped[date] = mapped_column(Date, nullable=False)
    ledger_type: Mapped[str] = mapped_column(
        String(16), nullable=False, default=CashflowLedgerType.BUSINESS.value,
        server_default=CashflowLedgerType.BUSINESS.value,
    )
    accounting_attribute: Mapped[str] = mapped_column(
        String(32), nullable=False, default=AccountingAttribute.OPERATING_EXPENSE.value,
        server_default=AccountingAttribute.OPERATING_EXPENSE.value,
    )
    category: Mapped[str] = mapped_column(String(32), nullable=False, default="OTHER")
    direction: Mapped[str] = mapped_column(String(8), nullable=False)
    amount: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    source_type: Mapped[str] = mapped_column(
        String(24), nullable=False, default=CashflowSourceType.MANUAL.value,
        server_default=CashflowSourceType.MANUAL.value,
    )
    source_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    order_id: Mapped[int | None] = mapped_column(
        ForeignKey("orders.id", ondelete="SET NULL"), nullable=True
    )
    reviewed_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    reversal_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 仅在来源确定时记录登记入口，历史流水保留未知。
    entry_source: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # 工作室手工收支误登记时保留原凭证，从有效流水中移除。
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    # 表单字段配置体系：工作室（STUDIOEXP）等自定义字段值。
    form_extra: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # 与订单业务事件一致：资金登记可指定一个或多个实际操作人。
    operator_user_ids: Mapped[list[int] | None] = mapped_column(JSON, nullable=True)


class Reconciliation(Base, AuditMixin):
    """按资金账户和对账日期登记的余额对账记录。"""

    __tablename__ = "reconciliations"
    __table_args__ = (
        UniqueConstraint(
            "pool_id",
            "reconciled_on",
            "account_label",
            name="uq_reconciliations_scope",
        ),
        Index("ix_reconciliations_pool_date", "pool_id", "reconciled_on"),
        CheckConstraint(
            f"status IN {ReconciliationStatus.values()!r}"
            .replace("[", "(")
            .replace("]", ")"),
            name="reconciliation_status_valid",
        ),
        CheckConstraint("statement_balance >= 0", name="reconciliation_statement_nonneg"),
        CheckConstraint(
            "difference = statement_balance - system_balance",
            name="difference_matches_balances",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    pool_id: Mapped[int] = mapped_column(
        ForeignKey("pools.id", ondelete="RESTRICT"), nullable=False
    )
    reconciled_on: Mapped[date] = mapped_column(Date, nullable=False)
    account_label: Mapped[str] = mapped_column(String(128), nullable=False)
    system_balance: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    statement_balance: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    # 当日校准已纳入的流水，空数组表示当天尚无流水。补登历史日按整日截取。
    calibration_flow_ids: Mapped[list[int] | None] = mapped_column(ARRAY(Integer), nullable=True)
    adjust_balance: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    difference: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    status: Mapped[str] = mapped_column(
        String(16), nullable=False, default=ReconciliationStatus.OPEN.value
    )
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    unmatched_flow_ids: Mapped[list[int]] = mapped_column(JSON, nullable=False, default=list)
    resolved_by: Mapped[str | None] = mapped_column(String(64), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # FUNDRECON 作用域自定义字段值。
    form_extra: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class CalibrationCorrection(Base, AuditMixin):
    """校准更正只追加，按同一对账记录的主键顺序取最新实盘额。"""

    __tablename__ = "calibration_corrections"
    __table_args__ = (
        Index("ix_calibration_corrections_record", "reconciliation_id", "id"),
        CheckConstraint("statement_balance >= 0", name="calibration_balance_nonneg"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    reconciliation_id: Mapped[int] = mapped_column(ForeignKey("reconciliations.id", ondelete="RESTRICT"))
    statement_balance: Mapped[object] = mapped_column(Amount, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)


class BalanceSnapshot(Base, AuditMixin):
    """资金账户对账时点余额快照（FIN-01-05）：随对账固化，不可篡改。

    同一资金账户同一天只固化一份系统余额，历史对账保留首次快照。余额可为负
    （历史支出可能透支），故不设非负约束。
    """

    __tablename__ = "balance_snapshots"
    __table_args__ = (
        UniqueConstraint("pool_id", "snapshot_on", name="uq_balance_snapshots_scope"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    pool_id: Mapped[int] = mapped_column(
        ForeignKey("pools.id", ondelete="RESTRICT"), nullable=False
    )
    snapshot_on: Mapped[date] = mapped_column(Date, nullable=False)
    balance: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    reconciliation_id: Mapped[int] = mapped_column(
        ForeignKey("reconciliations.id", ondelete="RESTRICT"), nullable=False
    )


class OrderProfitAllocation(Base, TimestampMixin, TeamOwnershipMixin):
    """多人利润分配：同订单有效比例合计必须为 100%（BAS-06-03）。"""

    __tablename__ = "order_profit_allocations"
    __table_args__ = (
        Index("ix_order_profit_allocations_user_id", "user_id"),
        UniqueConstraint("order_id", "allocation_type", "user_id", "role", name="uq_order_profit_alloc"),
        CheckConstraint(
            f"role IN {AllocationRole.values()!r}".replace("[", "(").replace("]", ")"),
            name="allocation_role_valid",
        ),
        CheckConstraint("allocation_rate >= 0", name="rate_nonneg"),
        CheckConstraint("allocation_rate <= 100", name="rate_max"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    order_id: Mapped[int] = mapped_column(
        ForeignKey("orders.id", ondelete="CASCADE"), nullable=False
    )
    allocation_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    user_id: Mapped[int | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    role: Mapped[str] = mapped_column(String(32), nullable=False)
    allocation_rate: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
    # 按金额分润：与 allocation_rate 互斥（二者都为选填，填哪个用哪个）。
    # 可为负：亏损单按金额分润时存负数，表示该人分担的亏损额（利润 -1000、填 -300）。
    # 报表取数口径：allocation_amount != 0 时直接作为该人的应付基数，
    # 否则回退 利润 × allocation_rate / 100。判据用 != 而非 > 0，否则负金额会被
    # 误判成「未填」而回退比例，亏损分润就算错。
    allocation_amount: Mapped[object] = mapped_column(Amount, nullable=False, default=0)
