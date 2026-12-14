"""建单自定义字段输入规则、板块布局与列表偏好。"""
from alembic import op

from app.domain.lists import ListViewPreference

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    ListViewPreference.__table__.create(op.get_bind(), checkfirst=True)
    op.execute("ALTER TABLE order_form_section_labels ADD COLUMN IF NOT EXISTS layout JSON")
    op.execute("ALTER TABLE order_form_fields ADD COLUMN IF NOT EXISTS input_rules JSON")


def downgrade() -> None:
    raise RuntimeError("0017 不能自动降级，请恢复升级前备份，禁止删除字段配置")
