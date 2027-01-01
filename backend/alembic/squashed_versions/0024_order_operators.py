"""以入库操作人统一订单归属，保留已登记人员和其他扩展字段。"""
import json
from pathlib import Path
from runpy import run_path

from alembic import op
from sqlalchemy import inspect, text

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None

# 仅退役明确登记的系统配置，完整原始行由发布前备份保留。
RETIRED_FIELDS = {
    'DG': ('dg_customer_nickname',),
    'FUNDCANCEL': ('reason',),
    'FUNDLOCK': ('note', 'period'),
    'FUNDREJECT': ('reason',),
    'HS': ('intermediary_fee', 'payment_note'),
    'INSTDELIVER': ('delivery_mode',),
    'INSTRESALE': ('note', 'occurred_on', 'resale_order_id'),
    'INVDELETE': ('reason',),
    'INVREBATE': ('rate',),
    'ORDDELETE': ('reason',),
    'ORDERLINK': ('note', 'related_order_id', 'relation_type', 'split_amount', 'split_ratio'),
    'REBATE': ('base_amount', 'collected_on', 'rate', 'rebate_type', 'source_order_id'),
    'REFUND': ('refund_responsibility',),
    'SALEDG': ('customer_source_other', 'intermediary_fee', 'intermediary_pool_id'),
    'SALEREC': ('amount2', 'customer_source_other', 'intermediary_fee', 'intermediary_pool_id', 'pool_id2'),
    'SALETH': ('amount2', 'customer_source_other', 'intermediary_fee', 'intermediary_pool_id', 'pool_id2'),
    'STUDIOREJ': ('reason',),
    'STUDIOREV': ('reason', 'reversed_on'),
    'SYSGAME': ('sort_order',),
    'SYSORDER': ('sort_order',),
    'SYSPOOL': ('pool_type',),
    'TH': ('intermediary_fee', 'payment_note', 'supplier_source_other', 'th_receive_amount'),
}
RELEASE_BUILTIN_FORM_FIELD_REMOVALS = tuple(
    (scope, key) for scope, keys in RETIRED_FIELDS.items() for key in keys
)
RELEASE_BUILTIN_FORM_FIELD_RENAMES = (("INVREBATE", "base_amount", "amount"),)


def _drop_retired_schema() -> None:
    bind = op.get_bind()
    schema = inspect(bind)
    for table in ("pending_installment_payments", "pending_installment_cancellations", "payroll_adjustments"):
        if not schema.has_table(table):
            continue
        op.execute(f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE")
        if bind.scalar(text(f"SELECT EXISTS (SELECT FROM {table})")):
            raise RuntimeError(f"{table} 存在历史记录，请核对并归档后再迁移")
        op.drop_table(table)
    for table, column in (
        ("attachments", "attachment_no"),
        ("pools", "pool_type"),
        ("customers", "merged_reason"),
    ):
        if column not in {c["name"] for c in schema.get_columns(table)}:
            continue
        op.execute(f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE")
        condition = f"{column} IS NOT NULL"
        if column == "pool_type":
            condition += " AND pool_type <> 'OTHER'"
        if bind.scalar(text(f"SELECT EXISTS (SELECT FROM {table} WHERE {condition})")):
            raise RuntimeError(f"{table}.{column} 存在历史数据，请核对并归档后再迁移")
        op.drop_column(table, column)



# 固定升级时的字典值，不随以后业务配置变化。
_RETIRED = {
    "ALLOCATION_TYPE": ["BUY", "SELL", "OPERATION", "COMPANY"],
    "DELIVERY_MODE": ['PLATFORM_OPERATOR', 'CUSTOMER_SELF'],
    "INSTALLMENT_CONTRACT_TYPE": ['STOCK_SALE', 'PICKUP_SALE', 'CONSIGNMENT_SALE'],
    "PROFIT_ROLE": ['OWNER', 'BUYER', 'SALES', 'SERVICE'],
    "REPORT_NAME": ['inventory-health', 'monthly-pnl', 'commission', 'daily-funds', 'business-pnl', 'finance-dimensions', 'order-profit'],
    "ROUTE_PORTION": ['PRINCIPAL', 'PROFIT', 'GROSS'],

    "COMMISSION_MODE": ['DEDUCT_FROM_SETTLEMENT', 'SEPARATE_PAYMENT'],
    "COMMISSION_PAYER": ['BUYER', 'CONSIGNOR', 'PLATFORM'],
    "FUND_FLOW_STATUS": ['PENDING', 'APPROVED', 'REJECTED'],
    "QUALITY_STATUS": ['OPEN', 'IN_PROGRESS', 'CLOSED'],
    "CAPITAL_TYPE": ['STOCK', 'ZERO'],
    "CASHFLOW_NATURE": ['EXTERNAL_IN', 'BUSINESS_IN', 'BUSINESS_OUT', 'INTERNAL'],
    "FUND_FLOW_FUND_NATURE": ['BUSINESS', 'EXTERNAL', 'INTERNAL'],
    "IMPORT_BATCH_STATUS": ['DRAFT', 'MAPPED', 'COMMITTED', 'REJECTED', 'ROLLED_BACK', 'CORRECTED'],
    "IMPORT_ROW_STATUS": ['PENDING', 'MAPPED', 'UNMAPPED', 'IMPORTED', 'SKIPPED', 'ROLLED_BACK'],
    "IMPORT_SOURCE_KIND": ['STANDARD_ORDER', 'STANDARD_ACCOUNT', 'STANDARD_CASHFLOW', 'STANDARD_INSTALLMENT', 'STANDARD_LEAD'],
    "ORDER_LINK_STATUS": ['LINKED', 'UNLINKED', 'ORPHAN', 'UNLINKED_TRANSFER'],
    "ORDER_RELATION_TYPE": ['SOURCE', 'FOLLOW_UP'],
    "POLICY_SCOPE_TYPE": ['GLOBAL', 'ORDER_TYPE', 'USER', 'POOL'],
    "POLICY_STATUS": ['DRAFT', 'ACTIVE', 'EXPIRED', 'SUPERSEDED'],
    "POLICY_TYPE": ['REBATE', 'COMMISSION', 'INSTALLMENT', 'WRITE_DOWN', 'REFUND', 'DG_MIXED'],
    "POOL_OWNERSHIP": ['OWNED', 'CUSTODY', 'THIRD_PART'],
    "POOL_TYPE": ['INVEST', 'PROFIT', 'OTHER'],
    "ROUTE_FUND_NATURE": ['BUSINESS', 'EXTERNAL', 'INTERNAL'],
    "VALUE_ADDED_SERVICE": ['STOCK_SALE'],
}
_ATTRIBUTES = [
    {'value': 'SELF_DIRECT_COST', 'label': '回收成本'},
    {'value': 'SELF_REVENUE', 'label': '回收收入'},
    {'value': 'TH_DIRECT_COST', 'label': '提号成本'},
    {'value': 'TH_REVENUE', 'label': '提号收入'},
    {'value': 'DG_REVENUE', 'label': '代挂收入'},
    {'value': 'REBATE_INCOME', 'label': '返点收入'},
    {'value': 'OTHER_INCOME', 'label': '其他收入'},
    {'value': 'OTHER_EXPENSE', 'label': '其他支出'},
    {'value': 'OPERATING_EXPENSE', 'label': '工作室运营支出'},
    {'value': 'DEPOSIT', 'label': '押金/保证金'},
    {'value': 'INTERNAL_TRANSFER', 'label': '内部调拨'},
    {'value': 'REVERSAL', 'label': '冲销'},
    {'value': 'REFUND', 'label': '退款'},
]


def _retire_form_fields() -> None:
    # 保留订单快照及同名自定义字段，按表单限定内置键。
    op.get_bind().execute(text("""
        DELETE FROM order_form_fields
        WHERE NOT is_custom AND order_type_code=:scope AND field_key=:key
    """), [{"scope": scope, "key": key} for scope, key in RELEASE_BUILTIN_FORM_FIELD_REMOVALS])
    # 换绑上传和文字说明分开，保留管理员更改过的校验和文案。
    op.execute("""UPDATE order_form_fields SET label='换绑说明', required=false
        WHERE order_type_code='INSTDELIVER' AND field_key='note' AND NOT is_custom
        AND label='换绑凭证' AND field_type='TEXT' AND required AND updated_by='system'
        AND (required_when IS NULL OR required_when::text='null')""")
    op.execute("""UPDATE order_form_fields SET required_when=NULL
        WHERE NOT is_custom AND order_type_code IN ('HS','TH')
        AND field_key IN ('intermediary_platform','intermediary_type')
        AND required_when->>'field'='intermediary_fee'""")
    op.execute("""UPDATE order_form_fields SET field_key='amount'
        WHERE NOT is_custom AND order_type_code='INVREBATE' AND field_key='base_amount'""")
    op.execute("""UPDATE order_form_fields
        SET required_when=jsonb_set(required_when::jsonb,'{field}','"amount"')::json
        WHERE order_type_code='INVREBATE' AND required_when->>'field'='base_amount'""")


_OLD_ACTIONS = (
    "IMPORT_CORRECTION", "ROUTE_UPDATE",
    "CONTACT_READ", "IMPORT_COMMIT", "IMPORT_LAND",
    "IMPORT_MAP", "IMPORT_MARK_UNLINKED", "IMPORT_REJECT",
    "IMPORT_ROLLBACK", "IMPORT_SKIP", "ORDER_LINK_CREATE",
    "ORDER_LINK_DELETE", "QUALITY_ISSUE_CLOSE", "QUALITY_ISSUE_CREATE",
    "QUALITY_ISSUE_UPDATE", "WECHAT_BIND", "WECHAT_UNBIND",
)
_OLD_SEQUENCES = ("ATTACHMENT", "IMPORT", "INSTALLMENT", "QUALITY_ISSUE")


def release_option_snapshot(rows):
    expected = {}
    for code, row in rows.items():
        options = row[5]
        if code in _RETIRED:
            if any(item.get("value") not in _RETIRED[code] for item in options or []):
                raise ValueError("退役字典仍有自定义选项")
            continue
        if code in ("SEQUENCE_KEY", "AUDIT_ACTION"):
            removed = _OLD_SEQUENCES if code == "SEQUENCE_KEY" else _OLD_ACTIONS
            kept = [entry for entry in options or [] if entry.get("value") not in removed]
            if len(kept) != len(options or []):
                row = [*row[:5], kept, row[6]]
        elif code == "FUND_FLOW_ACCOUNTING_ATTRIBUTE":
            row = [*row[:4], False, _ATTRIBUTES, row[6]]
        expected[code] = row
    return expected


def _retire_catalog_entries() -> None:
    bind = op.get_bind()
    for code, removed in (("SEQUENCE_KEY", _OLD_SEQUENCES), ("AUDIT_ACTION", _OLD_ACTIONS)):
        rows = bind.execute(text("SELECT id, options FROM option_sets WHERE code=:code"), {"code": code})
        for row_id, options in rows:
            kept = [entry for entry in options or [] if entry.get("value") not in removed]
            if len(kept) != len(options or []):
                bind.execute(text("UPDATE option_sets SET options=CAST(:items AS json) WHERE id=:id"),
                             {"items": json.dumps(kept), "id": row_id})
    for key in _OLD_SEQUENCES:
        bind.execute(text("DELETE FROM document_sequences WHERE sequence_key=:key"),
                     {"key": key})


def _remove_selected_audits() -> None:
    # 只匹配已核对的三批记录。其他库中同编号、同动作的记录不可按类别批量删除。
    op.execute("""
        DELETE FROM audit_logs
        WHERE (action='ROUTE_UPDATE' AND entity_type='OrderTypePool'
               AND occurred_at=TIMESTAMP '2026-11-14 15:11:35' AND id BETWEEN 8 AND 13)
           OR (action='IMPORT_CORRECTION' AND (
               (occurred_at=TIMESTAMP '2026-12-05 20:32:56.409875' AND (
                   (entity_type='cashflow' AND id IN (3420,3421,3422,3423,3426,3427,3428))
                   OR (entity_type='order_event' AND id=3424)
                   OR (entity_type='rebate' AND id=3425)))
               OR (occurred_at=TIMESTAMP '2026-12-05 20:43:37.898374' AND (
                   (entity_type='cashflow' AND id IN (3432,3433))
                   OR (entity_type='deposit' AND id=3434)))))
    """)


def _retire_dictionaries(codes) -> None:
    bind = op.get_bind()
    for code in codes:
        values = _RETIRED[code]
        rows = bind.execute(text("SELECT options FROM option_sets WHERE code=:code"), {"code": code})
        for (options,) in rows:
            if any(item.get("value") not in values for item in options or []):
                raise RuntimeError(f"{code} 存在自定义选项，请核对并归档后再迁移")
        bind.execute(text("DELETE FROM option_sets WHERE code=:code"), {"code": code})


def _retire_options() -> None:
    bind = op.get_bind()
    op.execute("LOCK TABLE option_sets, order_form_fields, document_sequences IN SHARE ROW EXCLUSIVE MODE")
    _retire_dictionaries(_RETIRED)
    _retire_catalog_entries()
    _retire_form_fields()
    op.execute("""DELETE FROM document_sequences WHERE sequence_key IN
        ('OPTION_a899fef6218cb3cee987b391ea5a78cd','OPTION_554a68b5ad55c3bf8d07a7b7375008c0')""")
    bind.execute(text("""UPDATE option_sets SET options=CAST(:items AS json), editable=false
                         WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"""), {"items": json.dumps(_ATTRIBUTES)})


def _derive_stock_fields() -> None:
    bind = op.get_bind()
    columns = {c["name"] for c in inspect(bind).get_columns("stocks")}
    retired = {"inventory_status", "inventory_type", "business_mode", "value_added_service"}
    if not columns.intersection(retired):
        return
    if not retired.issubset(columns):
        raise RuntimeError("库存旧字段不完整，请先核对库结构")
    op.execute("LOCK TABLE orders, stocks IN ACCESS EXCLUSIVE MODE")
    if bind.scalar(text("""
        SELECT EXISTS (
            SELECT FROM stocks s LEFT JOIN orders o ON o.account_id=s.id
            LEFT JOIN (VALUES ('HS','SELF','RECOVERY'), ('TH','DISTRIBUTION','PICKUP'),
                              ('DG','DISTRIBUTION','CONSIGNMENT')) AS c(code,mode,kind) ON c.code=o.order_type
            WHERE s.value_added_service IS NOT NULL
               OR s.inventory_status IS DISTINCT FROM CASE WHEN s.status='WAITING' THEN 'IN_STOCK' ELSE 'OUT_OF_STOCK' END
               OR (o.id IS NOT NULL AND (c.code IS NULL OR s.team_id IS DISTINCT FROM o.team_id
                   OR (s.business_mode IS NOT NULL AND s.business_mode <> c.mode)
                   OR (s.inventory_type IS NOT NULL AND s.inventory_type <> c.kind)))
               OR (o.id IS NULL AND (s.inventory_type IS NOT NULL OR s.business_mode IS NOT NULL))
        )
    """)):
        raise RuntimeError("库存分类、状态、增值服务或未绑单资料需核对，已中止迁移")
    if "pending_order_type" not in columns:
        op.execute("ALTER TABLE stocks ADD COLUMN pending_order_type varchar(16)")
        op.create_check_constraint("pending_order_type_valid", "stocks", "pending_order_type IN ('HS','TH','DG')")
    op.execute("""ALTER TABLE stocks DROP COLUMN inventory_type, DROP COLUMN business_mode,
                  DROP COLUMN inventory_status, DROP COLUMN value_added_service""")


def _repair_weibo_keys() -> None:
    """早期 0020 已盖版本但未换键。只补团队键，不重做团队历史归属。"""
    bind = op.get_bind()
    revision = run_path(str(Path(__file__).with_name("0020_weibo_and_team_profiles.py")))
    keys = revision["_WEIBO_KEYS"]
    op.execute("LOCK TABLE " + ", ".join(table for table, _, _ in keys) + " IN ACCESS EXCLUSIVE MODE")
    revision["_scoped_weibo_keys"](bind)
    schema = inspect(bind)
    for table, _, columns in keys:
        if (schema.get_pk_constraint(table)["constrained_columns"] != ["row_id"]
                or not any(c["name"] == "row_id" and c.get("identity") for c in schema.get_columns(table))):
            raise RuntimeError(f"{table} 微博主键异常")
        if not any(u["column_names"] == columns and u.get("dialect_options", {}).get("postgresql_nulls_not_distinct")
                   for u in schema.get_unique_constraints(table)):
            raise RuntimeError(f"{table} 缺少工作室唯一约束")
    links = {(tuple(fk["constrained_columns"]), tuple(fk["referred_columns"]))
             for fk in schema.get_foreign_keys("weibo_product_reads")
             if fk["referred_table"] == "weibo_products" and fk["options"].get("ondelete") == "CASCADE"}
    if not {(("product_id",), ("row_id",)), (("team_id", "goods"), ("team_id", "goods"))} <= links:
        raise RuntimeError("微博已读记录商品外键异常")
    if bind.scalar(text("""SELECT EXISTS (
        SELECT 1 FROM weibo_product_reads r LEFT JOIN weibo_products p ON p.row_id = r.product_id
        WHERE p.row_id IS NULL OR p.goods IS DISTINCT FROM r.goods
           OR p.team_id IS DISTINCT FROM r.team_id
    )""")):
        raise RuntimeError("微博已读记录与商品或工作室不匹配")


def _drop_duplicate_indexes() -> None:
    """仅移除经验证可由有效唯一索引覆盖的普通索引，遇到结构漂移即停止。"""
    bind = op.get_bind()
    for table, redundant, keep, keys, unique_keys in (
        ("weibo_settings", "ix_weibo_settings_team_id", "uq_weibo_settings_team_user", "team_id", "team_id, user_id"),
        ("weibo_state_revisions", "ix_weibo_state_revisions_team_id", "uq_weibo_revisions_team_user",
         "team_id", "team_id, user_id"),
        ("orders", "ix_orders_account_id", "uq_orders_account_id", "account_id", "account_id"),
        ("balance_snapshots", "ix_balance_snapshots_pool_date", "uq_balance_snapshots_scope",
         "pool_id, snapshot_on", "pool_id, snapshot_on"),
        ("wechat_batch_analysis_items", "ix_wechat_batch_analysis_items_batch_id",
         "uq_wechat_batch_conversation", "batch_id", "batch_id, conversation_id"),
        ("wechat_conversation_customers", "ix_wechat_conversation_customers_conversation_id",
         "uq_wechat_conversation_customer", "conversation_id", "conversation_id, customer_id"),
    ):
        op.execute(f"LOCK TABLE {table} IN SHARE UPDATE EXCLUSIVE MODE")
        indexes = dict(bind.execute(text("""
            SELECT i.relname, pg_get_indexdef(i.oid)
            FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
            WHERE x.indrelid = to_regclass(:table) AND x.indisvalid AND x.indisready
              AND (i.relname = :keep OR (NOT x.indisclustered AND NOT x.indisreplident))
        """), {"table": table, "keep": keep}).all())
        schema = bind.scalar(text("SELECT current_schema()"))
        suffix = f"ON {schema}.{table} USING btree"
        nulls = " NULLS NOT DISTINCT" if table in ("weibo_settings", "weibo_state_revisions") else ""
        if indexes.get(keep) != f"CREATE UNIQUE INDEX {keep} {suffix} ({unique_keys}){nulls}":
            raise RuntimeError(f"{keep} 唯一索引缺失或定义异常")
        if bind.scalar(text("SELECT to_regclass(:name)"), {"name": redundant}) is None:
            continue
        if indexes.get(redundant) != f"CREATE INDEX {redundant} {suffix} ({keys})":
            raise RuntimeError(f"{redundant} 索引定义异常")
        op.drop_index(redundant, table_name=table)


def upgrade() -> None:
    _repair_weibo_keys()
    _drop_duplicate_indexes()
    _derive_stock_fields()
    _retire_options()
    _remove_selected_audits()
    _drop_retired_schema()
    if "owner_id" in {c["name"] for c in inspect(op.get_bind()).get_columns("orders")}:
        op.execute("LOCK TABLE orders IN ACCESS EXCLUSIVE MODE")
        op.execute("""
            UPDATE orders SET form_extra = COALESCE(NULLIF(form_extra, 'null'::jsonb), '{}'::jsonb)
                || jsonb_build_object('business_responsible_ids', jsonb_build_array(owner_id))
            WHERE owner_id IS NOT NULL AND (form_extra->'business_responsible_ids' IS NULL
                OR form_extra->'business_responsible_ids' IN ('null'::jsonb, '[]'::jsonb))
        """)
        op.execute("""
            DO $$ BEGIN
                IF EXISTS (SELECT FROM orders WHERE
                    jsonb_typeof(form_extra->'business_responsible_ids') IS DISTINCT FROM 'array'
                    OR form_extra->'business_responsible_ids' = '[]'::jsonb) THEN
                    RAISE EXCEPTION '存在无法确定入库操作人的订单，请核对后再迁移';
                END IF;
            END $$
        """)
        op.drop_column("orders", "owner_id")
    op.execute("CREATE INDEX IF NOT EXISTS ix_orders_form_extra_gin ON orders USING gin (form_extra jsonb_path_ops)")
    op.execute("""
        UPDATE order_form_fields SET required=true, is_active=true, required_when=NULL
        WHERE order_type_code IN ('HS','TH','DG') AND field_key='business_responsible_ids'
    """)
    op.execute("""
        UPDATE order_form_fields SET override_allowed=false
        WHERE order_type_code='ALLOCATION' AND field_key='business_responsible_ids'
    """)


def downgrade() -> None:
    raise RuntimeError("恢复订单归属及已清理表和字段须还原迁移前备份")
