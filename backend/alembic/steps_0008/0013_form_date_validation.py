"""检查历史日期扩展值，避免移除时间后缀兼容时静默改写。"""
from datetime import date

from alembic import op
import sqlalchemy as sa

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

# 这些实体均可保存 order_form_fields 所定义的 form_extra。
FORM_EXTRA_TABLES = (
    "cashflow", "counterparties", "customer_leads", "customers", "deposits",
    "installments", "order_events", "orders", "rebate_records", "reconciliations", "stocks",
)


def upgrade() -> None:
    bind = op.get_bind()
    for table in FORM_EXTRA_TABLES:
        rows = bind.execute(sa.text(f"""
            SELECT v.key, v.value #>> '{{}}' AS value
            FROM {table} AS item
            CROSS JOIN LATERAL jsonb_each(
                CASE WHEN jsonb_typeof(item.form_extra::jsonb) = 'object'
                     THEN item.form_extra::jsonb ELSE '{{}}'::jsonb END
            ) AS v
            WHERE jsonb_typeof(v.value) = 'string'
              AND length(btrim(v.value #>> '{{}}')) > 10
              AND EXISTS (SELECT 1 FROM order_form_fields f WHERE f.field_type='DATE' AND f.field_key=v.key)
        """))
        for row in rows:
            value = row.value.strip()
            try:
                date.fromisoformat(value)
                continue
            except ValueError:
                pass
            try:
                date.fromisoformat(value[:10])
            except ValueError:
                continue
            # 不能假定时间后缀无业务含义，也不能仅凭键名推断历史作用域。
            raise ValueError(f"历史日期字段包含时间后缀：{table}.{row.key}；请先核查并处理原值")


def downgrade() -> None:
    raise RuntimeError("日期字段校验迁移不能自动降级；回退需恢复迁移前备份")
