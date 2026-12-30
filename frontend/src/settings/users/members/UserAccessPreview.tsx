import { reviewAccess } from "./reviewAccess";
import { Form } from "antd";
import { OWNER_SCOPE_LABEL, PERMISSION_LABEL } from "@/shared/lib/labels";
import { groupPermissions } from "../../shared/permissionGroups";
import type { UserOptions } from "./useUserOptions";

export function UserAccessPreview({ loaded, active = true }: Pick<UserOptions, "loaded"> & { active?: boolean }) {
  const form = Form.useFormInstance();
  const code = Form.useWatch("role") ?? form.getFieldValue("role");
  const scope = Form.useWatch("owner_scope") ?? form.getFieldValue("owner_scope") ?? "SELF";
  const pools: number[] = Form.useWatch("pool_ids") ?? form.getFieldValue("pool_ids") ?? [];
  const teams: number[] = Form.useWatch("team_ids") ?? form.getFieldValue("team_ids") ?? [];
  const role = loaded?.roleByCode.get(code);
  if (!loaded || !code) return null;
  if (!role?.permissions) return <div className="user-access-preview">当前角色权限无法预览，请核对角色配置。</div>;
  const { warnings, effectiveScope, count, admin } = reviewAccess(loaded, role, scope, pools, teams, active, true);
  return <section className="user-access-preview" aria-label="权限预览">
    <strong>权限预览 · {role.name}</strong>
    <div aria-live="polite">
      <div>业务数据为{OWNER_SCOPE_LABEL[effectiveScope] ?? effectiveScope} · 可用资金账户{admin ? "全部" : count + " 个"}</div>
      {!admin && <div>可用账户 · {loaded.poolOptions.filter(item => pools.includes(item.value)).map(item => item.label).join("、") || "无"}</div>}
      <div>有效团队 · {loaded.teamOptions.filter(item => teams.includes(item.value)).map(item => item.label).join("、") || "无"}</div>
      <div>工作室手工收支{!role.permissions.includes("studio.create") ? "未授权" : admin || count ? "可登记" : "已授权，缺少可用账户"}</div>
      {warnings.map(message => <div key={message}>{message}</div>)}
    </div>
    <details key={code}>
      <summary>查看角色权限（{role.permissions.length} 项）</summary>
      {groupPermissions(role.permissions).filter(group => group.codes.length).map(group =>
        <div key={group.name}><strong>{group.name}</strong>　{group.codes.map(key => PERMISSION_LABEL[key] ?? key).join("、")}</div>)}
    </details>
  </section>;
}
