"""增加工资项目及工资单，保留既有业务数据。"""
from alembic import op

from app.domain.payroll import PayrollAdjustment, PayrollItem, PayrollOrderLock, PayrollPayment, PayrollProject, PayrollSettings, PayrollStatement

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    for model in (PayrollSettings, PayrollProject, PayrollStatement, PayrollItem, PayrollOrderLock, PayrollPayment, PayrollAdjustment):
        model.__table__.create(bind=bind, checkfirst=True)


def downgrade() -> None:
    raise RuntimeError("工资数据不能自动降级，回退需恢复迁移前备份")
