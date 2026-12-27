import { Form } from "antd";
import { useCallback, useEffect } from "react";
import { teamsApi, usersApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { rolesApi } from "@/shared/api/roles.api";
import { useKeyedLatestRequest } from "@/shared/hooks/useLatestRequest";
import { useReferenceRefresh } from "@/shared/hooks/useReferenceRefresh";
import { OWNER_SCOPE_LABEL, USER_ROLE_LABEL } from "@/shared/lib/labels";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { useSession } from "@/shared/state/session";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { appMessage } from "@/shared/ui/appFeedback";

// 角色/数据范围词典不可用时回落的只读集合：保证默认 VIEWER / SELF 始终是带名称的 selected option，
// 避免出现"控件外游离文本"。来源与对应 *_LABEL 一致。
const USER_ROLE_FALLBACK = Object.entries(USER_ROLE_LABEL).map(([value, label]) => ({ value, label }));
const OWNER_SCOPE_FALLBACK = Object.entries(OWNER_SCOPE_LABEL).map(([value, label]) => ({ value, label }));

function indexFirst<T, K>(items: T[], keyOf: (item: T) => K) {
  const index = new Map<K, T>();
  for (const item of items) {
    const key = keyOf(item);
    if (!index.has(key)) index.set(key, item);
  }
  return index;
}

export function useUserOptions() {
  const { can, role } = useSession();
  const admin = role === "admin" || role === "custom_super_admin";
  const canCreate = can("user.manage");
  const builtinRoleOptions = useOptionSet("USER_ROLE") ?? USER_ROLE_FALLBACK;
  const scopeOptions = useOptionSet("OWNER_SCOPE") ?? OWNER_SCOPE_FALLBACK;
  const [form] = Form.useForm();
  const load = useCallback(async () => {
    const [rows, teams, pools, roles] = await Promise.all([usersApi.list(), admin ? teamsApi.list() : [], admin ? poolsApi.list() : [], canCreate ? rolesApi.list() : []]);
    // 随同一次加载更新索引和下拉选项，历史关联仍可查到停用项。
    return {
      rows, roles, teamCount: teams.length,
      teamById: indexFirst(teams, (team) => team.id),
      poolById: indexFirst(pools, (pool) => pool.id),
      roleByCode: indexFirst(roles, (role) => role.code),
      teamOptions: teams.filter((team) => team.is_active).map((team) => ({ value: team.id, label: team.name })),
      poolOptions: activePoolList(pools).map((pool) => ({ value: pool.id, label: pool.name })),
    };
  }, [admin, canCreate]);
  const handleLoadError = useCallback((cause: { message: string }) => {
    appMessage.error(cause.message);
  }, []);
  const { data: loaded, loading, error: loadError, reload } = useSettingsResource(load, { onError: handleLoadError });
  useReferenceRefresh("employees", reload, true);
  useReferenceRefresh("teams", reload);
  useReferenceRefresh("pools", reload);
  const optionsRequest = useKeyedLatestRequest<"teams" | "pools" | "roles">();
  const refreshOptions = async (resource: "teams" | "pools" | "roles") => {
    const request = optionsRequest.start(resource);
    try {
      if (resource === "teams") await teamsApi.list({ fresh: true });
      else if (resource === "pools") await poolsApi.list({ fresh: true });
      else await rolesApi.list();
      if (optionsRequest.isCurrent(resource, request)) await reload();
    } catch {
      if (optionsRequest.isCurrent(resource, request)) appMessage.warning("选项刷新失败，请稍后重试");
    }
  };
  const rows = loaded?.rows ?? [];
  const managedRoles = (loaded?.roles ?? []).filter(item => role === "custom_super_admin" || item.code !== "CUSTOM_SUPER_ADMIN" && !item.permissions?.some(code => code === "studio.invest" || code === "studio.withdraw"));
  const systemRoles = managedRoles.filter((role) => role.system);
  const roleOptions: { value: string; label: string; disabled?: boolean }[] = !admin || systemRoles.length > 0
    ? managedRoles.map((role) => ({ value: role.code, label: role.system && role.name === role.code ? USER_ROLE_LABEL[role.code] ?? role.name : role.name, disabled: role.is_active === false }))
    : [...builtinRoleOptions, ...managedRoles.filter((role) => !role.system).map((role) => ({ value: role.code, label: role.name, disabled: role.is_active === false }))];
  useEffect(() => {
    if (!loaded) return;
    const selected = form.getFieldValue("role");
    if (selected && !roleOptions.some((option) => option.value === selected && !option.disabled)) {
      form.setFieldValue("role", undefined);
    }
  }, [form, loaded, roleOptions]);
  return { can, role, admin, form, scopeOptions, roleOptions, refreshOptions, rows, loaded, loading, loadError, reload };
}

export type UserOptions = ReturnType<typeof useUserOptions>;
