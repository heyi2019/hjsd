"""统一资金账户状态文案。"""
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE option_sets SET options = (
            SELECT jsonb_agg(
                CASE item->>'value'
                    WHEN 'ACTIVE' THEN item || jsonb_build_object('label', '启用')
                    WHEN 'DISABLED' THEN item || jsonb_build_object('label', '停用')
                    ELSE item
                END ORDER BY ordinal
            )
            FROM jsonb_array_elements(option_sets.options::jsonb) WITH ORDINALITY AS entries(item, ordinal)
        )
        WHERE code = 'POOL_STATUS' AND jsonb_typeof(options::jsonb) = 'array'
          AND jsonb_array_length(options::jsonb) > 0
    """)


def downgrade() -> None:
    raise RuntimeError("资金账户状态文案迁移不能自动降级，回退需恢复迁移前备份")
