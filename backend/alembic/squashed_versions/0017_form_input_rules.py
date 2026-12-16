"""建单自定义字段输入规则、板块布局与列表偏好、合作方合并与档案状态、账户对账校准及更正。"""
from alembic import op
import sqlalchemy as sa

from app.domain.lists import ListViewPreference
from app.domain.trade_models.cashflow import CalibrationCorrection, Cashflow
from app.shared.orders.order_amounts import business_cashflow_filter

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
    _restore_calibration_flow_ids()
    CalibrationCorrection.__table__.create(op.get_bind(), checkfirst=True)
    _upgrade_party_statuses()


def _restore_calibration_flow_ids() -> None:
    """旧开发版仅保存差额。实盘当日已有流水须能还原原系统余额，历史日仍按整日处理。"""
    connection = op.get_bind()
    records = connection.execute(sa.text("""
        SELECT r.id, r.pool_id, r.reconciled_on, r.created_at, r.system_balance,
               COALESCE((SELECT sum(p.difference) FROM reconciliations p
                         WHERE p.pool_id = r.pool_id AND p.adjust_balance AND p.status = 'RESOLVED'
                           AND p.reconciled_on < r.reconciled_on), 0) AS prior_adjustment
        FROM reconciliations r
        WHERE r.adjust_balance AND r.status = 'RESOLVED' AND r.calibration_flow_ids IS NULL
          AND r.reconciled_on = r.created_at::date
    """)).all()
    if not records:
        return

    # 仅旧开发库需要复原，后续重放不触碰已确认的快照（包括空数组）。
    connection.execute(sa.text("LOCK TABLE cashflow IN SHARE MODE"))
    signed = sa.case((Cashflow.direction == "IN", Cashflow.amount), else_=-Cashflow.amount)
    for record in records:
        cutoff = record.created_at
        ids, net, tied = connection.execute(sa.select(
            sa.func.array_agg(Cashflow.id).filter(Cashflow.occurred_on == record.reconciled_on),
            sa.func.coalesce(sa.func.sum(signed), 0),
            sa.func.bool_or((Cashflow.created_at == cutoff) | (Cashflow.deleted_at == cutoff)),
        ).where(
            Cashflow.pool_id == record.pool_id, Cashflow.occurred_on <= record.reconciled_on,
            Cashflow.created_at <= cutoff, sa.or_(Cashflow.deleted_at.is_(None), Cashflow.deleted_at >= cutoff),
            business_cashflow_filter(),
        )).one()
        if tied or net + record.prior_adjustment != record.system_balance:
            raise RuntimeError(
                f"旧版 0017 校准记录 {record.id} 存在同秒流水或原系统余额不符，"
                "请核对当日已纳入的流水 ID 后再升级"
            )
        connection.execute(sa.text("""
            UPDATE reconciliations SET calibration_flow_ids = CAST(:ids AS INTEGER[])
            WHERE id = :id AND calibration_flow_ids IS NULL
        """), {"ids": sorted(ids or []), "id": record.id})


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
