"""将业务字典旧键迁移为稳定标识，保留用户配置。"""
from alembic import op
import sqlalchemy as sa
import json

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

LEGACY_KEYS = {
    'text_99hoa_0': 'intro',
    'text_binv9a_0': 'business_mode.self',
    'text_tnytfl_0': 'business_mode.distribution',
    'text_3s6ut5_0': 'business_type.recovery',
    'text_1p158n8_0': 'business_type.pickup',
    'text_l05qdw_0': 'business_type.consignment',
    'text_aa5e9x_0': 'product.description',
    'text_tuwsjn_0': 'product.type',
    'text_9s3bkt_0': 'service.installment',
    'text_y2ol8o_0': 'action.intro',
    'text_4tawmr_0': 'account_flow.inbound',
    'text_1irp4ub_0': 'account_flow.purchase_delivery',
    'text_11tgx1k_0': 'account_flow.list',
    'text_19oxbha_0': 'account_flow.unlist_platform',
    'text_1mr0o83_0': 'account_flow.unlist_system',
    'text_1thbe0j_0': 'account_flow.description',
    'text_gmoiiq_0': 'account_flow.images',
    'text_1q9yac8_0': 'account_flow.outbound',
    'text_cpq62d_0': 'account_flow.sale_delivery',
    'text_1kon4pa_0': 'cashflow.income',
    'text_euia96_0': 'cashflow.expense',
    'text_d7ua8y_0': 'cashflow.transfer',
    'text_vwo0d7_0': 'cashflow.deposit',
    'text_1vk3t32_0': 'accounting.posting',
    'text_1i8hekp_0': 'accounting.installment_settlement',
    'text_tg93fh_0': 'accounting.reconciliation',
    'text_1vng8qk_0': 'accounting.reversal',
    'text_1yyighy_0': 'status.intro',
    'text_15wamd7_0': 'order_status.active',
    'text_1dsrn1x_0': 'order_status.installment',
    'text_dhxc67_0': 'order_status.completed',
    'text_1fqe159_0': 'order_status.cancelled',
    'text_c9p5fr_0': 'account_status.stock',
    'text_zg8aay_0': 'account_status.sold',
    'text_1efu65a_0': 'account_status.cancelled',
    'text_x2sggq_0': 'installment_status.pending',
    'text_1ryn2cf_0': 'installment_status.active',
    'text_icd19l_0': 'installment_status.overdue',
    'text_1khyon0_0': 'installment_status.settled',
    'text_1h66xz8_0': 'installment_status.delivered',
    'text_14pc7ej_0': 'installment_status.defaulted',
    'text_144qjx7_0': 'installment_status.closed',
    'text_8f3m3q_0': 'installment_status.cancelled',
    'text_pagq52_0': 'stock_status.inbound',
    'text_927per_0': 'stock_status.in_stock',
    'text_1vy9vnx_0': 'stock_status.outbound',
    'text_k472me_0': 'rebate.buy',
    'text_g7dcio_0': 'rebate.sell',
    'text_efxy3x_0': 'allocation.applicable',
    'text_1a4rw6q_0': 'allocation.rule1',
    'text_bq5666_0': 'allocation.rule2',
    'text_5hjh8g_0': 'cancel.principle',
    'text_3chw14_0': 'cancel.unsold_purchase',
    'text_oos7z3_0': 'cancel.unsold_consignment',
    'text_1bqcczk_0': 'cancel.sold',
    'text_1a972gj_0': 'cancel.partial',
    'text_1jg2548_0': 'inventory.first',
    'text_q2pfbo_0': 'inventory.unsold_duplicate',
    'text_mt46bz_0': 'inventory.returned',
    'text_5ffhio_0': 'inventory.cancelled',
}


def upgrade() -> None:
    connection = op.get_bind()
    row = connection.execute(sa.text("SELECT options FROM option_sets WHERE code = 'BUSINESS_DICTIONARY_TEXT' FOR UPDATE")).first()
    if row is None or row.options is None:
        return
    options = row.options
    if not isinstance(options, list) or any(not isinstance(item, dict) or not isinstance(item.get("value"), str) for item in options):
        raise ValueError("业务字典配置格式异常，请先核查后再迁移")
    keys = {item["value"] for item in options}
    migrated = []
    # 原读取逻辑对重复键采用最后一项，倒序处理以保持原显示结果。
    for item in reversed(options):
        old = item["value"]
        new = LEGACY_KEYS.get(old)
        if new is None:
            migrated.append(item)
        elif new not in keys:
            migrated.append({**item, "value": new})
            keys.add(new)
    connection.execute(sa.text("UPDATE option_sets SET options = CAST(:options AS json) WHERE code = 'BUSINESS_DICTIONARY_TEXT'"), {"options": json.dumps(list(reversed(migrated)), ensure_ascii=False)})


def downgrade() -> None:
    raise RuntimeError("业务字典键迁移不能自动降级；回退需恢复迁移前备份")
