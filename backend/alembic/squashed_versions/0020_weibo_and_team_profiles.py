"""团队资料、功能授权、业务归属和工作台微博铺货状态、命令：队列、商品档案、采集、配图、设置及乐观锁版本。

基线 0001 已随 ORM 用 create_all 建立这些表；本迁移只服务于已有库的增量升级。
"""
from alembic import op
from sqlalchemy import inspect

from app.domain.weibo import (
    WeiboCommand, WeiboAsset, WeiboCapture, WeiboJob, WeiboProductArchive,
    WeiboSetting, WeiboStateRevision,
)

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


# 冻结本期业务表清单。只建归属字段，历史归队须在指定库单独审核执行。
_OWNER_TABLES = (
    "audit_logs", "idempotency_records",
    "artwork_assets", "artwork_calls", "artwork_configs", "artwork_devices",
    "artwork_jobs", "artwork_skin_values", "attachments", "balance_snapshots",
    "business_operation_operators", "calibration_corrections", "cashflow", "counterparties",
    "customer_leads", "customers", "deposits", "document_sequences",
    "game_catalog_entries", "game_type_options", "installment_dispositions", "installment_schedules",
    "installments", "list_column_configs", "list_custom_columns", "list_view_preferences",
    "notifications", "option_sets", "order_counterparty_roles", "order_customer_roles",
    "order_events", "order_form_fields", "order_form_section_labels", "order_profit_allocations",
    "order_type_defs", "orders", "payroll_adjustments", "payroll_items",
    "payroll_order_locks", "payroll_payments", "payroll_period_policies", "payroll_projects",
    "payroll_settings", "payroll_statements", "pending_installment_cancellations", "pending_installment_payments",
    "pools", "profit_allocation_rules", "rebate_records", "reconciliations",
    "stocks", "wechat_ai_usage", "wechat_analyses", "wechat_batch_analyses",
    "wechat_batch_analysis_items", "wechat_conversation_customers", "wechat_conversations", "wechat_followups",
    "wechat_images", "wechat_messages", "wechat_sync_task_items", "wechat_sync_tasks",
    "wechat_voices", "weibo_assets", "weibo_captures", "weibo_commands",
    "weibo_jobs", "weibo_product_archives", "weibo_product_reads", "weibo_products",
    "weibo_settings", "weibo_state_revisions",
)


_TEAM_KEYS = (
    ("counterparties", "uq_counterparties_no", "counterparty_no"),
    ("customers", "uq_customers_no", "customer_no"),
    ("document_sequences", "uq_document_sequences_key", "sequence_key"),
    ("game_type_options", "uq_game_type_options_name", "name"),
    ("idempotency_records", "uq_idempotency_records_user_id_scope_key", "user_id, scope, key"),
    ("list_column_configs", "uq_list_column_configs_scope_column", "scope, column_key"),
    ("list_custom_columns", "uq_list_custom_columns_scope_column", "scope, column_key"),
    ("notifications", "uq_notifications_notification_no", "notification_no"),
    ("option_sets", "uq_option_sets_code", "code"),
    ("order_form_fields", "uq_order_form_fields_code_key", "order_type_code, field_key"),
    ("order_form_section_labels", "uq_order_form_section_labels_code_key", "order_type_code, section_key"),
    ("order_type_defs", "uq_order_type_defs_code", "code"),
    ("order_type_defs", "uq_order_type_defs_sequence_prefix", "sequence_prefix"),
    ("payroll_period_policies", "uq_payroll_period_effective", "effective_from"),
    ("payroll_statements", "uq_payroll_month_user", "month, user_id"),
    ("pools", "uq_pools_code", "code"),
    ("stocks", "uq_accounts_stock_no", "stock_no"),
    ("wechat_conversations", "uq_wechat_conversation_source", "owner_id, account, source_id"),
    ("wechat_sync_tasks", "uq_wechat_sync_task_request", "owner_id, request_key"),
    ("orders", "uq_orders_no", "order_no"),
    ("cashflow", "uq_cashflow_no", "flow_no"),
    ("customer_leads", "uq_customer_leads_no", "lead_no"),
    ("installments", "uq_installments_no", "inst_no"),
    ("order_events", "uq_order_events_no", "event_no"),
    ("rebate_records", "uq_rebate_records_no", "rebate_no"),
)


def _scoped_keys(bind) -> None:
    schema = inspect(bind)
    for table, name, fields in _TEAM_KEYS:
        expected = fields.split(", ")
        existing = schema.get_unique_constraints(table)
        if any(c["column_names"] == ["team_id", *expected] for c in existing):
            continue
        previous = next((c for c in existing if c["column_names"] == expected), None)
        if previous:
            op.drop_constraint(previous["name"], table, type_="unique")
        # 库存可有多条未分配编号的记录。其他键在初始化阶段也需防止空团队重复。
        op.create_unique_constraint(name, table, ["team_id", *expected],
                                    postgresql_nulls_not_distinct=name != "uq_accounts_stock_no")
    defaults = next((i for i in schema.get_indexes("pools") if i["name"] == "uq_pools_single_default"), None)
    if defaults and "team_id" not in defaults["column_names"]:
        op.drop_index("uq_pools_single_default", table_name="pools")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_pools_single_default ON pools "
               "(team_id, is_default) NULLS NOT DISTINCT WHERE is_default IS TRUE")


def upgrade() -> None:
    bind = op.get_bind()
    for model in (WeiboJob, WeiboProductArchive, WeiboCapture, WeiboAsset, WeiboSetting, WeiboStateRevision, WeiboCommand):
        model.__table__.create(bind, checkfirst=True)

    op.execute("""
        ALTER TABLE teams
        ADD COLUMN IF NOT EXISTS team_type VARCHAR(16) NOT NULL DEFAULT 'SELF',
        ADD COLUMN IF NOT EXISTS contact_name VARCHAR(64),
        ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(32),
        ADD COLUMN IF NOT EXISTS member_limit INTEGER,
        ADD COLUMN IF NOT EXISTS expires_on DATE,
        ADD COLUMN IF NOT EXISTS enabled_modules JSON
    """)
    for table in _OWNER_TABLES:
        op.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS team_id INTEGER "
                   f"CONSTRAINT fk_{table}_team_id_teams REFERENCES teams(id) ON DELETE RESTRICT")
        op.execute(f"CREATE INDEX IF NOT EXISTS ix_{table}_team_id ON {table} (team_id)")

    _scoped_keys(bind)

def downgrade() -> None:
    raise RuntimeError("0020 不能自动降级，请恢复升级前备份，保留微博铺货工作台状态")
