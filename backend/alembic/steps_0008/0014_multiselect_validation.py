"""检查历史多选值，避免移除重复值兼容时静默改写。"""
from alembic import op
import sqlalchemy as sa

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

FORM_EXTRA_TABLES = (
    "cashflow", "counterparties", "customer_leads", "customers", "deposits",
    "installments", "order_events", "orders", "rebate_records", "reconciliations", "stocks",
)


def upgrade() -> None:
    bind = op.get_bind()
    for table in FORM_EXTRA_TABLES:
        row = bind.execute(sa.text(f"""
            SELECT v.key
            FROM {table} AS item
            CROSS JOIN LATERAL jsonb_each(
                CASE WHEN jsonb_typeof(item.form_extra::jsonb) = 'object'
                     THEN item.form_extra::jsonb ELSE '{{}}'::jsonb END
            ) AS v
            WHERE EXISTS (SELECT 1 FROM order_form_fields f WHERE f.field_type='MULTI_SELECT' AND f.field_key=v.key)
              AND EXISTS (
                SELECT 1 FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(v.value)='array' THEN v.value ELSE '[]'::jsonb END
                ) AS choice GROUP BY choice HAVING count(*) > 1
              )
            LIMIT 1
        """)).first()
        if row:
            raise ValueError(f"历史多选字段包含重复值：{table}.{row.key}；请先核查并处理原值")


def downgrade() -> None:
    raise RuntimeError("多选字段校验迁移不能自动降级；回退需恢复迁移前备份")
