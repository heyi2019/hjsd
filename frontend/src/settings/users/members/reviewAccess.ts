import type { ManagedRole } from "@/shared/api/roles.api";
import { missingDependencies } from "../shared/permissionDependencies";
import type { UserOptions } from "./useUserOptions";

const poolActions = ["order.event.post", "finance.order.event.post", "studio.create", "finance.transfer",
  "deposit.post", "deposit.release", "deposit.post.studio", "deposit.release.studio", "reconciliation.create", "installment.pay", "payroll.pay", "studio.invest", "studio.withdraw"];

export function reviewAccess(loaded: NonNullable<UserOptions["loaded"]>, role: ManagedRole,
  scope: string, pools: number[], teams: number[], active: boolean, preview: boolean, checkPools = true) {
  const code = role.code;
  const admin = code === "ADMIN" || code === "CUSTOM_SUPER_ADMIN";
  const has = (key: string) => role.permissions.includes(key);
  const team = teams.some(id => loaded.teamById.get(id)?.is_active);
  const effectiveScope = admin ? "ALL" : scope === "TEAM" && !team ? "SELF" : scope;
  const count = pools.filter(id => loaded.poolOptions.some(option => option.value === id)).length;
  const allChats = admin || has("wechat.read.all");
  const chats = allChats ? "工作室全部" : has("wechat.read.team") && team ? "本人和团队" : "本人";
  const warnings = missingDependencies(new Set(role.permissions));
  if (!active || role.is_active === false) warnings.push("账号或角色已停用，以下仅展示授权配置。");
  if (!admin && scope === "TEAM" && !team) warnings.push("未选择有效团队，团队数据范围仅覆盖本人。");
  if (has("wechat.read") && (preview || (effectiveScope !== "ALL" && allChats) || (effectiveScope === "SELF" && chats !== "本人"))) {
    const verb = has("wechat.export") ? "查看并导出" : "查看";
    warnings.push((effectiveScope === "SELF" && chats !== "本人" ? "本人范围仍可" : "可") + verb + chats + "微信会话。");
  } else if (!has("wechat.read") && ["wechat.export", "wechat.read.team", "wechat.read.all", "wechat.manage", "wechat.followup"].some(has)) {
    warnings.push("缺少查看微信聊天权限，微信范围及相关操作无法生效。");
  }
  if (checkPools && !admin && poolActions.some(has)) {
    if (!count) warnings.push((pools.length ? "没有可用资金账户" : "尚未分配资金账户") + "，无法办理需要资金账户的收支。");
    if (has("finance.transfer") && count < 2) warnings.push("内部划转需要两个可用资金账户。");
  }
  if (has("order.event.post") && !has("finance.detail.read")) warnings.push("已授权登记订单事件，未授权在订单资金明细中回看凭证。");
  if (has("installment.cancel") && !has("order.event.post") && !has("finance.order.event.post")) warnings.push("分期取消与退款缺少资金过账权限。");
  if (has("payroll.read.all") && !has("payroll.read")) warnings.push("查看全员工资还需要查看本人工资权限。");
  return { warnings, effectiveScope, count, admin };
}
