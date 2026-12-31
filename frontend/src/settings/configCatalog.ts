/** 设置项与审计实体的映射注册表 —— 单一事实源。
 *
 * 配置审计面板依此将审计流水翻译为具体的设置项名称。
 *
 * entityTypes 取自后端 audit_logs.entity_type 的**实际写入值**（dev 库实证）。
 * ⚠️ 大小写不统一且无规律：`order_form_field`/`field_definition` 是下划线小写，
 * 而 `OrderTypeDef`/`GameTypeOption`/`Pool` 是驼峰或首字母大写。
 * 不要按模型名推断，必须照抄实际值，否则查不到改动记录。
 */

export type ConfigGroupCode = "PREFERENCES" | "FIELD" | "MASTER" | "BUSINESS" | "SEQUENCE" | "POLICY" | "GOV" | "ORG" | "OPS";

export const CONFIG_GROUP_LABEL: Record<ConfigGroupCode, string> = {
  PREFERENCES: "工作台与偏好",
  FIELD: "字段配置",
  MASTER: "业务分类",
  BUSINESS: "业务规则",
  SEQUENCE: "编号管理",
  POLICY: "业务规则",
  GOV: "数据治理",
  ORG: "组织与权限",
  OPS: "作业与外观",
};

interface SettingsItemMeta {
  /** 与 SettingsPage 的 Tab key 一致，用于跳转。 */
  key: string;
  label: string;
  navLabel?: string;
  draftGroup?: "reminders" | "import";
  summary: string;
  group: ConfigGroupCode;
  /** 需要的权限；为空表示所有进入设置页的人都能看到（与 SettingsPage 门控保持一致）。 */
  permission?: string;
  anyPermission?: string[];
  /** 只读项：后端无写入口，设置页里也不可改。 */
  readOnly?: boolean;
  /** 审计 entity_type（可多个，统计时取并集）。 */
  entityTypes: string[];
  /** 共用 option_set 对象类型时，用词典编号区分具体配置。 */
  optionSetCodes?: string[];
  /** 选项来自自定义字段时，对应的表单作用域。 */
  optionFieldScopes?: string[];
}

/** 设置页独立页签顺序，配置中心内部顺序也从本文件维护。 */
export const SETTINGS_TAB_ORDER = [
  "business-dictionary",
  "game-knowledge",
  "ai-configuration",
  "order-import",
  "organization",
  "roles",
  "audit",
  "appearance",
  "version-history",
] as const;

export const CONFIG_CENTER_GROUP_ORDER: ConfigGroupCode[] = [
  "FIELD",
  "MASTER",
  "BUSINESS",
  "SEQUENCE",
  "PREFERENCES",
];

export const POOL_AUDIT_ENTITY_TYPES = ["Pool", "pool"];

export const SETTINGS_ITEMS: SettingsItemMeta[] = [
  {
    key: "version-history",
    permission: "release.read",
    label: "版本记录",
    summary: "查看当前版本及已发布的更新记录",
    group: "OPS",
    readOnly: true,
    entityTypes: ["release_acknowledgement"],
  },
  {
    key: "game-knowledge",
    label: "游戏知识库",
    summary: "维护共享游戏资料、术语、参考图片与皮肤展示价值",
    group: "OPS",
    anyPermission: ["order-type.manage", "artwork.use"],
    entityTypes: ["GameCatalogEntry", "game_catalog", "artwork_skin_value"],
  },
  {
    key: "ai-configuration",
    label: "AI 配置",
    summary: "配置 AI 接入、模型、专项训练与用量",
    group: "OPS",
    anyPermission: ["option-set.ai", "artwork.configure", "artwork.usage.read"],
    entityTypes: [
      "ai_configuration", "ai_search_configuration", "ai_training_sample", "ai_finder_sample", "ai_finder_training_release",
      "ai_model_selection", "openai_network", "artwork_config", "artwork_device",
      "wechat_collector_settings", "wechat_recognition_settings", "wechat_batch_settings", "wechat_lead_rules",
    ],
    optionSetCodes: ["WECHAT_FOLLOWUP_STATUS"],
  },
  {
    key: "order-types",
    label: "业务类型",
    summary: "回收/提号/代挂等定义，含零本金规则与编号前缀",
    group: "MASTER",
    entityTypes: ["OrderTypeDef"],
  },
  {
    key: "form-fields",
    label: "表单字段",
    summary: "业务表单的字段：选填/必填、停用/启用、增删自定义字段",
    group: "FIELD",
    permission: "field-definition.manage",
    entityTypes: ["order_form_field", "order_form_section_label", "order_form_layout"],
  },
  {
    key: "list-columns",
    label: "列表字段",
    // 各列表页共用列配置，新增列、指定来源及布局维护在面板内分别授权。
    summary: "台账 / 库存 / 分期 / 客户 / 返点 / 资金流水 / 报表 / 审计的列显示、顺序与固定列，可新增自定义列，改动即时生效",
    group: "FIELD",
    entityTypes: ["list_column_config"],
  },
  {
    key: "pools",
    label: "资金账户",
    summary: "管理资金账户和表单预选账户，入账前可改选",
    group: "MASTER",
    entityTypes: POOL_AUDIT_ENTITY_TYPES,
    optionSetCodes: ["POOL_TYPE"], // 仅关联历史审计，不提供账户类型配置入口
  },
  {
    key: "game-types",
    label: "游戏与渠道",
    summary: "产品分类选项，建单与库存共用",
    group: "MASTER",
    entityTypes: ["GameTypeOption"],
  },
  {
    key: "intermediary-platforms",
    label: "中介业务配置",
    summary: "维护经手平台、中介类型和包赔类型",
    group: "MASTER",
    entityTypes: [],
    optionSetCodes: ["INTERMEDIARY_PLATFORM", "INTERMEDIARY_TYPE", "COMPENSATION_TYPE"],
  },
  {
    key: "customer-profile",
    label: "客户建档",
    summary: "维护客户来源、需求类型和客户建档字段的选项",
    group: "MASTER",
    entityTypes: [],
    optionSetCodes: ["CUSTOMER_SOURCE", "LEAD_TYPE"],
    optionFieldScopes: ["CUSTOMER"],
  },
  {
    key: "counterparty-profile",
    label: "合作方建档",
    summary: "维护供货方来源和合作方类型",
    group: "MASTER",
    entityTypes: [],
    optionSetCodes: ["SUPPLIER_SOURCE", "COUNTERPARTY_TYPE"],
  },
  {
    key: "studio-expense-items",
    label: "工作室费用科目",
    summary: "维护工作室收入和支出的科目",
    group: "MASTER",
    entityTypes: [],
    optionSetCodes: ["STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM"],
  },
  {
    key: "business-reminders",
    draftGroup: "reminders",
    label: "消息通知设置",
    navLabel: "消息通知",
    summary: "售出、库存、合约、资金消息与模板",
    group: "PREFERENCES",
    permission: "option-set.reminders",
    entityTypes: [],
    optionSetCodes: ["BUSINESS_OVERVIEW_REMINDERS"],
  },
  {
    key: "inventory-alerts",
    draftGroup: "reminders",
    label: "库存预警",
    summary: "库存天数、金额上限与重复提醒",
    group: "PREFERENCES",
    permission: "option-set.reminders",
    entityTypes: [],
  },
  {
    key: "workbench-layout",
    label: "首页工作台",
    summary: "调整指标与快捷入口",
    group: "PREFERENCES",
    entityTypes: [],
  },
  {
    key: "workbench-schedule",
    label: "欢迎语与背景",
    summary: "统一设置全系统顶栏背景、工作台欢迎语和切换时间",
    group: "PREFERENCES",
    permission: "schedule.manage",
    entityTypes: [],
    optionSetCodes: ["WORKBENCH_DAY_SCHEDULE"],
  },
  {
    key: "import-template",
    draftGroup: "import",
    label: "导入模板",
    summary: "导入范围、列映射和默认值",
    group: "PREFERENCES",
    permission: "order.import",
    anyPermission: ["order.create"],
    entityTypes: [],
  },
  {
    key: "export-template",
    label: "导出模板",
    summary: "台账导出字段、顺序与文件名",
    group: "PREFERENCES",
    permission: "order.export",
    entityTypes: [],
  },
  {
    key: "automation",
    draftGroup: "reminders",
    label: "自动化规则",
    summary: "已完成事项自动已读",
    group: "PREFERENCES",
    permission: "option-set.reminders",
    entityTypes: [],
  },
  {
    key: "interface-copy",
    draftGroup: "reminders",
    label: "界面文案",
    summary: "消息和审计标题与空状态",
    group: "PREFERENCES",
    permission: "option-set.reminders",
    entityTypes: [],
  },
  {
    key: "audit-display",
    draftGroup: "reminders",
    label: "操作日志",
    summary: "审计列表编码与处理条数",
    group: "PREFERENCES",
    permission: "option-set.reminders",
    entityTypes: [],
  },
  {
    key: "business-period",
    label: "当期设置",
    summary: "设置工作台和经营中心共用的每月周期起始日",
    group: "BUSINESS",
    permission: "option-set.manage",
    entityTypes: [],
    optionSetCodes: ["BUSINESS_PERIOD"],
  },
  {
    key: "company-profit",
    label: "分润规则",
    summary: "按有效期设置分润规则和公司比例",
    group: "BUSINESS",
    permission: "policy.read",
    entityTypes: ["company_profit_settings", "profit_allocation_rule"],
  },
  {
    key: "organization",
    label: "人员与团队",
    summary: "用户账号、角色权限、团队与资金可见范围",
    group: "ORG",
    anyPermission: ["user.manage", "user.update", "user.reset-password", "user.status", "team.create", "team.status"],
    entityTypes: ["user", "team"],
  },
  {
    key: "roles",
    label: "角色与权限",
    summary: "创建角色并配置操作权限",
    group: "ORG",
    anyPermission: ["role.manage", "role.create", "role.status", "role.delete"],
    entityTypes: ["role"],
  },
  {
    key: "sequences",
    label: "编号序列",
    summary: "单号生成现状排查；后端只读，不能在此修改",
    group: "SEQUENCE",
    permission: "order-type.manage",
    readOnly: true,
    entityTypes: [],
  },
  {
    key: "business-dictionary",
    label: "业务字典",
    summary: "查看和维护业务术语口径说明",
    group: "OPS",
    entityTypes: [],
    optionSetCodes: ["BUSINESS_DICTIONARY_TEXT"],
  },
  {
    key: "audit",
    label: "审计记录",
    summary: "完整操作流水：按对象 / 动作 / 操作人 / 时间筛选，只读",
    group: "GOV",
    permission: "audit.read",
    readOnly: true,
    entityTypes: [],
  },
  {
    key: "order-import",
    label: "订单导入",
    summary: "下载模板，预检并导入订单台账、所选明细、工作室运营收支或历史工资",
    group: "OPS",
    permission: "order.import",
    anyPermission: ["order.create"],
    entityTypes: ["order_import_batch"],
  },
  {
    key: "appearance",
    label: "外观",
    summary: "管理员可设置系统名称与 Logo，界面主题和玻璃材质透明度保存在当前浏览器",
    group: "OPS",
    entityTypes: [],
    optionSetCodes: ["SYSTEM_BRANDING"],
  },
];

/** 配置审计中的 entity_type 展示名；接口值保留原样，仅在页面上翻译。 */
export const CONFIG_ENTITY_TYPE_LABEL: Record<string, string> = {
  OrderTypeDef: "业务类型",
  order_form_field: "表单字段",
  list_column_config: "列表字段",
  Pool: "资金账户",
  GameTypeOption: "游戏与渠道",
  company_profit_settings: "公司分润设置",
  option_set: "选项词典",
  user: "用户",
};

/** entity_type → 配置项标签，流水中把「order_form_field」翻成人话。 */
const ENTITY_TYPE_TO_ITEM: Record<string, string> = Object.fromEntries(
  SETTINGS_ITEMS.flatMap((item) => item.entityTypes.map((type) => [type, item.label])),
);

const OPTION_SET_TO_ITEM: Record<string, string> = Object.fromEntries(
  SETTINGS_ITEMS.flatMap((item) => (item.optionSetCodes ?? []).map((code) => [code, item.label])),
);

export function configItemLabel(entityType?: string | null, entityId?: string | null, before?: unknown, after?: unknown): string {
  if (entityType === "option_set") return OPTION_SET_TO_ITEM[entityId ?? ""] ?? CONFIG_ENTITY_TYPE_LABEL.option_set;
  if (entityType === "order_form_field" && entityId?.includes(".")) {
    const scope = entityId.slice(0, entityId.indexOf("."));
    const isChoiceField = [before, after].some((snapshot) => {
      if (!snapshot || typeof snapshot !== "object") return false;
      const field = snapshot as { is_custom?: unknown; field_type?: unknown };
      return field.is_custom === true && (field.field_type === "SELECT" || field.field_type === "MULTI_SELECT");
    });
    const item = isChoiceField && SETTINGS_ITEMS.find((entry) => entry.optionFieldScopes?.includes(scope));
    if (item) return `${item.label} / 表单字段`;
  }
  return ENTITY_TYPE_TO_ITEM[entityType ?? ""] ?? "—";
}
