"""客户需求跟进安排；已有需求留空。"""
from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE customer_leads ADD COLUMN IF NOT EXISTS followup_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL")
    op.execute("ALTER TABLE customer_leads ADD COLUMN IF NOT EXISTS next_followup_date DATE")
    op.execute("CREATE INDEX IF NOT EXISTS ix_customer_leads_followup ON customer_leads (followup_user_id, status, next_followup_date)")


def downgrade() -> None:
    raise RuntimeError("回退跟进安排需恢复迁移前备份")
