"""修正需求状态的旧文案，保留其他选项及已有自定义名称。"""
import json

from alembic import op
import sqlalchemy as sa

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    row = bind.execute(sa.text("SELECT options FROM option_sets WHERE code='LEAD_STATUS' FOR UPDATE")).first()
    if row is None or row.options is None:
        return
    if not isinstance(row.options, list) or any(not isinstance(item, dict) for item in row.options):
        raise ValueError("需求状态字典格式异常，请核查后迁移")
    options = [
        {**item, "label": "待跟进"} if item.get("value") == "OPEN" and item.get("label") == "未结算" else item
        for item in row.options
    ]
    if options != row.options:
        bind.execute(sa.text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='LEAD_STATUS'"), {"options": json.dumps(options, ensure_ascii=False)})


def downgrade() -> None:
    raise RuntimeError("需求状态字典迁移不能自动降级；回退需恢复迁移前备份")
