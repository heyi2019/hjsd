import { Form } from "antd";
import { OWNER_SCOPE_LABEL, PERMISSION_LABEL } from "@/shared/lib/labels";
import { groupPermissions } from "../../shared/permissionGroups";
import type { UserOptions } from "./useUserOptions";

const poolActions = ["order.event.post", "finance.order.event.post", "studio.create", "finance.transfer",
  "deposit.post", "deposit.release", "reconciliation.create", "installment.pay", "payroll.pay", "studio.invest", "studio.withdraw"];

export function UserAccessPreview({ loaded, active = true }: Pick<UserOptions, "loaded"> & { active?: boolean }) {
  const code = Form.useWatch("role");
  const scope = Form.useWatch("owner_scope") ?? "SELF";
  const pools: number[] = Form.useWatch("pool_ids") ?? [];
  const teams: number[] = Form.useWatch("team_ids") ?? [];
  const role = loaded?.roleByCode.get(code);
  if (!loaded || !code) return null;
  if (!role?.permissions) return <div className="user-access-preview">当前角色权限无法预览，请核对角色配置。</div>;
  const admin = code === "ADMIN" || code === "CUSTOM_SUPER_ADMIN";
  const has = (key: string) => role.permissions.includes(key);
  const team = teams.some(id => loaded.teamById.get(id)?.is_active);
  const effectiveScope = admin ? "ALL" : scope === "TEAM" && !team ? "SELF" : scope;
  const count = pools.filter(id => loaded.poolOptions.some(option => option.value === id)).length;
  const allChats = admin || has("wechat.read.all");
  const chats = allChats ? "工作室全部" : has("wechat.read.team") && team ? "本人和团队" : "本人";
  const warnings: string[] = [];
  if (!active || role.is_active === false) warnings.push("账号或角色已停用，以下仅展示授权配置。");
  if (!admin && scope === "TEAM" && !team) warnings.push("未选择有效团队，团队数据范围仅覆盖本人。");
  if (has("wechat.read")) {
    const verb = has("wechat.export") ? "查看并导出" : "查看";
    warnings.push((effectiveScope === "SELF" && chats !== "本人" ? "本人范围仍可" : "可") + verb + chats + "微信会话。");
  } else if (["wechat.export", "wechat.read.team", "wechat.read.all", "wechat.manage", "wechat.followup"].some(has)) {
    warnings.push("缺少查看微信聊天权限，微信范围及相关操作无法生效。");
  }
  if (!admin && poolActions.some(has)) {
    if (!count) warnings.push((pools.length ? "没有可用资金账户" : "尚未分配资金账户") + "，无法办理需要资金账户的收支。");
    if (has("finance.transfer") && count < 2) warnings.push("内部划转需要两个可用资金账户。");
  }
  return <section className="user-access-preview" aria-label="权限预览">
    <strong>权限预览 · {role.name}</strong>
    <div aria-live="polite">
      <div>业务数据为{OWNER_SCOPE_LABEL[effectiveScope] ?? effectiveScope} · 可用资金账户{admin ? "全部" : count + " 个"}</div>
      <div>工作室手工收支{!has("studio.create") ? "未授权" : admin || count ? "可登记" : "已授权，缺少可用账户"}</div>
      {warnings.map(message => <div key={message}>{message}</div>)}
    </div>
    <details key={code}>
      <summary>查看角色权限（{role.permissions.length} 项）</summary>
      {groupPermissions(role.permissions).filter(group => group.codes.length).map(group =>
        <div key={group.name}><strong>{group.name}</strong>　{group.codes.map(key => PERMISSION_LABEL[key] ?? key).join("、")}</div>)}
    </details>
  </section>;
}
