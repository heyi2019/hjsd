import { notices } from "./notificationPolicies";
import type { OptionItem } from "@/shared/api/types/common";

const labels: Record<string, string> = {
  inventory_cost_limit: "库存金额上限", inventory_hs_days: "回收库存天数", inventory_th_days: "提号库存天数",
  inventory_dg_days: "代挂库存天数", inventory_repeat_days: "库存重复提醒间隔", inventory_aging_days: "库存提醒天数",
  inventory_age_green_max: "绿色上限天数", inventory_age_yellow_max: "黄色上限天数",
  installment_due_days: "分期提前天数", deposit_overdue_days: "押金逾期天数", deposit_holding_days: "押金占用天数",
  audit_action_code: "显示动作编码", audit_entity_code: "显示对象类型编码", audit_auto_count: "显示自动已读条数",
  inbox_title: "消息标题", inbox_empty: "消息为空时", audit_title: "审计列表标题",
  auto_read_inventory: "库存出库自动已读", auto_read_installment: "分期结清自动已读", auto_read_deposit: "押金归零自动已读",
  inventory_owner_only: "库存仅入库操作人", installment_owner_only: "分期仅入库操作人", deposit_creator_only: "押金仅登记人",
  profit_start_date: "分润起算日期", profit_pending_enabled: "待配置分润提醒", profit_allocated_enabled: "已配置分润提醒",
  profit_modified_enabled: "已修改分润提醒", overdue_installments_enabled: "逾期提醒",
};
for (const [key, label] of Object.entries({ profit_pending: "待配置分润", profit_allocated: "已配置分润",
  profit_modified: "已修改分润", inventory: "库存", overdue: "逾期", due: "分期到期", deposit: "押金" })) {
  labels[key + "_latest_visible"] = label + "显示在最新消息";
  labels[key + "_latest_pinned"] = label + "置顶";
}

for (const [key, [label]] of Object.entries(notices)) labels["notify_" + key] = label + "通知规则";

export function reminderChanges(before: OptionItem[], after: OptionItem[]) {
  const old = new Map(before.map(item => [item.value, item.label]));
  const next = new Map(after.map(item => [item.value, item.label]));
  return [...new Set([...old.keys(), ...next.keys()])].filter(key => old.get(key) !== next.get(key)).map(key => {
    const show = (value?: string) => {
      if (key.startsWith("notify_") && value) {
        const descriptions: Record<string, string> = { showRead: "已读后展示", enabled: "启用", visible: "最新消息", pinned: "置顶", autoRead: "自动已读",
          audience: "接收范围", roles: "角色", users: "人员编号", repeat: "间隔天数", title: "标题", body: "正文" };
        const choices: Record<string, string> = { operator: "操作人", owner: "负责人或登记人", default: "业务默认", roles: "指定角色", users: "指定人员" };
        try {
          return Object.entries(JSON.parse(value)).map(([name, field]) => (descriptions[name] ?? name) + " " +
            (typeof field === "boolean" ? field ? "开启" : "关闭" : name === "audience" ? [field].flat().map(mode => choices[String(mode)]).join("、") : String(field))).join("，");
        } catch { return "历史配置"; }
      }
      if (/^(auto_read_|audit_(action_code|entity_code|auto_count)$)|(_enabled|_only|_latest_visible|_latest_pinned)$/.test(key)) {
        if (value === "1" || value === "0") return value === "1" ? "开启" : "关闭";
      }
      return value === "UNSET" && key === "inventory_aging_days" ? "关闭" : value ?? "未设置";
    };
    return { key, label: Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : key, before: show(old.get(key)), after: show(next.get(key)) };
  });
}
