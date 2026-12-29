import { DetailLoading } from "@/shared/ui/PageLoading";
import { useCallback, useState } from "react";
import { ActionChecks } from "./ActionChecks";
import { visibleNavigation } from "@/app/navigation";
import { usersApi } from "@/shared/api/org.api";
import type { ManagedUser } from "@/shared/api/types/org";
import { OWNER_SCOPE_LABEL, PERMISSION_LABEL } from "@/shared/lib/labels";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton, Select } from "@/shared/ui";
import { rolePages } from "../roles/rolePagePermissions";
import { reviewAccess } from "./reviewAccess";
import type { UserOptions } from "./useUserOptions";

type Loaded = NonNullable<UserOptions["loaded"]>;
const labels = (codes: string[]) => codes.map(code => PERMISSION_LABEL[code] ?? code).join("、");

export function UserAccessSimulation({ loaded }: { loaded: Loaded }) {
  const [id, setId] = useState<number>();
  const people = loaded.rows.filter(user => user.is_active);
  const target = people.find(user => user.id === id);
  return <details className="user-access-preview" aria-label="员工视角与权限检测">
    <summary>员工视角与权限检测</summary>
    <Select aria-label="选择预览员工" placeholder="选择预览员工" showSearch optionFilterProp="label" allowClear
      value={target?.id} onChange={setId}
      options={people.map(user => ({ value: user.id, label: `${user.display_name}（${user.username}）` }))} />
    {target && <AccessResult key={target.id} user={target} loaded={loaded} />}
  </details>;
}

function AccessResult({ user, loaded }: { user: ManagedUser; loaded: Loaded }) {
  const load = useCallback(() => usersApi.previewAccess(user.id), [user.id]);
  const { data, loading, error, reload } = useSettingsResource(load);
  const [compare, setCompare] = useState<string>();
  if (loading) return <DetailLoading compact message="正在核对工作室与角色授权…" />;
  if (error || !data) return <ErrorBanner error={error} onRetry={() => void reload()} />;
  if (data.revision !== user.revision) return <div role="alert">员工资料已变化，请刷新人员列表后重新检测。</div>;
  const can = (code: string) => data.permissions.includes(code);
  const role = { code: user.role, name: user.role, permissions: data.permissions, system: false };
  const { admin, effectiveScope, warnings } = reviewAccess(loaded, role, user.owner_scope,
    user.pool_ids ?? [], user.team_ids ?? [], true, false, data.same_team);
  const team = loaded.teamOptions.filter(item => user.team_ids?.includes(item.value)).map(item => item.label);
  const pools = loaded.poolOptions.filter(item => admin || user.pool_ids?.includes(item.value)).map(item => item.label);
  const scope = OWNER_SCOPE_LABEL[effectiveScope] ?? effectiveScope;
  const restricted = data.role_permissions.filter(code => !can(code));
  const baseline = (compare && loaded.roleByCode.get(compare)?.permissions) || data.role_permissions;
  const extra = data.permissions.filter(code => !baseline.includes(code));
  const missing = baseline.filter(code => !can(code));
  const menus = (mobile: boolean) => visibleNavigation(mobile, can).map(item => item.label).join("、");
  return <>
    <PermissionButton permission="user.manage" onClick={() => void reload()}>重新检测</PermissionButton>
    <div>PC 菜单 · {menus(false)}</div>
    <div>H5 菜单 · {menus(true)}（我的含设置{visibleNavigation(false, can).some(item => item.key === "operations") && "、经营中心"}）</div>
    <div>订单{can("order.read") ? scope : "无权查看"} · 客户{can("customer.read") ? scope : "无权查看"} · 工资{!can("payroll.read") ? "无权查看" : can("payroll.read.all") ? "全员" : "本人"}</div>
    <div>微信会话{!can("wechat.read") ? "无权查看" : admin || can("wechat.read.all") ? "工作室全部" : can("wechat.read.team") && team.length ? "本人及团队" : "仅本人"}</div>
    <div>业务工作室 · {data.team_id == null ? "未设置" : loaded.teamById.get(data.team_id)?.name ?? data.team_id}</div>
    <div>有效团队 · {team.join("、") || "未分配"}</div>
    <div>可用资金账户 · {data.same_team ? pools.join("、") || "无" : "请切换至员工所在工作室核对"}（仍需对应业务权限）</div>
    {restricted.length > 0 && <div>工作室限制 · {labels(restricted)}</div>}
    <ActionChecks can={can} pools={data.same_team ? pools.length : null} />
    {warnings.map(text => <div key={text}>{text}</div>)}
    <Select aria-label="对照角色" placeholder="按本人角色核对，可选其他角色对照" allowClear showSearch optionFilterProp="label"
      value={compare} onChange={setCompare} options={loaded.roles.filter(r => r.is_active !== false).map(r => ({ value: r.code, label: r.name }))} />
    <div role="status">生效 {data.permissions.length} 项 · 比对照多 {extra.length} 项 · 少 {missing.length} 项</div>
    {extra.length > 0 && <div>多出 · {labels(extra)}</div>}
    {missing.length > 0 && <div>缺少 · {labels(missing)}</div>}
    <div>以下按页面列出授权项。具体按钮还受数据归属、业务状态和账户限制。检测不读取员工业务记录。</div>
    {[...new Set(rolePages.map(page => page.menu))].map(menu => <details key={menu}>
      <summary>{menu} · 查看页面和操作</summary>
      {rolePages.filter(page => page.menu === menu).map(page => {
        const codes = [...new Set(Object.values(page.actions).flat())];
        const granted = codes.filter(can);
        const denied = codes.filter(code => !can(code));
        const pc = page.page.endsWith("微信同步") || page.page.startsWith("微博铺货");
        return <div key={page.page}><strong>{page.page}{pc && "（仅 PC）"}</strong>
          <div>已授权 · {labels(granted) || "无"}</div>
          {denied.length > 0 && <div>未授权 · {labels(denied)}</div>}
        </div>;
      })}
    </details>)}
  </>;
}
