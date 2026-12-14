"""建单自定义字段输入规则、板块布局与列表偏好、合作方合并与档案状态、账户对账校准及更正。"""
from alembic import op
import sqlalchemy as sa

from app.domain.lists import ListViewPreference
from app.domain.trade_models.cashflow import CalibrationCorrection

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade() -> None:
    ListViewPreference.__table__.create(op.get_bind(), checkfirst=True)
    op.execute("ALTER TABLE order_form_section_labels ADD COLUMN IF NOT EXISTS layout JSON")
    op.execute("ALTER TABLE order_form_fields ADD COLUMN IF NOT EXISTS input_rules JSON")

    op.execute("ALTER TABLE reconciliations ADD COLUMN IF NOT EXISTS adjust_balance BOOLEAN NOT NULL DEFAULT FALSE")
    op.execute("ALTER TABLE reconciliations ADD COLUMN IF NOT EXISTS calibration_flow_ids INTEGER[]")
    CalibrationCorrection.__table__.create(op.get_bind(), checkfirst=True)
    _upgrade_party_statuses()


def _upgrade_party_statuses() -> None:
    op.execute("""
        ALTER TABLE counterparties ADD COLUMN IF NOT EXISTS merged_into_id INTEGER
        CONSTRAINT fk_counterparties_merged_into_id REFERENCES counterparties(id) ON DELETE RESTRICT
    """)
    op.execute("""
        ALTER TABLE counterparties
        DROP CONSTRAINT IF EXISTS ck_counterparties_counterparty_status_valid,
        ADD CONSTRAINT ck_counterparties_counterparty_status_valid
        CHECK (status IN ('ACTIVE', 'DISABLED', 'MERGED'))
    """)
    options = sa.table("option_sets", sa.column("code"), sa.column("options", sa.JSON()))
    conn = op.get_bind()
    codes = ("CUSTOMER_STATUS", "COUNTERPARTY_STATUS", "AUDIT_ACTION")
    for code, items in conn.execute(sa.select(options).where(options.c.code.in_(codes))):
        labels = ({"COUNTERPARTY_MERGE": "合并合作方", "CALIBRATION_CORRECT": "更正校准余额"} if code == "AUDIT_ACTION" else
                  {"ACTIVE": "正常", "DISABLED": "已拉黑", "MERGED": "已合并"})
        updated = [{**item, "label": labels.pop(item["value"])} if item["value"] in labels else item
                   for item in (items or [])]
        updated.extend({"value": value, "label": label} for value, label in labels.items())
        if updated != items:
            conn.execute(options.update().where(options.c.code == code).values(options=updated))


def downgrade() -> None:
    raise RuntimeError("0017 不能自动降级，请恢复升级前备份，禁止删除字段配置")
