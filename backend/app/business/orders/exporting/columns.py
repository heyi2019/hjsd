"""订单导入模板与导出文件共用的列和表头契约。"""

ORDER_DETAIL_EXPORT_COLUMNS = [
    ("detail_account_channel_region", "渠道 / 区服", True),
    ("detail_account_bound_phone", "绑定手机号", True),
    ("detail_account_secondary", "有无二次", True),
    ("detail_account_description", "账号描述", True),
    ("detail_account_images", "账号图片", True),
    ("detail_order_note", "订单备注", True),
    ("detail_order_extra", "订单扩展字段", True),
    ("detail_buy_delivery_phone", "买号交付-换绑手机号", True),
    ("detail_buy_delivery_owner", "买号交付-手机号绑定人", True),
    ("detail_buy_delivery_platform", "买号交付-交易平台", True),
    ("detail_buy_delivery_type", "买号交付-中介类型", True),
    ("detail_buy_delivery_compensation", "买号交付-包赔类型", True),
    ("detail_buy_delivery_responsible", "买号交付-交付操作人", True),
    ("detail_sell_delivery_phone", "卖号交付-换绑手机号", True),
    ("detail_sell_delivery_owner", "卖号交付-手机号绑定人", True),
    ("detail_sell_delivery_platform", "卖号交付-交易平台", True),
    ("detail_sell_delivery_type", "卖号交付-中介类型", True),
    ("detail_sell_delivery_compensation", "卖号交付-包赔类型", True),
    ("detail_sell_delivery_responsible", "卖号交付-交付操作人", True),
    ("detail_events", "操作明细", True),
    ("detail_cashflows", "资金明细", True),
    ("detail_rebates", "返点明细", True),
    ("detail_installment", "分期合约", True),
    ("detail_installment_schedule", "分期计划", True),
    ("detail_links", "关联订单", True),
    ("detail_attachments", "附件", True),
    ("detail_audit", "审计记录", True),
]

# xlsx「详情信息」sheet 的分组表头：{列键: 一级板块名}，一级为真合并单元格。
# 只用于 /orders/export.xlsx；CSV 一律单行表头（导入解析以首个非空行为表头，多行会错位）。
# 详情 sheet 单独带「订单标识」组，用来承载跨 sheet 关联键（订单号）。
DETAIL_EXPORT_HEADER_GROUPS: dict[str, str] = {
    "order_no": "订单标识",
    "detail_account_channel_region": "账号详情",
    "detail_account_bound_phone": "账号详情",
    "detail_account_secondary": "账号详情",
    "detail_account_description": "账号详情",
    "detail_account_images": "账号详情",
    "detail_order_note": "订单信息",
    "detail_order_extra": "订单信息",
    "detail_buy_delivery_phone": "交付信息",
    "detail_buy_delivery_owner": "交付信息",
    "detail_buy_delivery_platform": "交付信息",
    "detail_buy_delivery_type": "交付信息",
    "detail_buy_delivery_compensation": "交付信息",
    "detail_buy_delivery_responsible": "交付信息",
    "detail_sell_delivery_phone": "交付信息",
    "detail_sell_delivery_owner": "交付信息",
    "detail_sell_delivery_platform": "交付信息",
    "detail_sell_delivery_type": "交付信息",
    "detail_sell_delivery_compensation": "交付信息",
    "detail_sell_delivery_responsible": "交付信息",
    "detail_events": "明细记录",
    "detail_cashflows": "明细记录",
    "detail_rebates": "明细记录",
    "detail_installment": "明细记录",
    "detail_installment_schedule": "明细记录",
    "detail_links": "明细记录",
    "detail_attachments": "明细记录",
    "detail_audit": "明细记录",
}

# xlsx「详情信息」sheet 的二级分组：{列键: 二级组名}。
# 只在「交付信息」下使用——同一套交付字段在不同订单角色下分属买号交付 / 卖号交付，
# 拆成两组后每张订单只在其中一组有值，另一组整行留空，比单一「交付方向」标注更直观。
DETAIL_EXPORT_SUB_GROUPS: dict[str, str] = {
    "detail_buy_delivery_phone": "买号交付",
    "detail_buy_delivery_owner": "买号交付",
    "detail_buy_delivery_platform": "买号交付",
    "detail_buy_delivery_type": "买号交付",
    "detail_buy_delivery_compensation": "买号交付",
    "detail_buy_delivery_responsible": "买号交付",
    "detail_sell_delivery_phone": "卖号交付",
    "detail_sell_delivery_owner": "卖号交付",
    "detail_sell_delivery_platform": "卖号交付",
    "detail_sell_delivery_type": "卖号交付",
    "detail_sell_delivery_compensation": "卖号交付",
    "detail_sell_delivery_responsible": "卖号交付",
}


# 明细类 sheet 的列定义：把原本塞在单个单元格里的 JSON 明细拆成真正的列。
# 一单多行、以「订单号」与主/详情 sheet 关联，Excel 里可直接筛选、求和、做透视。
#
# 展示列与界面业务口径一致；事件号、流水号和来源字段用于导入去重与还原关联。
ORDER_EVENT_EXPORT_COLUMNS = [
    ("order_no", "订单号", True),
    ("event_no", "事件号", True),
    ("import_sequence", "事件顺序", True),
    ("operation_category", "操作分类", True),
    ("event_type", "动作", True),
    ("operation_type", "运营动作", True),
    ("sale_mode", "结算方式", True),
    ("delivery_direction", "交付方向", True),
    ("portion", "金额归属", True),
    ("import_pool_code", "资金账户编码", True),
    ("import_offset_no", "退款关联事件号", True),
    ("import_source_type", "来源类型", True),
    ("import_source_id", "来源编号", True),
    ("import_is_posted", "已过账", True),
    ("platform", "平台", True),
    ("occurred_on", "动作时间", True),
    ("operator", "操作人", True),
    ("amount", "金额", True),
    ("note", "备注", True),
    ("reason", "原因", True),
    ("import_form_extra", "运营详情(JSON)", True),
    ("import_parent_no", "关联上架事件号", True),
]

# 「现金性质」与「方向」是同一信息的两种写法（本方流入⟺收入、本方流出⟺支出，实测一一对应），
# 导出流水号与来源编号以便导入时核对关联，避免重复记账。
CASHFLOW_EXPORT_COLUMNS = [
    ("order_no", "订单号", True),
    ("flow_no", "流水号", True),
    ("category", "业务类别", True),
    ("import_category", "业务类别编码", True),
    ("direction", "方向", True),
    ("amount", "金额", True),
    ("occurred_on", "时间", True),
    ("created_at", "创建时间", True),
    ("reversal_reason", "冲销原因", True),
    ("operator", "操作人", True),
    ("pool_name", "资金账户", True),
    ("pool_code", "资金账户编码", True),
    ("accounting_attribute", "核算属性", True),
    ("import_source_type", "来源类型", True),
    ("import_source_id", "来源编号", True),
    ("entry_source", "登记入口", True),
    ("note", "备注", True),
]

REBATE_EXPORT_COLUMNS = [
    ("order_no", "订单号", True),
    ("rebate_no", "返点单号", True),
    ("rebate_type", "返点类型", True),
    ("channel", "渠道", True),
    ("amount", "返点金额", True),
    ("collected_on", "收到日期", True),
    ("collected_at", "返点时间", True),
    ("rebate_status", "返点状态", True),
    ("pool_code", "资金账户编码", True),
    ("operator", "操作人", True),
    ("note", "备注", True),
]

# 已拆成独立 sheet 的明细列：xlsx 详情 sheet 里不再重复输出 JSON 版本，
# CSV 是单表格式没有承载位置，仍保留这些 JSON 列。
DETAIL_COLUMNS_MOVED_TO_SHEETS = frozenset(
    {"detail_events", "detail_cashflows", "detail_rebates"}
)

