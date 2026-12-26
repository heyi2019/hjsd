export interface FieldConfigurationActions {
  onConfigureGameTypes?: () => void;
  onConfigureIntermediaryPlatforms?: () => void;
  onConfigurePools?: () => void;
  onConfigureCustomerSource?: () => void;
}

type Source = "game" | "channel" | "platform" | "intermediary" | "compensation" | "lead" | "managed";
type Rule = {
  source: Source;
  label?: string;
  action?: keyof FieldConfigurationActions;
  button?: string;
  fixedLabel?: boolean;
};

const pool: Rule = { source: "managed", label: "资金账户主数据 · 随资金账户配置联动", action: "onConfigurePools", button: "配置资金账户" };
const customerSource: Rule = { source: "managed", label: "客户来源主数据 · 回收/代挂共用", action: "onConfigureCustomerSource", button: "配置客户来源" };
const customer: Rule = { source: "managed", label: "客户档案 · 按编号或名称搜索" };
const fields = new Map<string, Rule>([
  ["game_type", { source: "game", label: "游戏类型主数据", action: "onConfigureGameTypes", button: "配置游戏类型" }],
  ["channel_region", { source: "channel", label: "游戏类型渠道／区服主数据 · 随游戏类型联动", action: "onConfigureGameTypes", button: "配置游戏类型渠道／区服" }],
  ["intermediary_platform", { source: "platform", label: "经手平台主数据", action: "onConfigureIntermediaryPlatforms", button: "配置经手平台" }],
  ["intermediary_type", { source: "intermediary", label: "中介类型主数据", action: "onConfigureIntermediaryPlatforms", button: "配置中介业务" }],
  ["compensation_type", { source: "compensation", label: "包赔类型主数据", action: "onConfigureIntermediaryPlatforms", button: "配置中介业务" }],
  ["business_responsible_ids", { source: "managed" }],
  ["payment_pool_id", { ...pool, fixedLabel: true }],
  ["customer_source", customerSource],
  ["dg_customer_source", customerSource],
]);

// 同名字段在不同表单可能允许手工配置，不能仅按字段键判定。
const scoped = new Map<string, Rule>([
  ["TH:supplier_source", { source: "managed", label: "合作方来源字典" }],
  ["INSTFOLLOW:result", { source: "managed", label: "分期催收固定结果" }],
  ["LEAD:request_type", { source: "lead", label: "客户建档 · 需求类型" }],
  ["HS:customer_id", customer], ["DG:customer_id", customer],
  ["INSTPAY:pool_id", pool], ["INSTSETTLE:pool_id", pool],
  ["INSTCANCEL:refund_pool_id", pool], ["INVCANCEL:refund_pool_id", pool],
]);

export function fieldOptionRule(scope: string, key: string) {
  return fields.get(key) ?? scoped.get(scope + ":" + key);
}

export const OPTION_FIELD_TYPES = ["SELECT", "MULTI_SELECT"];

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
