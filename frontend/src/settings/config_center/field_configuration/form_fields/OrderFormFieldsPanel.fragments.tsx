import type { ConditionLookup } from "./conditionIndex";
/** OrderFormFieldsPanel 的共享常量 / 类型 / 纯函数（拆分自面板主组件）。 */
export function operationPresets(scope: string): Array<{ key: string; label: string }> {
  if (["SALEREC", "SALETH", "SALEDG"].includes(scope)) {
    return [{ key: "sale_customer_link", label: scope === "SALEDG" ? "关联委托方" : "关联买家" }];
  }
  if (scope === "INSTDELIVER") return [
    { key: "bound_phone", label: "换绑手机号" },
    { key: "bound_phone_owner", label: "手机号绑定人" },
  ];
  return [];
}

export const OPTION_FIELD_TYPES = ["SELECT", "MULTI_SELECT"];
// 这些字段的选项来自业务主数据或运行时上下文，不允许在字段配置里手工维护。
export function managedOptionSource(scope: string, key: string) {
  if (scope === "TH" && key === "supplier_source") return "合作方来源字典";
  if (scope === "INSTFOLLOW" && key === "result") return "分期催收固定结果";
  if (scope === "LEAD" && key === "request_type") return "客户建档 · 需求类型";
  if (["HS", "DG"].includes(scope) && key === "customer_id") return "客户档案 · 按编号或名称搜索";
  if (key === "payment_pool_id" || (["INSTPAY", "INSTSETTLE"].includes(scope) && key === "pool_id")
    || (["INSTCANCEL", "INVCANCEL"].includes(scope) && key === "refund_pool_id")) return "资金账户主数据 · 随资金账户配置联动";
  if (["customer_source", "dg_customer_source"].includes(key)) return "客户来源主数据 · 回收/代挂共用";
  if (key === "channel_region") return "游戏类型渠道／区服主数据 · 随游戏类型联动";
  return undefined;
}

const MANAGED_OPTION_FIELD_KEYS = [
  "game_type",
  "intermediary_platform",
  "intermediary_type",
  "compensation_type",
  "business_responsible_ids",
];
export function isManagedOptionField(scope: string, key: string) {
  return MANAGED_OPTION_FIELD_KEYS.includes(key) || Boolean(managedOptionSource(scope, key));
}
// 系统统一术语字段：显示名由业务口径固定，配置中心不允许改名（后端有同名校验兜底）。
export const FIXED_LABEL_FIELD_KEYS = ["payment_pool_id"];
export const CONDITION_OP_OPTIONS = [
  { value: "eq", label: "等于" },
  { value: "ne", label: "不等于" },
  { value: "filled", label: "有值" },
];
const OP_TEXT: Record<string, string> = { eq: "等于", ne: "不等于", filled: "有值" };
export const FLOW_DIRECTION_OPTIONS = [
  { value: "BASE", label: "基础信息" },
  { value: "OUT", label: "支出" },
  { value: "IN", label: "收入" },
] as const;
export const FIELD_SECTION_OPTIONS = [
  { value: "ACCOUNT_PRODUCT", label: "账号 / 产品信息" },
  { value: "BUSINESS", label: "业务方案信息" },
  { value: "DELIVER", label: "交付信息" },
  { value: "OPERATION", label: "运营信息" },
  { value: "OPERATOR", label: "操作人" },
  { value: "FINANCE", label: "费用与资金" },
  { value: "EXTRA", label: "其他补充信息" },
  { value: "PARTICIPANT", label: "客户 / 供货方信息" },
];
export const ORDER_SCOPE_OPTIONS = [
  { value: "HS", label: "回收" },
  { value: "TH", label: "提号" },
  { value: "DG", label: "代挂" },
];
export const ORDER_SCOPE_CODES = new Set(ORDER_SCOPE_OPTIONS.map((item) => item.value));
export const DEFAULT_SECTION_ORDER = FIELD_SECTION_OPTIONS.map((item) => item.value);
export type SectionManagementRow = {
  layout?: import("../../../../shared/api/types/forms").SectionLayout;
  value: string;
  label: string;
  count: number;
  index: number;
};

/** 条件描述文案：如「客户来源 等于 其他」。 */
export const describeCondition = (cond: { op: string; values?: string[] | null }, { label: fieldLabel, labels }: ReturnType<ConditionLookup>): string => {
  const opText = OP_TEXT[cond.op] ?? cond.op;
  if (cond.op === "filled") return `${fieldLabel} ${opText}即可`;
  return `${fieldLabel} ${opText} ${(cond.values ?? []).map((value) => labels.get(value) ?? value).join(" / ")}`;
};

/** 校验后端规范化的 options 字段。 */
export const normalizeOptionItems = (raw: unknown, allowEmptyValue = false): Array<{ value: string; label: string; disabled?: boolean; is_default?: boolean }> => {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (!item || typeof item !== "object") {
      throw new Error("选项必须使用 value/label 对象");
    }
    const option = item as { value?: unknown; label?: unknown; disabled?: unknown; is_default?: unknown };
    if (typeof option.value !== "string" || typeof option.label !== "string") {
      throw new Error("选项必须使用 value/label 对象");
    }
    const value = option.value.trim();
    const label = option.label.trim();
    if ((!value && !allowEmptyValue) || !label) {
      throw new Error("选项名称不能为空");
    }
    return { value, label, ...(option.is_default === true ? { is_default: true } : {}), ...(typeof option.disabled === "boolean" ? { disabled: option.disabled } : {}) };
  });
};

export interface OrderFormFieldsPanelProps {
  /** 初始选中的表单作用域；缺省为 HS。 */
  initialScope?: string;
  onConfigureGameTypes?: () => void;
  onConfigureIntermediaryPlatforms?: () => void;
  onConfigurePools?: () => void;
  onConfigureCustomerSource?: () => void;
}
