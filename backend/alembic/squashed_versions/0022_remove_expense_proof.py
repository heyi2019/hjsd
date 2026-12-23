"""移除回收、提号附加支出的预置凭证字段，保留流水及附件。"""
from alembic import op
from sqlalchemy import text

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None
RELEASE_FORM_FIELD_REMOVALS = (("HS", "expense_proof_images"), ("TH", "expense_proof_images"))


def upgrade() -> None:
    for scope, key in RELEASE_FORM_FIELD_REMOVALS:
        op.execute(text("DELETE FROM order_form_fields WHERE order_type_code=:scope "
                        "AND field_key=:key AND is_custom=false").bindparams(scope=scope, key=key))


def downgrade() -> None:
    raise RuntimeError("0022 不能自动降级，无法还原原有字段设置，请恢复升级前备份")
