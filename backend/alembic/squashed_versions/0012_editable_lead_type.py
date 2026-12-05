"""允许在需求类型字典中新增选项。"""
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE customer_leads DROP CONSTRAINT IF EXISTS ck_customer_leads_lead_type_valid")
    op.execute("UPDATE option_sets SET editable = true WHERE code = 'LEAD_TYPE'")


def downgrade() -> None:
    raise RuntimeError("需求类型迁移不能自动降级，回退需恢复迁移前备份")
