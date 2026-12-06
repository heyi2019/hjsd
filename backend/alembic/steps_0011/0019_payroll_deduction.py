"""关联工资扣款收入，保留既有工资流水。"""
from alembic import op
import sqlalchemy as sa

revision = "0019"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if "deduction_cashflow_id" not in {column["name"] for column in sa.inspect(bind).get_columns("payroll_payments")}:
        op.add_column("payroll_payments", sa.Column("deduction_cashflow_id", sa.Integer(), nullable=True))
        op.create_foreign_key("fk_payroll_payment_deduction_flow", "payroll_payments", "cashflow",
                              ["deduction_cashflow_id"], ["id"], ondelete="RESTRICT")


def downgrade() -> None:
    raise RuntimeError("工资数据不能自动降级，回退需恢复迁移前备份")
