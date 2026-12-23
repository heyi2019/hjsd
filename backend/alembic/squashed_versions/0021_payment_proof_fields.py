"""按团队预置资金明细支付凭证及订单业务凭证，保留已配置的必填和启停状态。"""
from alembic import op
from sqlalchemy import text

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None
RELEASE_FORM_FIELD_ADDITIONS = (
    *((scope, "proof_images") for scope in ("HS", "TH", "SALEREC", "SALETH", "SALEDG", "REFUND", "STUDIOEXP")),
    *((scope, "proof_images") for scope in ('INVREBATE', 'FUNDDEPOSIT', 'FUNDRELEASE', 'FUNDLOSS', 'FUNDTRANSFER', 'FUNDRECON', 'INSTPAY', 'INSTSETTLE', 'INSTCANCEL', 'INVCANCEL', 'ORDERCANC', 'INVREFUND', 'FUNDPAYROLL')),
    ("HS", "expense_proof_images"), ("TH", "expense_proof_images"),
    *((scope, "business_proof_images") for scope in ("HS", "TH", "DG", "SALEREC", "SALETH", "SALEDG")),
)


def upgrade() -> None:
    op.execute(text("""
        WITH payments(code, baseline) AS (VALUES
            ('HS',3050), ('TH',3060), ('SALEREC',2140), ('SALETH',2140),
            ('SALEDG',2140), ('REFUND',40), ('STUDIOEXP',60)
        ), scopes AS (
            SELECT code, baseline, 'proof_images' AS proof_key, '支付凭证' AS title, 'FINANCE' AS block FROM payments
            UNION ALL
            SELECT code, 0, 'business_proof_images', '业务凭证', 'EXTRA'
            FROM (VALUES ('HS'), ('TH'), ('DG'), ('SALEREC'), ('SALETH'), ('SALEDG')) AS orders(code)
            UNION ALL
            SELECT code, 0, 'proof_images', title, 'FINANCE'
            FROM (VALUES ('INVREBATE', '返点凭证'),
                         ('FUNDDEPOSIT', '押金凭证'),
                         ('FUNDRELEASE', '释放凭证'),
                         ('FUNDLOSS', '损失凭证'),
                         ('FUNDTRANSFER', '划转凭证'),
                         ('FUNDRECON', '对账凭证'),
                         ('INSTPAY', '支付凭证'),
                         ('INSTSETTLE', '支付凭证'),
                         ('INSTCANCEL', '支付凭证'),
                         ('INVCANCEL', '支付凭证'),
                         ('ORDERCANC', '退款凭证'),
                         ('INVREFUND', '退回凭证'),
                         ('FUNDPAYROLL', '发放凭证')) AS other(code, title)
            UNION ALL
            SELECT code, CASE WHEN code='HS' THEN 3050 ELSE 3060 END, 'expense_proof_images', '支出凭证', 'FINANCE'
            FROM (VALUES ('HS'), ('TH')) AS costs(code)
        ), owners AS (
            SELECT id AS team_id FROM teams UNION SELECT DISTINCT team_id FROM order_form_fields
        )
        INSERT INTO order_form_fields AS old
            (team_id, order_type_code, field_key, label, section, sort_order, locked,
             created_by, updated_by, created_at, updated_at)
        SELECT owners.team_id, code, proof_key, title, block,
               greatest(baseline, max(f.sort_order)) + CASE WHEN proof_key = 'expense_proof_images' THEN 20 ELSE 10 END, true, 'system', 'system', now(), now()
        FROM owners CROSS JOIN scopes
        LEFT JOIN order_form_fields f ON f.team_id IS NOT DISTINCT FROM owners.team_id
            AND f.order_type_code = code AND f.section = block AND f.field_key <> proof_key AND f.field_key NOT IN ('proof_images','expense_proof_images')
        GROUP BY owners.team_id, code, baseline, proof_key, title, block
        ON CONFLICT (team_id, order_type_code, field_key) DO UPDATE
        SET section = excluded.section, locked = true, updated_at = now(), updated_by = 'system',
            sort_order = CASE WHEN old.sort_order <= 0 OR old.section <> excluded.section
                              THEN excluded.sort_order ELSE old.sort_order END
        WHERE NOT old.is_custom AND (old.sort_order <= 0 OR old.section <> excluded.section OR NOT old.locked)
    """))


def downgrade() -> None:
    raise RuntimeError("0021 不能自动降级，凭证配置可能已被修改，请恢复升级前备份")
