"""统一售出弹窗客户备注标签：SALEREC/SALETH/SALEDG 的 note label「备注」→「客户备注」。

与建单（HS）的「客户备注」术语对齐，消除售出弹窗客户备注与建单不一致的问题。
仅当 label 仍为旧文案「备注」时改写，管理员已自定义的名称不覆盖。
"""
from alembic import op
import sqlalchemy as sa

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT id, label FROM order_form_fields "
            "WHERE order_type_code IN ('SALEREC', 'SALETH', 'SALEDG') "
            "AND field_key = 'note'"
        )
    ).fetchall()
    for row in rows:
        if row._mapping["label"] == "备注":
            bind.execute(
                sa.text("UPDATE order_form_fields SET label = '客户备注' WHERE id = :id"),
                {"id": row._mapping["id"]},
            )


def downgrade() -> None:
    raise RuntimeError("售出客户备注文案迁移不能自动降级；回退需恢复迁移前备份")
