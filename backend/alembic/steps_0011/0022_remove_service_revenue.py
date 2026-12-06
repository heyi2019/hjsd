"""移除未启用的增值服务费收入核算属性，保留历史凭证。"""
from alembic import op
from sqlalchemy import text

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    count = bind.scalar(text("SELECT count(*) FROM cashflow WHERE accounting_attribute = 'SERVICE_REVENUE'"))
    if count:
        raise RuntimeError(f"存在 {count} 笔 SERVICE_REVENUE 流水，请先核对历史凭证及归类后再升级")
    op.execute("""UPDATE option_sets SET options = (
        SELECT COALESCE(json_agg(item ORDER BY position), '[]'::json)
        FROM json_array_elements(option_sets.options) WITH ORDINALITY AS entries(item, position)
        WHERE item->>'value' IS DISTINCT FROM 'SERVICE_REVENUE'
    ) WHERE code = 'FUND_FLOW_ACCOUNTING_ATTRIBUTE' AND json_typeof(options) = 'array'""")
    op.execute("ALTER TABLE cashflow DROP CONSTRAINT IF EXISTS ck_cashflow_cashflow_accounting_attribute_valid")
    op.execute("""ALTER TABLE cashflow ADD CONSTRAINT ck_cashflow_cashflow_accounting_attribute_valid
        CHECK (accounting_attribute IN (
          'SELF_REVENUE', 'SELF_DIRECT_COST', 'TH_DIRECT_COST', 'TH_REVENUE', 'DG_REVENUE',
          'REBATE_INCOME', 'OTHER_INCOME', 'OTHER_EXPENSE', 'OPERATING_EXPENSE', 'DEPOSIT',
          'INTERNAL_TRANSFER', 'REVERSAL', 'REFUND'
        ))""")


def downgrade() -> None:
    raise RuntimeError("核算属性迁移不能自动降级，回退需恢复迁移前备份")
