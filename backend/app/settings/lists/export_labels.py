"""列表导出的静态列文案及详情字段规则。"""
from __future__ import annotations

# ---------------------------------------------------------------- 主列表列值
# {列 key: {代码值: 中文}}：主列表导出时并入 value_labels，动态字典优先于本表。
COLUMN_VALUE_LABELS: dict[str, dict[str, str]] = {
    # BusinessMode（前端 labels.ts BUSINESS_MODE_LABEL）
    "allocation_status": {"pending": "待分润", "allocated": "已分润"},
    "business_mode": {"SELF": "自营", "DISTRIBUTION": "分销"},
    # InventoryType（前端 labels.ts BUSINESS_TYPE_LABEL）
    "inventory_type": {"RECOVERY": "回收", "PICKUP": "提号", "CONSIGNMENT": "代挂"},
    # AccountStatus（前端 format.ts ACCOUNT_STATUS_LABEL，台账「库存状态」列）
    "account_status": {"WAITING": "在库", "SOLD": "已售", "VOID": "失效"},
    "profit_rule": {"profit_allocation_rule_01": "规则一", "profit_allocation_rule_02": "规则二", "UNCONFIGURED": "未配置"},
    # 报表/主列表共用的机器行标记：导出翻中文，便于业务人员读表
    "row_type": {"ITEM": "明细", "TOTAL": "合计"},
}

# ---------------------------------------------------------------- 明细 JSON 键
# 明细 JSON 列里出现过的字段键 → 中文；未收录的键保留原样。
DETAIL_KEY_LABELS: dict[str, str] = {
    "profit_rule": "分润规则",
    # 事件（操作明细）
    "event_no": "事件号",
    "import_sequence": "事件顺序",
    "import_form_extra": "运营详情(JSON)",
    "import_parent_no": "关联上架事件号",
    "import_pool_code": "资金账户编码",
    "import_offset_no": "冲销来源事件号",
    "import_is_posted": "已过账",
    "event_type": "动作",
    "sale_mode": "结算方式",
    "operation_type": "运营动作",
    "rebate_type": "返点类型",
    "portion": "金额归属",
    "delivery_direction": "交付方向",
    # 资金（资金明细）
    "flow_no": "流水号",
    "cashflow_created_at": "创建时间",
    "reversal_reason": "冲销原因",
    "pool_code": "资金账户编码",
    "import_category": "业务类别编码",
    "import_source_type": "来源类型",
    "import_source_id": "来源编号",
    "entry_source": "登记入口",
    "accounting_attribute": "核算属性",
    "category": "类别",
    "direction": "方向",
    # 返点（返点明细）
    "rebate_no": "返点单号",
    "channel": "渠道",
    "collected_on": "收到日期",
    "collected_at": "返点时间",
    "rebate_status": "返点状态",
    # 通用
    "amount": "金额",
    "occurred_on": "发生日期",
    "occurred_at": "时间",
    "status": "状态",
    "reason": "原因",
    "note": "备注",
    "operator": "操作人",
    "created_at": "登记时间",
    # 审计记录
    "action": "动作",
    "entity_type": "对象类型",
    "entity_id": "对象编号",
    "actor": "操作人",
    # 关联订单
    "source_order_no": "来源订单号",
    "target_order_no": "后续订单号",
    # 分期合约 / 期次
    "inst_no": "合约号",
    "contract_type": "合约类型",
    "principal": "本金",
    "down_payment": "首付款",
    "service_fee": "服务费",
    "periods": "期数",
    "per_period_service_fee": "每期服务费",
    "per_period": "每期应收",
    "paid_amount": "已收金额",
    "waived_amount": "减免金额",
    "bad_debt_amount": "坏账金额",
    "delivered_on": "交付日期",
    "first_due_on": "首期到期日",
    "period_no": "期次",
    "due_on": "到期日",
    "due_amount": "应收金额",
    "received_amount": "已收金额",
    # 附件
    "attachment_no": "附件编号",
    "file_name": "文件名",
    "created_by": "上传人",
    # 表单扩展字段（订单扩展字段 / 分期扩展）
    "business_responsible_ids": "业务经办人",
    "delivery_responsible_ids": "交付操作人",
    "sell_delivery_responsible_ids": "卖号交付操作人",
    "operation_responsible_ids": "运营操作人",
    "bound_phone": "绑定手机号",
    "bound_phone_owner": "手机号绑定人",
    "sell_bound_phone": "卖号换绑手机号",
    "sell_bound_phone_owner": "卖号手机号绑定人",
    "intermediary_platform": "交易平台",
    "intermediary_platform_other": "其他交易平台",
    "sell_intermediary_platform": "卖号交易平台",
    "sell_intermediary_platform_other": "卖号其他交易平台",
    "intermediary_type": "中介类型",
    "sell_intermediary_type": "卖号中介类型",
    "compensation_type": "包赔类型",
    "sell_compensation_type": "卖号包赔类型",
    "consignment_platforms": "寄售平台",
    "platform_unlist_scope": "下架方式",
}

# 明细 JSON 列里不导出的内部字段：界面不展示的系统口径（id/过账标记/冲销余额等）。
# 对「订单扩展字段」等自由键空间同样生效——自定义字段不应占用这些保留键名。
DETAIL_PRUNED_KEYS: frozenset[str] = frozenset(
    {
        "id",
        "order_id",
        "profit_rule_id",
        "pool_id",
        "offset_event_id",
        "operator_user_ids",
        "is_posted",
        "posted_at",
        "cancellable_amount",
        "form_extra",
        "nature",
        "source_type",
        "source_id",
        "installment_id",
        "request_id",
        "sha256",
        "content_type",
        "size_bytes",
        "deleted_at",
        "updated_at",
        "updated_by",
    }
)
