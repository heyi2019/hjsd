"""0006：移除四项已下线的表单配置。"""
from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    scopes = "'ORDEREDIT', 'FUNDFLOW', 'FUNDREVERSE', 'FUNDREPAIR'"
    op.execute(sa.text(f"DELETE FROM order_form_fields WHERE order_type_code IN ({scopes})"))
    op.execute(sa.text(f"DELETE FROM order_form_section_labels WHERE order_type_code IN ({scopes})"))


def downgrade() -> None:
    raise RuntimeError("已删除的表单配置不能自动降级；回退需恢复迁移前备份")
