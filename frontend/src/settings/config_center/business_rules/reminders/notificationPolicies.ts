export const noticeGroups = [
  { label: "售出消息", keys: ["profit_pending", "profit_allocated", "profit_modified", "profit_removed"] },
  { label: "库存消息", keys: ["inventory"] },
  { label: "合约消息", keys: ["due", "overdue", "followup", "missed"] },
  { label: "资金消息", keys: ["deposit", "proof"] },
] as const;
export type NoticeKey = typeof noticeGroups[number]["keys"][number];
export const notices: Record<NoticeKey, [string, string, string]> = {
  profit_pending: ["待配置", "售出待分润", "售出操作人"],
  profit_allocated: ["已配置", "首次保存分润", "分润人员"],
  profit_modified: ["已修改", "分润配置变更", "当前分润人员"],
  profit_removed: ["分润已取消", "取消全部或个人份额", "被移除人员"],
  inventory: ["库存超期", "超过库存预警天数", "可见库存的人员"],
  due: ["分期到期", "还款到期前", "可见合约的人员"],
  overdue: ["逾期提醒", "到期后仍未还清", "可见合约的人员"],
  followup: ["跟进提醒", "到达下次跟进时间", "跟进登记人"],
  missed: ["失约提醒", "超过承诺日仍欠款", "承诺登记人"],
  deposit: ["押金未退", "仍有在押余额", "可见押金的人员"],
  proof: ["凭证通知", "人工发起核实", "流水录入人"],
};
export type Audience = "default" | "roles" | "users" | "owner" | "operator";
export function audienceModes(value: Audience | Audience[] = "default"): Audience[] {
  return Array.isArray(value) ? value : [value];
}
export type NoticePolicy = {
  showRead?: boolean; enabled?: boolean; visible?: boolean; pinned?: boolean; autoRead?: boolean;
  audience?: Audience | Audience[];
  roles?: string[]; users?: number[]; repeat?: number; title?: string; body?: string;
};
export type Policies = Partial<Record<NoticeKey, NoticePolicy>>;
export const repeatable = new Set<NoticeKey>(["inventory", "profit_pending", "overdue", "due", "followup", "missed", "deposit"]);
export const supportsOwner = new Set<NoticeKey>(["inventory", "profit_pending", "due", "overdue", "deposit"]);
export const variables = /\{(编号|标题|原文|日期)\}/g;

export function policyError(key: NoticeKey, value: NoticePolicy) {
  const fail = (message: string) => notices[key][0] + "：" + message;
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("规则格式无效");
  for (const [name, field] of Object.entries(value)) {
    if (name === "showRead" || (name === "enabled" && !["profit_pending", "profit_allocated", "profit_modified", "overdue"].includes(key))
      || (["visible", "pinned"].includes(name) && ["profit_removed", "followup", "missed", "proof"].includes(key)) || (key === "profit_pending" && name === "autoRead")) {
      if (typeof field !== "boolean") return fail("开关无效");
    } else if (name === "title" || name === "body") {
      if (typeof field !== "string" || field.length > (name === "title" ? 64 : 400) || /[{}]/.test(field.replace(variables, ""))
        || /\p{C}/u.test(field) || (field && !field.trim())) return fail("模板仅支持 {编号}、{标题}、{原文}、{日期}");
    } else if (name === "repeat") {
      if (key === "inventory" || !repeatable.has(key) || !Number.isInteger(field) || Number(field) < 0 || Number(field) > 365) return fail("间隔须为 1 至 365 天");
    } else if (name === "audience") {
      const modes = audienceModes(value.audience);
      if (!modes.length || new Set(modes).size !== modes.length || modes.some(mode =>
        !["default", "users", "roles"].includes(mode) && !(mode === "operator" && ["inventory", "due", "overdue"].includes(key))
        && !(mode === "owner" && supportsOwner.has(key)))) return fail("请选择有效的接收范围");
    } else if (name === "roles" || name === "users") {
      if (!Array.isArray(field) || field.length > 100 || field.some(item => name === "roles"
        ? typeof item !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(item)
        : typeof item !== "number" || !Number.isInteger(item) || item <= 0 || item > 2147483647)) return fail("接收名单无效");
    } else return fail("未知配置");
  }
  for (const mode of audienceModes(value.audience)) {
    if ((mode === "users" || mode === "roles") && !value[mode]?.length) return fail("请选择接收人员或角色");
  }
}

export function readPolicies(values: Map<string, string>): Policies {
  const policies: Policies = {};
  for (const key of Object.keys(notices) as NoticeKey[]) {
    const raw = values.get("notify_" + key);
    if (raw == null) continue;
    const policy = JSON.parse(raw);
    const error = policyError(key, policy);
    if (error) throw new Error(error);
    policies[key] = policy;
  }
  return policies;
}
