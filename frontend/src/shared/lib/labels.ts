/**
 * 面向用户的业务枚举文案。
 * 编码仍作为接口值和检索键保留，但页面正文统一显示中文；未知值保留原值，避免新主数据被静默吞掉。
 */
export function profitRuleLabel(rule: string, direction: "PROFIT" | "LOSS" | null | undefined): string {
  const prefix = direction === "LOSS" ? "亏损" : direction === "PROFIT" ? "盈利" : "";
  if (rule === "profit_allocation_rule_01") return prefix + "规则1";
  if (rule === "profit_allocation_rule_02") return prefix + "规则2";
  return rule;
}

export const ORDER_TYPE_LABEL: Record<string, string> = {
  HS: "回收",
  TH: "提号",
  DG: "代挂",
};

export const BUSINESS_MODE_LABEL: Record<string, string> = {
  SELF: "自营",
  DISTRIBUTION: "分销",
};

export const BUSINESS_TYPE_LABEL: Record<string, string> = {
  RECOVERY: "回收",
  PICKUP: "提号",
  CONSIGNMENT: "代挂",
};

export const POOL_STATUS_LABEL: Record<string, string> = { ACTIVE: "启用", DISABLED: "停用" };

export const FUND_FLOW_SOURCE_LABEL: Record<string, string> = {
  MANUAL: "手工登记",
  ORDER: "订单",
  ORDER_EVENT: "订单事件",
  INSTALLMENT: "分期收款",
  REBATE: "返点",
  DEPOSIT: "押金",
  TRANSFER: "资金划转",
  REVERSAL: "冲销",
};

export const USER_ROLE_LABEL: Record<string, string> = {
  CUSTOM_SUPER_ADMIN: "超级管理员",
  ADMIN: "系统管理员",
  OPERATOR: "业务经办人",
  FINANCE: "财务",
  AUDITOR: "审核人",
  VIEWER: "查看人",
  EMPLOYEE: "普通员工",
};

/** 用户中心展示用权限名称：权限编码只保留在鉴权和接口层，不直接展示给用户。 */
export const PERMISSION_LABEL: Record<string, string> = {
  "artwork.use": "使用 AI作图",
  "artwork.value.manage": "维护皮肤价值",
  "artwork.configure": "配置 AI作图",
  "artwork.usage.read": "查看作图用量",
  "order.read": "查看订单台账",
  "inventory.read": "查看库存台账",
  "installment.read": "查看分期与回款",
  "order.export": "导出订单台账",
  "inventory.export": "导出库存台账",
  "inventory.sale": "从库存售出",
  "inventory.cancel": "取消入库",
  "installment.cancel": "分期取消与退款",
  "wechat.read.team": "查看团队微信会话",
  "wechat.read.all": "查看全部微信会话",
  "finance.overview.read": "查看资金总览",
  "cashflow.read": "查看业务资金流水",
  "cashflow.read.studio": "查看工作室资金流水",
  "deposit.read": "查看业务押金",
  "deposit.read.studio": "查看工作室押金",
  "rebate.read": "查看返点",
  "studio.read": "查看工作室运营",
  "reconciliation.read": "查看对账",
  "finance.detail.read": "查看订单资金明细",
  "finance.center": "进入资金明细与押金",
  "policy.read": "查看分润规则",
  "policy.start-date": "修改分润起算日期",
  "schedule.manage": "管理欢迎语与背景",
  "wechat.read": "查看微信聊天",
  "wechat.manage": "管理微信业务记录",
  "wechat.followup": "添加微信跟进",
  "wechat.export": "导出微信聊天",
  "customer.read": "查看客户",
  "customer.create": "新建客户",
  "customer.update": "编辑客户",
  "customer.contact.write": "维护客户联系人",
  "customer.merge": "合并客户",
  "customer.export": "导出客户",
  "counterparty.read": "查看合作方",
  "counterparty.manage": "启停合作方",
  "order.create": "新建订单",
  "order.update": "编辑订单",
  "order.event.post": "登记订单事件",
  "order.sale": "售出及再售",
  "order.cancel": "取消及退款",
  "order.allocation.read": "查看订单分润",
  "order.allocation.manage": "编辑订单分润",
  "finance.read": "查看资金",
  "cashflow.export": "导出资金流水",
  "installment.export": "导出分期与回款",
  "deposit.post": "登记押金",
  "investment.read": "查看投资与收益",
  "studio.invest": "注资",
  "studio.withdraw": "提取利润",
  "studio.create": "新增工作室收支",
  "studio.update": "编辑工作室收支",
  "studio.delete": "删除工作室收支",
  "deposit.update": "编辑押金",
  "deposit.release": "释放押金",
  "deposit.loss": "登记押金损失",
  "reconciliation.create": "登记对账",
  "reconciliation.resolve": "核销差异",
  "reconciliation.calibrate": "校准余额",
  "reconciliation.correct": "更正校准",
  "finance.transfer": "资金划转",
  "finance.order.event.post": "过账订单资金事件",
  "policy.manage": "管理全局分润规则",
  "field-definition.manage": "管理字段配置",
  "audit.read": "查看审计记录",
  "pool.manage": "管理资金账户",
  "order-type.manage": "管理业务类型",
  "option-set.manage": "管理选项词典",
  "report.read": "查看报表",
  "report.export": "导出报表",
  "role.manage": "管理角色",
  "team.create": "新增团队",
  "team.status": "启停团队",
  "user.status": "启停用户",
  "user.manage": "新增用户",
  "payroll.read": "查看本人工资",
  "payroll.read.all": "查看全员工资",
  "payroll.manage": "编辑工资",
  "payroll.confirm": "确认工资结算",
  "payroll.pay": "发放工资",
  "counterparty.create": "新建合作方",
  "counterparty.update": "编辑合作方",
  "counterparty.merge": "合并合作方",
  "lead.create": "新建需求",
  "lead.update": "编辑需求",
  "lead.close": "关闭需求",
  "lead.convert": "需求转单",
  "dictionary.update": "编辑业务字典说明",
  "list-column.create": "新增列表列",
  "list-column.source": "指定列表列来源",
  "order.import": "导入订单",
  "order.import.edit": "修改导入行",
  "order.import.revert": "撤回订单导入",
  "user.update": "编辑用户资料",
  "user.reset-password": "重置用户密码",
  "notification.read": "查看消息",
  "notification.profit": "查看分润通知",
  "ai-finder.use": "使用 AI 找号",
  "weibo.use": "使用微博铺货",
  "account.self": "进入用户中心",
  "release.read": "查看版本更新",
  "order.link.customer": "补关联订单客户",
  "order.link.counterparty": "补关联订单供货方",
  "deposit.link": "补关联押金合作方",
};

export const OWNER_SCOPE_LABEL: Record<string, string> = {
  SELF: "本人",
  TEAM: "团队",
  ALL: "全部",
};

export const ENTITY_TYPE_LABEL: Record<string, string> = {
  release_acknowledgement: "版本确认",
  ai_finder_training_release: "找号训练发布",
  order_form_layout: "表单布局",
  GameCatalogEntry: "游戏资料条目",
  ai_configuration: "人工智能配置",
  ai_finder_glossary: "找号词库",
  game_catalog: "游戏资料",
  migration: "数据迁移",
  rebate: "返点",
  ai_finder_sample: "找号训练样本",
  ai_model_selection: "模型选择",
  ai_search_configuration: "智能找号配置",
  ai_training_sample: "智能训练样本",
  artwork: "作图记录",
  artwork_config: "作图配置",
  artwork_device: "作图设备",
  artwork_job: "作图任务",
  artwork_skin_value: "皮肤估值",
  openai_network: "开放人工智能平台网络配置",
  wechat_attachment: "微信附件",
  notification_recipient: "提醒接收人",
  role: "角色",
  payroll_project: "工资项目",
  payroll_item: "工资项目明细",
  payroll_adjustment: "工资调整",
  payroll_statement: "工资单",
  payroll_payment: "工资发放",
  payroll_settings: "发薪设置",
  order: "订单",
  account: "账号",
  customer: "客户",
  installment: "分期合约",
  pool: "资金账户",
  cashflow: "资金流水",
  lead: "需求",
  wechat_conversation: "微信会话",
  wechat_followup: "微信跟进记录",
  wechat_sync_task: "微信同步任务",
  wechat_sync_task_list: "微信同步任务列表",
  wechat_batch_analysis: "微信批量分析",
  wechat_batch_settings: "微信自动分析设置",
  wechat_lead_rules: "微信获客规则",
  wechat_recognition_settings: "微信识别设置",
  wechat_collector_settings: "微信助手登录设置",
  wechat_collector_authorization: "微信助手授权",
  counterparty: "合作方",
  order_import_batch: "订单导入批次",
  OrderTypePool: "业务类型资金路由",
  dictionary_migration: "字典迁移",
  deposit: "押金",
  rebate_record: "返点记录",
  reconciliation: "对账",
  transfer: "资金划转",
  order_event: "订单事件",
  order_participant: "订单参与方",
  team: "团队",
  order_form_section_label: "表单板块",
  profit_allocation_rule: "分润规则",
  installment_operation_operators: "分期动作操作人",
  inventory_cancel: "取消入库",
  sale_cancel: "取消售出",
  list_export: "列表导出",
  report_export: "报表导出",
  Seed: "系统初始化",
  // 订单详情页内编辑动作使用的细分实体类型（写点在 order_detail/editing/*）
  inventory_order_edit: "订单编辑",
  inventory_event_edit: "订单事件编辑",
  inventory_cashflow_edit: "流水编辑",
};

export const FIELD_TYPE_LABEL: Record<string, string> = {
  TEXT: "文本",
  NUMBER: "数字",
  DATE: "日期",
  BOOLEAN: "是/否",
  SELECT: "单选",
  MULTI_SELECT: "多选",
};

export function orderTypeLabel(code: string | null | undefined, names?: Record<string, string>): string {
  if (!code) return "-";
  return names?.[code] ?? ORDER_TYPE_LABEL[code] ?? code;
}

/** 核算属性：与 backend/app/domain/enums.py AccountingAttribute 一致。
 *  2026-11-18 口径改版：自营→回收、附加收入/支出概念废弃、返点/代挂收入独立。
 *  分组顺序：直接成本 → 收入 → 其他收支 → 工作室运营 → 押金 → 资金修正。 */
export const ACCOUNTING_ATTRIBUTE_LABEL: Record<string, string> = {
  SELF_DIRECT_COST: "回收成本",
  SELF_REVENUE: "回收收入",
  TH_DIRECT_COST: "提号成本",
  TH_REVENUE: "提号收入",
  DG_REVENUE: "代挂收入",
  REBATE_INCOME: "返点收入",
  OTHER_INCOME: "其他收入",
  OTHER_EXPENSE: "其他支出",
  OPERATING_EXPENSE: "工作室运营支出",
  DEPOSIT: "押金/保证金",
  INTERNAL_TRANSFER: "内部调拨",
  REVERSAL: "冲销",
  REFUND: "退款",
};

export const ACTIVE_ACCOUNTING_ATTRIBUTE_OPTIONS = Object.entries(ACCOUNTING_ATTRIBUTE_LABEL)
  .filter(([value]) => value !== "REVERSAL")
  .map(([value, label]) => ({ value, label }));

/** 日对账快照状态（ReconciliationStatus）：OPEN=差异待处理（未核销）、RESOLVED=差异已处理（已核销）。
 *  注意 OPEN/RESOLVED 与对账域共用，不能改 StatusTag 全局映射，只能在对账调用点显式传 label。 */
export const RECONCILIATION_STATUS_LABEL: Record<string, string> = {
  OPEN: "未核销",
  RESOLVED: "已核销",
};

/** 资金流水系统类别中文：仅覆盖后端写路径写死的固定值（events_funding.py 的事件类型、
 *  deposits/rebates/cashflows 固定 category）；手工流水的类别是用户自填文本，不在表内原样显示。 */
export const CASHFLOW_CATEGORY_LABEL: Record<string, string> = {
  BUY: "买入",
  SELL: "售出",
  CANCEL: "取消退款",
  REFUND: "退款",
  REBATE: "返点",
  DEPOSIT_HOLD: "押金占用",
  DEPOSIT_RELEASE: "押金退回",
  DEPOSIT_CANCEL: "押金取消",
  INSTALLMENT_PAYMENT: "分期还款",
  TRANSFER: "划转",
  REVERSAL: "冲销",
  OTHER: "其他",
};

export const ACTIVE_CASHFLOW_CATEGORY_OPTIONS = Object.entries(CASHFLOW_CATEGORY_LABEL)
  .filter(([value]) => value !== "REVERSAL" && value !== "DEPOSIT_CANCEL")
  .map(([value, label]) => ({ value, label }));

/** 工作室运营账簿的科目词典 code（可配置 option set，设置页可增删支出科目）。 */
export const STUDIO_EXPENSE_ITEM_SET = "STUDIO_EXPENSE_ITEM";
export const STUDIO_INCOME_ITEM_SET = "STUDIO_INCOME_ITEM";

/** 审计动作中文名：与 backend/app/domain/enums.py AuditAction 对齐（随枚举增补）。
 *  后端 option_sets 的 AUDIT_ACTION 为只读死字典，未覆盖的新动作由本表兜底翻译。 */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  RELEASE_ACKNOWLEDGE: "确认版本说明",
  IMPORT_CORRECTION: "更正导入批次",
  REBATE_RETURN: "退回返点",
  ARTWORK_CLAIM: "领取作图任务",
  ARTWORK_CONFIG: "更新作图配置",
  ARTWORK_DEVICE_ACTIVE: "更新作图设备状态",
  ARTWORK_PAIR: "配对作图设备",
  ARTWORK_RECONCILE: "核对作图任务",
  ARTWORK_RESULT: "回传作图结果",
  ARTWORK_REVIEW: "审核作图结果",
  ARTWORK_REVOKE: "撤销作图授权",
  ARTWORK_TEST: "测试作图",
  ARTWORK_VALUE: "更新皮肤估值",
  ARTWORK_WRITE: "写入作图记录",
  GAME_CATALOG_LEARN: "学习游戏资料",
  GAME_CATALOG_SAVE: "保存游戏资料",
  PAYROLL_PROJECT_CREATE: "新建工资项目",
  PAYROLL_PROJECT_UPDATE: "修改工资项目",
  PAYROLL_ITEM_CREATE: "登记奖金扣款",
  PAYROLL_ITEM_DELETE: "删除工资草稿明细",
  PAYROLL_ADJUSTMENT: "登记工资调整",
  PAYROLL_ADJUSTMENT_DELETE: "删除工资草稿调整",
  PAYROLL_SETTLE: "确认工资结算",
  PAYROLL_PAYMENT: "登记工资发放",
  PAYROLL_PAYMENT_VOID: "撤销工资发放",
  PAYROLL_SETTINGS_UPDATE: "修改发薪日",
  DEV_NOTE_NORMALIZE: "开发数据备注规范",
  DEV_LABEL_NORMALIZE: "开发数据名称规范",
  ROUTE_UPDATE: "更新资金路由",
  POOL_CREATE: "新建资金账户",
  POOL_UPDATE: "编辑资金账户",
  POOL_DISABLE: "停用资金账户",
  POOL_DELETE: "删除资金账户",
  ORDER_TYPE_CREATE: "新建业务类型",
  ORDER_TYPE_UPDATE: "编辑业务类型",
  ORDER_TYPE_DISABLE: "停用业务类型",
  GAME_TYPE_CREATE: "新建游戏类型",
  GAME_TYPE_UPDATE: "编辑游戏类型",
  GAME_TYPE_DISABLE: "停用游戏类型",
  GAME_TYPE_DEFAULT: "设置默认游戏类型",
  GAME_TYPE_DELETE: "删除游戏类型",
  LIST_COLUMNS_UPDATE: "列表列显示配置变更",
  LIST_COLUMNS_RESET: "列表列配置恢复默认",
  LIST_COLUMN_ADD: "列表新增自定义列",
  LIST_COLUMN_REMOVE: "列表删除自定义列",
  WECHAT_AUTHORIZATION: "授权微信助手",
  WECHAT_ATTACHMENT_UPLOAD: "上传微信附件",
  WECHAT_ATTACHMENT_PURGE: "清理微信附件原文件",
  WECHAT_IMAGE_UPLOAD: "上传微信图片",
  WECHAT_IMAGE_RECOGNIZE: "识别微信图片",
  WECHAT_EXPORT: "导出微信资料",
  WECHAT_SYNC: "同步微信会话",
  WECHAT_READ: "查看微信聊天",
  WECHAT_CUSTOMER_LINK: "关联微信客户",
  WECHAT_FOLLOWUP_CREATE: "记录微信跟进",
  WECHAT_ANALYZE: "分析微信会话",
  WECHAT_ANALYSIS_CONFIRM: "确认微信分析",
  WECHAT_VOICE_UPLOAD: "上传微信语音",
  WECHAT_TRANSCRIBE: "转写微信语音",
  CUSTOMER_CREATE: "新建客户",
  CUSTOMER_UPDATE: "编辑客户",
  CONTACT_WRITE: "维护联系人",
  CUSTOMER_MERGE: "合并客户",
  COUNTERPARTY_MERGE: "合并合作方",
  LEAD_CREATE: "新建需求",
  LEAD_UPDATE: "编辑需求",
  LEAD_CONVERT: "需求转化",
  LEAD_CLOSE: "关闭需求",
  ACCOUNT_CREATE: "新建账号",
  ACCOUNT_UPDATE: "编辑账号",
  ACCOUNT_DELETE: "删除",
  ORDER_DELETE: "删除",
  ORDER_CREATE: "新建订单",
  ORDER_UPDATE: "编辑订单",
  ORDER_CANCEL: "取消",
  ORDER_IMPORT: "导入订单",
  ORDER_IMPORT_REVERT: "撤回订单导入",
  REMINDER_AUTO_READ: "提醒自动标为已读",
  LIST_EXPORT: "导出列表",
  EVENT_CREATE: "登记订单事件",
  EVENT_POST: "过账订单事件",
  DEPOSIT_CREATE: "登记押金占用",
  DEPOSIT_UPDATE: "编辑押金占用",
  DEPOSIT_DELETE: "删除押金占用",
  DEPOSIT_RELEASE: "释放押金",
  DEPOSIT_LOSS: "登记押金损失",
  DEPOSIT_CANCEL: "取消押金",
  INSTALLMENT_CREATE: "新建分期合约",
  INSTALLMENT_CANCEL: "取消分期合约",
  INSTALLMENT_PAYMENT: "分期收款",
  INSTALLMENT_PAYMENT_PENDING: "分期收款待关联",
  INSTALLMENT_PAYMENT_LINK: "分期收款补关联",
  INSTALLMENT_PAYMENT_PENDING_CANCEL: "取消待关联收款",
  INSTALLMENT_CANCEL_PENDING: "分期终止退款待关联",
  INSTALLMENT_CANCEL_PENDING_DISCARD: "作废待关联终止退款",
  INSTALLMENT_EARLY_SETTLE: "提前结清",
  INSTALLMENT_OVERDUE: "标记逾期",
  INSTALLMENT_DEFAULT: "登记违约",
  INSTALLMENT_WAIVE: "期次减免",
  INSTALLMENT_EXTEND: "期次展期",
  INSTALLMENT_RECOVER: "回收账号",
  INSTALLMENT_RESELL: "回收转售",
  DELIVER_CREATE: "登记交付",
  REBATE_CREATE: "登记返点",
  REBATE_UPDATE: "编辑返点",
  REBATE_DELETE: "删除返点",
  REBATE_SETTLE: "返点结算",
  REBATE_REVERSE: "冲销返点",
  REBATE_VOID: "取消返点",
  RECONCILIATION_CREATE: "登记对账",
  RECONCILIATION_RESOLVE: "处置对账差异",
  CALIBRATION_CORRECT: "更正校准余额",
  CASHFLOW_CREATE: "登记资金流水",
  CASHFLOW_UPDATE: "编辑资金流水",
  CASHFLOW_DELETE: "删除资金流水",
  CASHFLOW_REVERSE: "冲销流水",
  TRANSFER_CREATE: "发起资金划转",
  TRANSFER_REPAIR: "修复单边划转",
  USER_CREATE: "新建用户",
  USER_UPDATE: "编辑用户",
  ROLE_CREATE: "新建角色",
  ROLE_UPDATE: "编辑角色",
  ROLE_STATUS_CHANGE: "启用或停用角色",
  ROLE_DELETE: "删除角色",
  USER_DEACTIVATE: "停用用户",
  USER_HANDOVER: "交接用户权限",
  PASSWORD_CHANGE: "修改密码",
  PASSWORD_RESET: "重置密码",
  TEAM_CREATE: "新建团队",
  TEAM_UPDATE: "编辑团队",
  FIELD_DEFINITION_CHANGE: "变更表单字段配置",
  ORDER_FORM_FIELD_CHANGE: "变更订单表单字段",
  POLICY_CHANGE: "变更经营规则",
  PROFIT_ALLOCATION_SET: "设置利润分润",
  EXCEPTION_APPROVE: "审批异常",
  REPORT_EXPORT: "导出报表",
  ATTACHMENT_UPLOAD: "上传附件",
  ATTACHMENT_DELETE: "删除附件",
  OPTION_SET_CREATE: "新建选项词典",
  OPTION_SET_UPDATE: "编辑选项词典",
  OPTION_SET_DELETE: "删除选项词典",
};

export const INSTALLMENT_OPERATION_LABEL: Record<string, string> = {
  CREATE: "建单",
  PAY: "收款",
  DELIVER: "交付",
  RECOVER: "回收",
  RESELL: "转售",
  RESALE_RETURN: "转售回库",
  CONFIRM_RECOVERY: "追偿结清",
  OVERDUE: "登记逾期",
  CANCEL: "终止",
  SETTLE: "提前结清",
  DEFAULT: "登记违约",
  WAIVE: "减免",
  EXTEND: "展期",
};

/** 违约处置文案的回落值；词典加载后由选项词典接管（改造前即为这些文案）。 */
export const INSTALLMENT_DISPOSITION_LABEL: Record<string, string> = {
  RECOVER: "回收",
  RESELL: "出售",
};

/** 期次状态与合约状态取值不同（PENDING/PARTIAL/PAID/OVERDUE/WAIVED），单独映射，避免复用合约标签出现裸英文。 */
export const SCHEDULE_STATUS_LABEL: Record<string, string> = {
  PENDING: "待收",
  PARTIAL: "部分收款",
  PAID: "已收",
  OVERDUE: "逾期",
  WAIVED: "已减免",
};

// ---- 状态文案：与后端枚举一一对应，键集合由 format.test.ts 锁定 ----
export const ORDER_STATUS_LABEL: Record<string, string> = {
  ACTIVE: "进行中",
  INSTALLMENT: "分期中",
  COMPLETED: "已完成",
  CANCELLED: "已取消",
};

export const INSTALLMENT_STATUS_LABEL: Record<string, string> = {
  ACTIVE: "还款中",
  OVERDUE: "逾期",
  SETTLED: "已结清",
  DELIVERED: "已交付",
  DEFAULTED: "违约",
  CLOSED: "已关闭",
  CANCELLED: "已取消",
};

export const ACCOUNT_STATUS_LABEL: Record<string, string> = {
  WAITING: "在库",
  SOLD: "已售",
  VOID: "失效",
};

export const PARTY_ROLE_LABEL: Record<string, string> = {
  SELLER: "卖家",
  BUYER: "买家",
  CONSIGNOR: "寄售方",
  PEER: "同行",
  SUPPLIER: "供货方",
  PLATFORM: "平台",
  INSTALLMENT_CUSTOMER: "分期客户",
};
