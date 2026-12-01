"""移除已下线业务类型新建表单的字段配置。"""
from alembic import op
import sqlalchemy as sa

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None
RELEASE_FORM_FIELD_REMOVALS = (("SYSORDER", "code"), ("SYSORDER", "sequence_prefix"))


def upgrade() -> None:
    for scope, key in RELEASE_FORM_FIELD_REMOVALS:
        op.execute(sa.text(
            "DELETE FROM order_form_fields WHERE order_type_code = :scope AND field_key = :key"
        ).bindparams(scope=scope, key=key))


def downgrade() -> None:
    raise RuntimeError("已删除的表单配置不能自动降级；回退需恢复迁移前备份")
