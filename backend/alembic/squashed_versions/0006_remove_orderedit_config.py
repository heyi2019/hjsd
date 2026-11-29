"""0006：移除四项已下线的表单配置。"""
from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None
RELEASE_FORM_FIELD_REMOVALS = (
    ("ORDEREDIT", None), ("FUNDFLOW", None),
    ("FUNDREVERSE", None), ("FUNDREPAIR", None),
)


def upgrade() -> None:
    scopes = [scope for scope, _ in RELEASE_FORM_FIELD_REMOVALS]
    for table in ("order_form_fields", "order_form_section_labels"):
        statement = sa.text(f"DELETE FROM {table} WHERE order_type_code IN :scopes")
        op.execute(statement.bindparams(sa.bindparam("scopes", scopes, expanding=True)))


def downgrade() -> None:
    raise RuntimeError("已删除的表单配置不能自动降级；回退需恢复迁移前备份")
