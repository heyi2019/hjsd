"""检查现行售出表单字段，缺失时保留原配置并停止升级。"""
from alembic import op
import sqlalchemy as sa

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

_COMMON_FIELDS = frozenset({
    "amount", "bound_phone", "bound_phone_owner", "cashflow_note", "compensation_type",
    "customer_contact_name", "customer_nickname", "customer_phone", "customer_qq",
    "customer_source", "customer_source_other", "customer_wechat", "delivery_responsible_ids",
    "intermediary_fee", "intermediary_platform", "intermediary_platform_other",
    "intermediary_pool_id", "intermediary_type", "note", "pool_id",
})
_INSTALLMENT_FIELDS = frozenset({
    "amount2", "down_payment", "payment_method", "per_period", "per_period_service_fee",
    "periods", "pool_id2", "service_fee",
})
REQUIRED_FIELDS = {
    "SALEREC": _COMMON_FIELDS | _INSTALLMENT_FIELDS,
    "SALETH": _COMMON_FIELDS | _INSTALLMENT_FIELDS,
    "SALEDG": _COMMON_FIELDS | {"sale_amount"},
}


def upgrade() -> None:
    rows = op.get_bind().execute(sa.text(
        "SELECT order_type_code, field_key FROM order_form_fields "
        "WHERE order_type_code IN ('SALEREC', 'SALETH', 'SALEDG')"
    ))
    existing = {(scope, key) for scope, key in rows}
    missing = sorted(f"{scope}.{key}" for scope, keys in REQUIRED_FIELDS.items()
                     for key in keys if (scope, key) not in existing)
    if missing:
        raise RuntimeError("售出表单缺少内置字段，请核查已有配置后再升级：" + "、".join(missing))


def downgrade() -> None:
    raise RuntimeError("售出表单字段检查迁移不能自动降级；回退需恢复迁移前备份")
