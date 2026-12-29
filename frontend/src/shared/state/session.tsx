import { loadTeamScope, resetTeamScope, resolveTeamScope } from "../api/teamSelection";
import { USER_ROLE_LABEL } from "../lib/labels";
/** 权限点：以后端 `core/security.py` 的 `PERM_*` 为唯一来源。
 * 前端只用它控制按钮显隐；后端仍会二次鉴权，隐藏菜单不构成权限控制。 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createReferenceRecovery } from "../reload/connectionRecovery";
import type { ReactNode } from "react";
import { ACCESS_TOKEN_KEY, captureApiSession, clearApiCache, changePassword as changePasswordApi, changeUsername as changeUsernameApi, currentDevUser, currentUser as currentUserApi, login as loginApi, logout as logoutApi, setDevUser as persistDevUser } from "../api/client";

export const ALL_PERMISSIONS = [
  "order.read",
  "inventory.read",
  "installment.read",
  "order.export",
  "inventory.export",
  "inventory.sale",
  "inventory.cancel",
  "installment.cancel",
  "lead.read",
  "deposit.post.studio",
  "deposit.update.studio",
  "deposit.release.studio",
  "deposit.loss.studio",
  "deposit.link.studio",
  "weibo.collect",
  "weibo.edit",
  "weibo.publish",
  "weibo.settings",
  "report.pnl.read",
  "report.pnl.export",
  "report.profit.read",
  "report.profit.export",
  "report.performance.read",
  "report.performance.export",
  "option-set.ai",
  "option-set.customer",
  "option-set.studio",
  "option-set.reminders",
  "role.create",
  "role.status",
  "role.delete",
  "installment.recover",
  "installment.default",
  "installment.waive",
  "installment.extend",
  "installment.pay",
  "installment.settle",
  "wechat.read.team",
  "wechat.read.all",
  "finance.overview.read",
  "cashflow.read",
  "cashflow.read.studio",
  "deposit.read",
  "deposit.read.studio",
  "rebate.read",
  "studio.read",
  "reconciliation.read",
  "finance.detail.read",
  "finance.center",
  "policy.read",
  "policy.start-date",
  "schedule.manage",
  "artwork.use",
  "artwork.value.manage",
  "artwork.configure",
  "artwork.usage.read",
  "wechat.read",
  "wechat.manage",
  "wechat.followup",
  "wechat.export",
  "customer.read",
  "customer.export",
  "customer.create",
  "customer.update",
  "customer.contact.write",
  "customer.merge",
  "counterparty.read",
  "counterparty.manage",
  "order.create",
  "order.update",
  "order.event.post",
  "order.sale",
  "order.cancel",
  "order.allocation.read",
  "order.allocation.manage",
  "finance.read",
  "cashflow.export",
  "installment.export",
  "deposit.post",
  "investment.read",
  "studio.invest",
  "studio.withdraw",
  "studio.create",
  "studio.update",
  "studio.delete",
  "deposit.update",
  "deposit.release",
  "deposit.loss",
  "reconciliation.create",
  "reconciliation.resolve",
  "reconciliation.calibrate",
  "reconciliation.correct",
  "finance.transfer",
  "finance.order.event.post",
  "policy.manage",
  "field-definition.manage",
  "audit.read",
  "pool.manage",
  "order-type.manage",
  "option-set.manage",
  "report.read",
  "report.export",
  "role.manage",
  "team.create",
  "team.status",
  "user.status",
  "user.manage",
  "payroll.read",
  "payroll.read.all",
  "payroll.manage",
  "payroll.confirm",
  "payroll.pay",
  "counterparty.create",
  "counterparty.update",
  "counterparty.merge",
  "lead.create",
  "lead.update",
  "lead.close",
  "lead.convert",
  "dictionary.update",
  "list-column.create",
  "list-column.source",
  "order.import",
  "order.import.edit",
  "order.import.revert",
  "user.update",
  "user.reset-password",
  "notification.read",
  "notification.profit",
  "ai-finder.use",
  "weibo.use",
  "account.self",
  "release.read",
  "order.link.customer",
  "order.link.counterparty",
  "deposit.link",
] as const;

export type Permission = (typeof ALL_PERMISSIONS)[number];

/** 角色 → 权限点。导出仅供测试与权限矩阵校验使用；运行时请走 useSession().can。 */
export const ROLE_PERMISSIONS: Record<string, Permission[]> = {
  custom_super_admin: [...ALL_PERMISSIONS],
  admin: ALL_PERMISSIONS.filter(code => code !== "studio.invest" && code !== "studio.withdraw"),
  operator: [
    "order.read", "inventory.read", "installment.read", "order.export", "inventory.export", "inventory.sale", "inventory.cancel", "installment.cancel", "wechat.read.all", "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center",
    "lead.create", "lead.update", "lead.close", "lead.convert", "order.import", "order.import.edit", "order.import.revert", "notification.read", "notification.profit", "ai-finder.use", "account.self", "release.read", "order.link.customer", "order.link.counterparty",

    "wechat.read", "wechat.manage", "wechat.followup", "wechat.export",
    "customer.read",
    "customer.export",
    "customer.create",
    "customer.update",
    "customer.contact.write",
    "counterparty.read",
    "order.create",
    "order.update",
    "order.event.post",
    "order.sale",
    "order.cancel",
    "order.allocation.read",
    "finance.read",
    "cashflow.export",
    "installment.export",
    "report.read",
    "report.export",
    "installment.recover",
    "installment.default",
    "installment.waive",
    "installment.extend",
    "installment.pay",
    "installment.settle",
    "lead.read", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
  finance: [
    "order.read", "inventory.read", "installment.read", "order.export", "inventory.export", "installment.cancel", "wechat.read.all", "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center",
    "notification.read", "notification.profit", "account.self", "release.read", "deposit.link",

    "wechat.read", "wechat.export",
    "finance.read",
    "cashflow.export",
    "installment.export",
    "deposit.post",
    "studio.create",
    "studio.update",
    "studio.delete",
    "deposit.update",
    "deposit.release",
    "deposit.loss",
    "reconciliation.create",
    "reconciliation.resolve",
    "reconciliation.calibrate",
    "reconciliation.correct",
    "finance.transfer",
    "finance.order.event.post",
    "order.sale",
    "order.cancel",
    "customer.read",
    "customer.export",
    "counterparty.read",
    "audit.read",
    "report.read",
    "report.export",
    "installment.pay",
    "installment.settle",
    "lead.read", "deposit.post.studio", "deposit.update.studio", "deposit.release.studio", "deposit.loss.studio", "deposit.link.studio", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
  auditor: [
    "order.read", "inventory.read", "installment.read", "order.export", "inventory.export", "wechat.read.all", "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center", "policy.read", "policy.start-date",
    "notification.read", "notification.profit", "account.self", "release.read",

    "wechat.read", "wechat.export",
    "finance.read",
    "cashflow.export",
    "installment.export",
    "customer.read",
    "customer.export",
    "counterparty.read",
    "policy.manage",
    "audit.read",
    "report.read",
    "report.export",
    "lead.read", "report.pnl.read", "report.pnl.export", "report.profit.read", "report.profit.export", "report.performance.read", "report.performance.export",
  ],
  viewer: [
    "order.read", "inventory.read", "installment.read", "wechat.read.all", "finance.overview.read", "cashflow.read", "cashflow.read.studio", "deposit.read", "deposit.read.studio", "rebate.read", "studio.read", "reconciliation.read", "finance.detail.read", "finance.center",
    "notification.read", "notification.profit", "account.self", "release.read",
    "wechat.read", "wechat.export", "finance.read", "report.read", "cashflow.export", "installment.export",
    "report.pnl.read", "report.profit.read", "report.performance.read",
  ],
  // 普通员工保留业务录入及原有数据导出能力，不含资金、报表查看及管理权限。
  employee: [
    "order.read", "inventory.read", "installment.read", "wechat.read.all", "cashflow.read", "deposit.read", "rebate.read",
    "order.import", "order.import.edit", "order.import.revert", "notification.read", "notification.profit", "ai-finder.use", "account.self", "release.read",
    "wechat.read", "wechat.manage", "wechat.followup", "wechat.export", "order.create", "order.allocation.read", "customer.read", "counterparty.read", "cashflow.export", "installment.export",
    "lead.read",
  ],
};

function devRole(username: string) {
  return username === "admin" ? "custom_super_admin" : username;
}

export const DEV_ROLES: { value: string; label: string }[] = [
  { value: "admin", label: USER_ROLE_LABEL.ADMIN },
  { value: "custom_super_admin", label: USER_ROLE_LABEL.CUSTOM_SUPER_ADMIN },
  { value: "operator", label: "业务经办人" },
  { value: "finance", label: "财务" },
  { value: "auditor", label: "业务审核人" },
  { value: "viewer", label: "经营查看人" },
  { value: "employee", label: "普通员工" },
];

interface SessionValue {
  /**
   * 系统角色（小写，如 admin / operator / finance），仅用于权限点映射。
   * 与「用户」是两回事：用户是 users 表里的人（id / username / display_name），
   * 角色是 users.role 这一列。需要按人匹配时用 username 或 /auth/me 的 id，勿用本字段。
   */
  role: string;
  roleName: string | null;
  /** 当前登录人的用户名（users.username）。与 role 分开保存，避免「拿角色当人比」。 */
  username: string;
  employeeCode: string | null;
  displayName: string | null;
  teamIds: number[];
  teamScope?: ReturnType<typeof loadTeamScope>;
  ownerScope: "SELF" | "TEAM" | "ALL";
  /** 开发态请求以 X-Dev-User 识别，资料同步返回的用户名可能不同。 */
  dataOwnerKey: string;
  permissions: Set<string>;
  /** 直达写操作前等待首个角色权限快照。 */
  permissionsReady: boolean;
  can: (code: string) => boolean;
  switchUser: (user: string) => void;
  authenticated: boolean;
  login: (username: string, password: string) => Promise<void>;
  mustChangePassword: boolean;
  sessionError: string | null;
  changeUsername: (username: string, currentPassword: string) => Promise<void>;
  changePassword: (oldPassword: string, newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
}

export const SessionContext = createContext<SessionValue | null>(null);

function accessKey(username: string, role: string, scope: string, teams: number[], pools: number[], permissions?: string[] | null) {
  return JSON.stringify([username, role, scope, [...teams].sort(), [...pools].sort(), [...(permissions ?? ROLE_PERMISSIONS[role] ?? [])].sort()]);
}

// 轮询返回的是新数组。内容和顺序未变时保留引用，避免通知所有会话消费者。
function retainList<T extends string | number>(previous: T[], next: T[]) {
  return previous.length === next.length && previous.every((item, index) => item === next[index])
    ? previous : next;
}

// 在 React 初始化期间发起同一次身份读取，不缓存权限，也不跨账号复用。
export function prepareInitialProfile() {
  if (!import.meta.env.DEV && !localStorage.getItem(ACCESS_TOKEN_KEY)) return;
  const current = captureApiSession();
  let pending: ReturnType<typeof currentUserApi> | undefined = currentUserApi();
  // 组件挂载前请求就可能失败。错误仍交给下方的会话恢复流程。
  void pending.catch(() => undefined);
  return () => {
    const request = pending;
    pending = undefined;
    return current() ? request : undefined;
  };
}

export function SessionProvider({
  children,
  initialProfile,
  syncDevUser = true,
}: {
  children: ReactNode;
  initialProfile?: ReturnType<typeof prepareInitialProfile>;
  /** 组件测试默认关闭后端同步；生产开发页保持真实用户同步。 */
  syncDevUser?: boolean;
}) {
  // role 与 username 分开存：dev 态直接拿 dev 身份兜底（此时两者同为 dev 用户名，
  // 与 X-Dev-User 直通口径一致）；有 token 时由 /auth/me 分别回填真实角色与用户名。
  const [role, setRole] = useState<string>(() => import.meta.env.DEV ? devRole(currentDevUser()) : "");
  const [roleName, setRoleName] = useState<string | null>(null);
  const [serverPermissions, setServerPermissions] = useState<string[] | null>(null);
  const [username, setUsername] = useState<string>(() => import.meta.env.DEV ? currentDevUser() : "");
  const [employeeCode, setEmployeeCode] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState<string | null>(null);
  const [teamScope, setTeamScope] = useState<ReturnType<typeof loadTeamScope>>();
  const [poolIds, setPoolIds] = useState<number[]>([]);
  const [teamIds, setTeamIds] = useState<number[]>([]);
  const [ownerScope, setOwnerScope] = useState<"SELF" | "TEAM" | "ALL">(() => import.meta.env.DEV && currentDevUser() === "admin" ? "ALL" : "SELF");
  // DEV 态始终视为已登录，使用 X-Dev-User 直通，不受残留生产 token 或首次改密状态影响。
  const [authenticated, setAuthenticated] = useState<boolean>(() => import.meta.env.DEV || Boolean(localStorage.getItem(ACCESS_TOKEN_KEY)));
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [accessRevision, setAccessRevision] = useState(0);
  const currentAccess = useMemo(
    () => accessKey(username, role, ownerScope, teamIds, poolIds, serverPermissions),
    [username, role, ownerScope, teamIds, poolIds, serverPermissions],
  );
  const firstProfile = useRef(initialProfile);
  const sessionGeneration = useRef(0);
  const userRefreshVersion = useRef(0);
  const syncDevProfile = import.meta.env.DEV && syncDevUser && authenticated;
  useEffect(() => {
    let active = true;
    const generation = sessionGeneration.current;
    const isDev = import.meta.env.DEV;
    const token = localStorage.getItem(ACCESS_TOKEN_KEY);
    if (isDev) localStorage.removeItem(ACCESS_TOKEN_KEY);
    // 开发态也要从后端同步当前用户：X-Dev-User 是角色别名，不能直接拿来匹配
    // users.username，否则负责人控件无法默认选中真实操作对象。组件测试可显式关闭，
    // 避免纯组件用例依赖本地后端。
    if (isDev && !syncDevProfile) return;
    if (!isDev && (!authenticated || !token)) return;
    const recovery = createReferenceRecovery();
    const refreshVersion = ++userRefreshVersion.current;
    const isCurrent = () => active && generation === sessionGeneration.current
      && refreshVersion === userRefreshVersion.current && (isDev || localStorage.getItem(ACCESS_TOKEN_KEY) === token);
    const loadProfile = async () => {
      if (!isCurrent()) return;
      recovery.beginRead();
      try {
        const initial = firstProfile.current;
        firstProfile.current = undefined;
        const current = await (initial?.() ?? currentUserApi());
        if (!isCurrent()) return;
        setSessionError(null);
        setRole(current.role.toLowerCase());
        setRoleName(current.role_name ?? null);
        setServerPermissions(current.permissions ?? (isDev ? ROLE_PERMISSIONS[current.role.toLowerCase()] ?? [] : null));
        setUsername(current.username);
        setEmployeeCode(current.employee_code ?? null);
        setDisplayName(current.display_name ?? null);
        setTeamScope(loadTeamScope(current));
        setTeamIds(current.team_ids ?? []);
        setPoolIds(current.pool_ids ?? []);
        setOwnerScope(current.owner_scope ?? (current.role.toLowerCase() === "admin" ? "ALL" : "SELF"));
        if (!isDev) setMustChangePassword(Boolean(current.must_change_password));
      } catch (error) {
        // 只恢复当前会话的读取。401 仍由客户端统一失效通知处理。
        if (isCurrent()) {
          setSessionError("无法读取当前账号权限，请重试。");
          recovery.wait(error, loadProfile);
        }
      }
    };
    void loadProfile();
    return () => { active = false; recovery.cancel(); };
  }, [syncDevProfile, import.meta.env.DEV ? role : null, authenticated]);
  const endSession = useCallback((message: string | null) => {
    sessionGeneration.current += 1;
    setAuthenticated(false);
    setRole("");
    setRoleName(null);
    setServerPermissions([]);
    setUsername("");
    setEmployeeCode(null);
    setDisplayName(null);
    resetTeamScope();
    setTeamScope(undefined);
    setTeamIds([]);
    setPoolIds([]);
    setOwnerScope("SELF");
    setMustChangePassword(false);
    setSessionError(message);
  }, []);
  // 在首帧前接管失效事件，避免早发的身份请求返回 401 时错过退出通知。
  useLayoutEffect(() => {
    if (firstProfile.current && !import.meta.env.DEV && !localStorage.getItem(ACCESS_TOKEN_KEY)) {
      firstProfile.current = undefined;
      if (authenticated) endSession("登录已失效，请重新登录");
    }
    const onExpired = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      endSession(message || "登录已失效，请重新登录");
    };
    // 其他标签页可能已换号，只结束本页会话，不能撤销新账号的凭据。
    const onStorage = (event: StorageEvent) => {
      if (import.meta.env.DEV || !authenticated || event.storageArea !== localStorage) return;
      if (event.key !== null && event.key !== ACCESS_TOKEN_KEY) return;
      if (localStorage.getItem(ACCESS_TOKEN_KEY) !== event.newValue) return;
      endSession("其他页面的登录状态已变更，请重新登录");
    };
    window.addEventListener("erp:session-expired", onExpired);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("erp:session-expired", onExpired);
      window.removeEventListener("storage", onStorage);
    };
  }, [authenticated, endSession]);
  useEffect(() => {
    if (!authenticated || import.meta.env.DEV || !syncDevUser) return;
    let active = true;
    const recovery = createReferenceRecovery();
    const refresh = async () => {
      recovery.beginRead();
      const generation = sessionGeneration.current;
      const version = ++userRefreshVersion.current;
      const token = localStorage.getItem(ACCESS_TOKEN_KEY);
      if (!token) return;
      const isCurrent = () => active && generation === sessionGeneration.current
        && version === userRefreshVersion.current && localStorage.getItem(ACCESS_TOKEN_KEY) === token;
      try {
        const current = await currentUserApi();
        if (!isCurrent()) return;
        recovery.reset();
        const nextTeam = resolveTeamScope(current);
        if (nextTeam.selected?.id !== teamScope?.selected?.id) {
          clearApiCache();
          window.location.reload();
          return;
        }
        loadTeamScope(current);
        setTeamScope(previous => JSON.stringify(previous) === JSON.stringify(nextTeam) ? previous : nextTeam);
        const nextRole = current.role.toLowerCase();
        const nextScope = current.owner_scope ?? (nextRole === "admin" ? "ALL" : "SELF");
        // 同一令牌的授权也会变化。清掉旧请求和常驻页面，避免继续显示原范围的数据。
        if (currentAccess !== accessKey(current.username, nextRole, nextScope, current.team_ids ?? [], current.pool_ids ?? [], current.permissions)) {
          clearApiCache();
          setAccessRevision((revision) => revision + 1);
        }
        setRole(nextRole);
        setRoleName(current.role_name ?? null);
        const permissions = current.permissions ?? null;
        setServerPermissions(previous => previous && permissions ? retainList(previous, permissions) : permissions);
        setUsername(current.username);
        setEmployeeCode(current.employee_code ?? null);
        setDisplayName(current.display_name ?? null);
        setTeamIds(previous => retainList(previous, current.team_ids ?? []));
        setPoolIds(previous => retainList(previous, current.pool_ids ?? []));
        setOwnerScope(nextScope);
        setMustChangePassword(Boolean(current.must_change_password));
      } catch (error) {
        if (isCurrent()) recovery.wait(error, () => { if (isCurrent()) void refresh(); });
      }
    };
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") void refresh(); }, 60_000);
    return () => { active = false; recovery.cancel(); window.removeEventListener("focus", onFocus); window.clearInterval(timer); };
  }, [authenticated, syncDevUser, currentAccess, teamScope]);
  const switchUser = useCallback((next: string) => {
    sessionGeneration.current += 1;
    persistDevUser(next);
    setRole(devRole(next));
    setRoleName(null);
    setServerPermissions(null);
    setUsername(next);
    setEmployeeCode(null);
    setDisplayName(null);
    resetTeamScope();
    setTeamScope(undefined);
    setTeamIds([]);
    setPoolIds([]);
    setOwnerScope(next === "admin" ? "ALL" : "SELF");
  }, []);
  const login = useCallback(async (account: string, password: string) => {
    const generation = ++sessionGeneration.current;
    setSessionError(null);
    if (import.meta.env.DEV && account.trim().toLowerCase() === "admin" && !password) {
      persistDevUser("admin");
      setRole(devRole("admin"));
      setRoleName(null);
      setServerPermissions(null);
      setUsername("admin");
      setEmployeeCode(null);
      setDisplayName(null);
      resetTeamScope();
      setTeamScope(undefined);
      setTeamIds([]);
      setPoolIds([]);
      setOwnerScope("ALL");
      setMustChangePassword(false);
      setAuthenticated(true);
      return;
    }
    const loggedIn = await loginApi(account, password);
    if (generation !== sessionGeneration.current) return;
    setRole(loggedIn.role.toLowerCase());
    setRoleName(loggedIn.role_name ?? null);
    setServerPermissions(loggedIn.permissions ?? null);
    // 用户名必须单独存：角色来自 users.role，用户名来自 users.username，二者不可互相代替。
    setUsername(loggedIn.username);
    setEmployeeCode(loggedIn.employee_code ?? null);
    setDisplayName(loggedIn.display_name ?? null);
    resetTeamScope();
    setTeamScope(loadTeamScope(loggedIn));
    setTeamIds(loggedIn.team_ids ?? []);
    setPoolIds(loggedIn.pool_ids ?? []);
    setOwnerScope(loggedIn.owner_scope ?? (loggedIn.role.toLowerCase() === "admin" ? "ALL" : "SELF"));
    setMustChangePassword(Boolean(loggedIn.must_change_password));
    setAuthenticated(true);
  }, []);
  const changeUsername = useCallback(async (nextUsername: string, currentPassword: string) => {
    const generation = sessionGeneration.current;
    const updated = await changeUsernameApi(nextUsername, currentPassword);
    if (generation !== sessionGeneration.current) return;
    userRefreshVersion.current += 1;
    setUsername(updated.username);
    setEmployeeCode(updated.employee_code ?? null);
    setDisplayName(updated.display_name ?? null);
    setTeamIds(updated.team_ids ?? []);
    setPoolIds(updated.pool_ids ?? []);
  }, []);
  const changePassword = useCallback(async (oldPassword: string, newPassword: string) => {
    const generation = sessionGeneration.current;
    await changePasswordApi(oldPassword, newPassword);
    if (generation === sessionGeneration.current) setMustChangePassword(false);
  }, []);
  const logout = useCallback(async () => {
    endSession(null);
    // 后端 /auth/logout 失败也必须退出本地会话：否则「退出登录」点了没反应，
    // 用户以为已退出却仍停留在已登录界面。
    try {
      await logoutApi();
    } catch {
      // 退出是本地会话的终止动作，不应被后端不可达阻断或产生未处理拒绝。
      // 服务端若可达会撤销旧 token；本地已立即结束该会话。
    }
  }, [endSession]);
  const value = useMemo<SessionValue>(() => {
    // /auth/me 返回前，开发身份和本地令牌都不能用于推断当前人的可用入口。
    const permissionsReady = !authenticated || serverPermissions !== null
      || (import.meta.env.DEV ? !syncDevProfile : Boolean(role));
    const permissions = new Set<string>(permissionsReady ? serverPermissions ?? ROLE_PERMISSIONS[role] ?? [] : []);
    const identity = import.meta.env.DEV ? currentDevUser() : username;
    const dataOwnerKey = teamScope?.selected ? identity + "/team/" + teamScope.selected.id : identity;
    return { role, roleName, username, employeeCode, displayName, teamIds, teamScope, ownerScope, dataOwnerKey, permissions, permissionsReady, can: (code: string) => permissions.has(code), switchUser, authenticated, mustChangePassword, sessionError, changeUsername, changePassword, login, logout };
  }, [role, roleName, serverPermissions, syncDevProfile, username, employeeCode, displayName, teamIds, teamScope, ownerScope, switchUser, authenticated, mustChangePassword, sessionError, changeUsername, changePassword, login, logout]);
  return <SessionContext.Provider key={accessRevision} value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession 必须在 SessionProvider 内使用");
  return ctx;
}
