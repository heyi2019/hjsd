"""保存工资期次规则版本，保留历史工资。"""
from datetime import date
from alembic import op
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from app.domain.options import OptionSet
from app.domain.payroll import PayrollPeriodPolicy

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.scalar(text("SELECT count(*) FROM payroll_statements")) or bind.scalar(text("SELECT count(*) FROM payroll_order_locks")):
        raise RuntimeError("存在按自然月生成的工资记录，请先核对并制定历史期次处理方案，不能直接切换期次")
    PayrollPeriodPolicy.__table__.create(bind=bind, checkfirst=True)
    session = Session(bind=bind)
    if session.scalar(select(PayrollPeriodPolicy.id).limit(1)) is None:
        row = session.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_PERIOD"))
        try:
            start_day = int(next(item["label"] for item in (row.options if row else []) if item.get("value") == "start_day"))
            if not 1 <= start_day <= 31:
                raise ValueError
        except (StopIteration, ValueError, TypeError, KeyError):
            start_day = 16
        session.add(PayrollPeriodPolicy(effective_from=date(1, 1, 1), start_day=start_day,
                                        created_by="migration", updated_by="migration"))
        session.flush()


def downgrade() -> None:
    raise RuntimeError("工资期次不能自动降级，回退需恢复迁移前备份")
