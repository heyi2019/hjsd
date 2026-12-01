"""保存新自定义列的表单来源，历史来源保留未知。"""
from alembic import op
import sqlalchemy as sa

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "source_scope" not in {column["name"] for column in sa.inspect(op.get_bind()).get_columns("list_custom_columns")}:
        op.add_column("list_custom_columns", sa.Column("source_scope", sa.String(32), nullable=True))


def downgrade() -> None:
    raise RuntimeError("自定义列来源迁移不能自动降级；回退需恢复迁移前备份")
