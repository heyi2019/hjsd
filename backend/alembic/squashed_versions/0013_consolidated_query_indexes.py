"""库存台账查询优化 + 编号/中文标签模糊搜 GIN 索引 + 售出 note label 文案统一
（性能、数据修正、分润配置及待关联支持合并为单次迁移 0013）。

本轮性能优化原拆成 0013/0014/0015 三次迁移，售出客户备注文案修正原为 0014，
因都未上线，按「每次升级只 +1 个数据库迁移版本」纪律合并为单一 0013
（down_revision=0012，线上 0012 升级直接到 0013）。

- A（索引）：stocks.inventory_status / orders.status / stocks.inventory_entry_at 补 btree 索引，
  消除库存台账/工作台提醒/在途成本第一步的 Seq Scan。
- B（json→jsonb）：orders.account_snapshot / orders.form_extra 改 jsonb，消除逐行重解析、
  cast(json as jsonb) 隐式转换，且 jsonb 可建 GIN。
- C（模糊搜 GIN）：stocks.stock_no / orders.order_no 建 pg_trgm GIN；account_snapshot 的
  game_type_label / channel_region_label（中文标签）建表达式 pg_trgm GIN，中文关键词模糊搜命中索引。
- D（数据修正）：SALEREC/SALETH/SALEDG 的 note label「备注」→「客户备注」，与建单（HS）术语
  对齐；仅当 label 仍为旧文案「备注」时改写，管理员已自定义的名称不覆盖。

全新库由基线 0001 的 create_all 直接建出（扩展已在 create_all 前安装），本迁移对已有库幂等。
"""
import sqlalchemy as sa
from sqlalchemy import inspect
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # C：pg_trgm 扩展（trgm 索引依赖，幂等安装）
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")

    # B：json → jsonb（幂等：已是 jsonb 则跳过；兼容全新库 create_all 已建 jsonb）
    bind = op.get_bind()
    from app.domain.trade_models.installment import PendingInstallmentCancellation, PendingInstallmentPayment
    PendingInstallmentPayment.__table__.create(bind, checkfirst=True)
    PendingInstallmentCancellation.__table__.create(bind, checkfirst=True)
    pending_columns = {column["name"] for column in inspect(bind).get_columns("pending_installment_payments")}
    if "cancelled" not in pending_columns:
        op.add_column("pending_installment_payments", sa.Column("cancelled", sa.Boolean(), nullable=False, server_default=sa.false()))
    if "scope" not in pending_columns:
        op.add_column("pending_installment_payments", sa.Column("scope", sa.String(16), nullable=False, server_default="INSTPAY"))
    pending_columns_info = {column["name"]: column for column in inspect(bind).get_columns("pending_installment_payments")}
    if not pending_columns_info["schedule_id"]["nullable"]:
        op.alter_column("pending_installment_payments", "schedule_id", existing_type=sa.Integer(), nullable=True)
    lead_columns = {column["name"] for column in inspect(bind).get_columns("customer_leads")}
    if "pending_conversion" not in lead_columns:
        op.add_column("customer_leads", sa.Column("pending_conversion", sa.Boolean(), nullable=False, server_default=sa.false()))
    for column in inspect(bind).get_columns("customer_leads"):
        if column["name"] in {"customer_id", "request_type", "target"} and not column["nullable"]:
            op.alter_column("customer_leads", column["name"], existing_type=column["type"], nullable=True)
    field_columns = {column["name"] for column in inspect(bind).get_columns("order_form_fields")}
    if "override_allowed" not in field_columns:
        op.add_column("order_form_fields", sa.Column("override_allowed", sa.Boolean(), nullable=False, server_default=sa.true()))
    # 仅补缺失配置，不覆盖管理员已设置的字段或覆盖开关。
    op.execute("""
        INSERT INTO order_form_fields
            (order_type_code, field_key, label, field_type, options, flow_direction,
             required, required_when, is_active, sort_order, locked, is_custom,
             section, override_allowed, note, created_by, updated_by)
        VALUES
            ('ALLOCATION', 'business_responsible_ids', '入库操作人', 'MULTI_SELECT', NULL, NULL,
             false, NULL, true, 50, true, false, 'OPERATOR', true, '分润保存时是否回写覆盖该操作人', 'system', 'system'),
            ('ALLOCATION', 'sell_responsible_ids', '售出操作人', 'MULTI_SELECT', NULL, NULL,
             false, NULL, true, 60, true, false, 'OPERATOR', true, '分润保存时是否回写覆盖该操作人', 'system', 'system'),
            ('ALLOCATION', 'operation_responsible_ids', '运营操作人', 'MULTI_SELECT', NULL, NULL,
             false, NULL, true, 70, true, false, 'OPERATOR', false, '分润保存时是否回写覆盖该操作人', 'system', 'system')
        ON CONFLICT (order_type_code, field_key) DO NOTHING
    """)
    op.execute("""
        INSERT INTO order_form_fields (order_type_code, field_key, label, field_type, required, is_active,
            sort_order, locked, is_custom, section, created_by, updated_by)
        VALUES ('INSTPAY', 'pool_id', '本次收款账户', 'SELECT', true, true, 10, true, false, 'FINANCE', 'system', 'system'),
               ('INSTSETTLE', 'pool_id', '本次收款账户', 'SELECT', true, true, 10, true, false, 'FINANCE', 'system', 'system'),
               ('INSTDEFAULT', 'reason', '违约原因', 'TEXT', true, true, 10, true, false, 'OPERATION', 'system', 'system'),
               ('INSTWAIVE', 'reason', '减免原因', 'TEXT', true, true, 10, true, false, 'OPERATION', 'system', 'system'),
               ('INSTEXTEND', 'reason', '展期原因', 'TEXT', true, true, 10, true, false, 'OPERATION', 'system', 'system'),
               ('INSTCANCEL', 'reason', '取消原因', 'TEXT', true, true, 10, true, false, 'OPERATION', 'system', 'system'),
               ('INSTCANCEL', 'refund_amount', '实际退款金额', 'NUMBER', true, true, 20, true, false, 'FINANCE', 'system', 'system'),
               ('INVCANCEL', 'refund_amount', '实际退款金额', 'NUMBER', true, true, 20, true, false, 'FINANCE', 'system', 'system'),
               ('INSTCANCEL', 'refund_pool_id', '退款账户', 'SELECT', false, true, 30, true, false, 'FINANCE', 'system', 'system'),
               ('INVCANCEL', 'refund_pool_id', '退款账户', 'SELECT', false, true, 30, true, false, 'FINANCE', 'system', 'system')
        ON CONFLICT (order_type_code, field_key) DO NOTHING
    """)
    op.execute("""
        INSERT INTO order_form_fields (order_type_code, field_key, label, field_type, required, is_active,
            sort_order, locked, is_custom, section, created_by, updated_by)
        VALUES ('HS', 'customer_id', '客户', 'SELECT', true, true, 10, false, false, 'PARTICIPANT', 'system', 'system'),
               ('DG', 'customer_id', '客户', 'SELECT', true, true, 10, false, false, 'PARTICIPANT', 'system', 'system')
        ON CONFLICT (order_type_code, field_key) DO NOTHING
    """)
    order_columns = {column["name"]: column["type"] for column in inspect(bind).get_columns("orders")}
    for column_name in ("account_snapshot", "form_extra"):
        if not isinstance(order_columns[column_name], postgresql.JSONB):
            op.alter_column(
                "orders",
                column_name,
                existing_type=postgresql.JSON(),
                type_=postgresql.JSONB(),
                existing_nullable=True,
                postgresql_using=f"{column_name}::jsonb",
            )

    # A：btree 索引（幂等）
    op.create_index("ix_accounts_inventory_status", "stocks", ["inventory_status"], if_not_exists=True)
    op.create_index("ix_accounts_inventory_entry_at", "stocks", ["inventory_entry_at"], if_not_exists=True)
    op.create_index("ix_orders_status", "orders", ["status"], if_not_exists=True)

    # C：编号模糊搜 trgm GIN
    op.create_index(
        "ix_accounts_stock_no_trgm",
        "stocks",
        ["stock_no"],
        postgresql_using="gin",
        postgresql_ops={"stock_no": "gin_trgm_ops"},
        if_not_exists=True,
    )
    op.create_index(
        "ix_orders_order_no_trgm",
        "orders",
        ["order_no"],
        postgresql_using="gin",
        postgresql_ops={"order_no": "gin_trgm_ops"},
        if_not_exists=True,
    )

    # C：中文标签模糊搜表达式 GIN（JSONB 提取表达式）
    op.create_index(
        "ix_orders_snapshot_game_type_label_trgm",
        "orders",
        [sa.literal_column("(account_snapshot ->> 'game_type_label')").label("game_type_label")],
        postgresql_using="gin",
        postgresql_ops={"game_type_label": "gin_trgm_ops"},
        if_not_exists=True,
    )
    op.create_index(
        "ix_orders_snapshot_channel_region_label_trgm",
        "orders",
        [sa.literal_column("(account_snapshot ->> 'channel_region_label')").label("channel_region_label")],
        postgresql_using="gin",
        postgresql_ops={"channel_region_label": "gin_trgm_ops"},
        if_not_exists=True,
    )

    # C：游戏账号模糊搜 GIN（台账 coalesce 拆成两分支后，两分支各命中一个索引）
    op.create_index(
        "ix_accounts_game_account_trgm",
        "stocks",
        ["game_account"],
        postgresql_using="gin",
        postgresql_ops={"game_account": "gin_trgm_ops"},
        if_not_exists=True,
    )
    op.create_index(
        "ix_orders_snapshot_game_account_trgm",
        "orders",
        [sa.literal_column("(account_snapshot ->> 'game_account')").label("game_account")],
        postgresql_using="gin",
        postgresql_ops={"game_account": "gin_trgm_ops"},
        if_not_exists=True,
    )

    # 数据卫生：order_form_fields.required_when 历史存在 JSON null（应为 SQL NULL），
    # 规整为 SQL NULL，使 SQL 层 IS NOT NULL 统计准确、避免「条件必填」判空歧义。幂等。
    op.execute(
        "UPDATE order_form_fields SET required_when = NULL "
        "WHERE required_when IS NOT NULL AND required_when::text = 'null'"
    )

    # 去漂移：「包赔类型必填」从 required_when（钉死 value 编码）统一到 COMPENSATION
    # behavior 单一事实源。删除历史钉死 value 的 required_when（HS/TH/SALEREC/SALETH/SALEDG
    # 共 5 处），后端改由 validate_compensation_required 按 behavior 判断（与前端
    # hasOptionBehavior 同源），避免「删除再新增包赔选项」后 value 归档导致漂移。幂等。
    op.execute(
        "UPDATE order_form_fields SET required_when = NULL "
        "WHERE field_key = 'compensation_type' "
        "AND required_when IS NOT NULL "
        "AND required_when ->> 'field' = 'intermediary_type'"
    )

    # D：售出 note label「备注」→「客户备注」（SALEREC/SALETH/SALEDG），
    # 与建单（HS）术语对齐；仅当 label 仍为旧文案「备注」时改写，自定义名称不覆盖。
    rows = bind.execute(
        sa.text(
            "SELECT id, label FROM order_form_fields "
            "WHERE order_type_code IN ('SALEREC', 'SALETH', 'SALEDG') "
            "AND field_key = 'note'"
        )
    ).fetchall()
    for row in rows:
        if row._mapping["label"] == "备注":
            bind.execute(
                sa.text("UPDATE order_form_fields SET label = '客户备注' WHERE id = :id"),
                {"id": row._mapping["id"]},
            )


def downgrade() -> None:
    raise RuntimeError("不能自动降级；回退需恢复迁移前备份")
