import { AppFeedbackBridge } from "@/shared/ui/appFeedback";
import { TeamSwitcher } from "@/shared/ui/TeamSwitcher";
import { AdminButton, PermissionButton } from "@/shared/ui/PermissionButton";
import { App } from "antd";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import * as client from "@/shared/api/client";
import { ACCESS_TOKEN_KEY, DEV_USER_KEY } from "@/shared/api/client";
import { requestTeamId, resetTeamScope } from "@/shared/api/teamSelection";
import { prepareInitialProfile } from "@/shared/state/initialProfile";
import { SessionProvider, ALL_PERMISSIONS, ROLE_PERMISSIONS, useSession } from "@/shared/state/session";
import { MyPage } from "@h5/app/MyPage";
import h5Version from "@h5/VERSION?raw";
import { MemoryRouter } from "react-router-dom";

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  login: vi.fn(),
  clearApiCache: vi.fn(),
  currentUser: vi.fn(),
}));

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  // mock 调用记录会跨用例累积；不清空则「不调用真实登录接口」这类断言会被前序用例污染。
  vi.clearAllMocks();
  vi.mocked(client.currentUser).mockRejectedValue(new Error("backend unavailable"));
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

/** 探针组件：把 session 暴露成可断言的文本，避免在测试里重复写 Context 样板。 */
function Probe() {
  const { role, username, employeeCode, ownerScope, permissions, can, switchUser, authenticated, mustChangePassword, login, sessionError } = useSession();
  return (
    <div>
      <span data-testid="role">{role}</span>
      <span data-testid="username">{username}</span>
      <span data-testid="employee-code">{employeeCode}</span>
      <span data-testid="owner-scope">{ownerScope}</span>
      <span data-testid="perm-count">{permissions.size}</span>
      <span data-testid="perm-list">{JSON.stringify([...permissions].sort())}</span>
      <span data-testid="can-create">{String(can("order.create"))}</span>
      <span data-testid="can-update">{String(can("order.update"))}</span>
      <span data-testid="can-read-finance">{String(can("finance.read"))}</span>
      <span data-testid="can-update-customer">{String(can("customer.update"))}</span>
      <span data-testid="authenticated">{String(authenticated)}</span>
      <span data-testid="must-change-password">{String(mustChangePassword)}</span>
      <span data-testid="session-error">{sessionError}</span>
      <button type="button" onClick={() => switchUser("finance")}>
        切到财务
      </button>
      <button type="button" onClick={() => void login("admin", "")}>
        开发免密登录
      </button>
      <button type="button" onClick={() => void login("xiaoxuan", "pwd")}>
        真实登录
      </button>
    </div>
  );
}

beforeEach(() => {
  localStorage.removeItem(DEV_USER_KEY);
});

describe("SessionProvider：角色 → 权限", () => {
  it("系统管理员专用按钮随身份切换而隐藏，不影响其他权限按钮", async () => {
    renderLight(<><Probe /><AdminButton>保存系统标识</AdminButton>
      <PermissionButton permission="customer.read">查看客户</PermissionButton></>, { user: "admin" });
    expect(screen.getByRole("button", { name: "保存系统标识" })).toBeEnabled();
    await ui.click(screen.getByRole("button", { name: "切到财务" }));
    expect(screen.queryByRole("button", { name: "保存系统标识" })).toBeNull();
    expect(screen.getByRole("button", { name: "查看客户" })).toBeEnabled();
  });
  it("登录后使用服务器返回的自定义角色权限", async () => {
    vi.mocked(client.login).mockResolvedValue({ id: 9, username: "xiaoxuan", role: "CUSTOM_123", display_name: "测试", permissions: ["order.create"] } as never);
    renderLight(<Probe />, { user: "viewer" });
    await ui.click(screen.getByRole("button", { name: "真实登录" }));
    await waitFor(() => expect(screen.getByTestId("can-create")).toHaveTextContent("true"));
    expect(screen.getByTestId("can-update")).toHaveTextContent("false");
  });
  it("无服务端权限时 admin 使用默认全部权限", () => {
    const admin = renderLight(<Probe />, { user: "admin" });
    expect(client.currentUser).not.toHaveBeenCalled();
    expect(screen.getByTestId("role")).toHaveTextContent(/^custom_super_admin$/);
    expect(JSON.parse(screen.getByTestId("perm-list").textContent!)).toEqual([...ALL_PERMISSIONS].sort());
    expect(screen.getByTestId("can-create").textContent).toBe("true");
    admin.unmount();
    const operator = renderLight(<Probe />, { user: "operator" });
    expect(screen.getByTestId("can-create")).toHaveTextContent("true");
    expect(screen.getByTestId("can-update")).toHaveTextContent("true");
    operator.unmount();
    renderLight(<Probe />, { user: "viewer" });
    expect(screen.getByTestId("can-create")).toHaveTextContent("false");
  });

  it("finance 使用默认权限，并以服务端配置为准", async () => {
    renderLight(<Probe />, { user: "finance" });
    expect(screen.getByTestId("can-read-finance")).toHaveTextContent("true");
    expect(screen.getByTestId("can-update-customer")).toHaveTextContent("false");

    vi.mocked(client.login).mockResolvedValueOnce({ id: 8, username: "xiaoxuan", role: "FINANCE", display_name: "测试", permissions: ["customer.update"] } as never);
    await ui.click(screen.getByRole("button", { name: "真实登录" }));
    await waitFor(() => expect(screen.getByTestId("can-update-customer")).toHaveTextContent("true"));
    expect(screen.getByTestId("can-read-finance")).toHaveTextContent("false");

    vi.mocked(client.login).mockResolvedValueOnce({ id: 8, username: "xiaoxuan", role: "FINANCE", display_name: "测试", permissions: [] } as never);
    await ui.click(screen.getByRole("button", { name: "真实登录" }));
    await waitFor(() => expect(screen.getByTestId("can-update-customer")).toHaveTextContent("false"));
    expect(screen.getByTestId("can-read-finance")).toHaveTextContent("false");
  });

  it("未知角色回落为空权限，不崩且 can 恒 false", () => {
    renderLight(<Probe />, { user: "nobody" });
    expect(screen.getByTestId("perm-count").textContent).toBe("0");
    expect(screen.getByTestId("can-create").textContent).toBe("false");
  });

  it("所有角色权限点都在 ALL_PERMISSIONS 白名单内（防拼写漂移）", () => {
    for (const list of Object.values(ROLE_PERMISSIONS)) {
      for (const p of list) {
        expect(ALL_PERMISSIONS as readonly string[]).toContain(p);
      }
    }
  });
});

describe("首屏身份读取", () => {
  it("仅在身份有效且权限齐备时按本次工作室提前读取，组件接手后不再预读", async () => {
    vi.stubEnv("DEV", false);
    const ready = vi.fn(requestTeamId);
    const user = { id: 1, username: "tester", role: "CUSTOM", display_name: "员工", permissions: [], team_ids: [7], team_choices: [{ id: 7, name: "甲" }] };
    try {
      localStorage.setItem(ACCESS_TOKEN_KEY, "first");
      for (const profile of [{ ...user, must_change_password: true }, { ...user, permissions: null }]) {
        vi.mocked(client.currentUser).mockResolvedValue(profile);
        prepareInitialProfile(ready);
        await Promise.resolve();
      }
      vi.mocked(client.currentUser).mockResolvedValue(user);
      prepareInitialProfile(ready);
      localStorage.setItem(ACCESS_TOKEN_KEY, "second");
      await Promise.resolve();
      const consumed = prepareInitialProfile(ready);
      await consumed?.();
      expect(ready).not.toHaveBeenCalled();
      const initial = prepareInitialProfile(ready);
      await Promise.resolve();
      expect(ready).toHaveBeenCalledTimes(1);
      expect(ready).toHaveReturnedWith(7);
      expect(await initial?.()).toEqual(user);
      expect(initial?.()).toBeUndefined();
    } finally {
      resetTeamScope();
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("身份响应晚于挂载时仅为仍有效的会话启动一次工作室预读", async () => {
    vi.stubEnv("DEV", false);
    const ready = vi.fn(requestTeamId);
    const user = { id: 1, username: "tester", role: "CUSTOM", display_name: "员工", permissions: ["order.read"], team_ids: [7], team_choices: [{ id: 7, name: "甲" }] };
    try {
      localStorage.setItem(ACCESS_TOKEN_KEY, "first");
      for (const state of ["unmounted", "changed", "active"]) {
        let finish!: (profile: typeof user) => void;
        vi.mocked(client.currentUser).mockReturnValueOnce(new Promise<typeof user>(resolve => { finish = resolve; }));
        const initial = prepareInitialProfile(ready);
        const view = render(<SessionProvider initialProfile={initial}><Probe /></SessionProvider>);
        if (state === "unmounted") view.unmount();
        if (state === "changed") localStorage.setItem(ACCESS_TOKEN_KEY, "second");
        await act(async () => { finish(user); });
        expect(ready).toHaveBeenCalledTimes(state === "active" ? 1 : 0);
        if (state !== "unmounted") view.unmount();
      }
      expect(ready).toHaveReturnedWith(7);
      expect(client.currentUser).toHaveBeenCalledTimes(3);
    } finally {
      resetTeamScope();
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("启动期间凭据已失效时不恢复旧账号或授权", async () => {
    vi.stubEnv("DEV", false);
    try {
      localStorage.setItem(ACCESS_TOKEN_KEY, "expired");
      const initial = prepareInitialProfile();
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      render(<SessionProvider initialProfile={initial}><Probe /></SessionProvider>);
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
      expect(screen.getByTestId("perm-count")).toHaveTextContent("0");
      expect(client.currentUser).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("有凭据时提前读取一次，权限返回前不开放入口，切换凭据后拒绝旧结果", async () => {
    vi.stubEnv("DEV", false);
    try {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      expect(prepareInitialProfile()).toBeUndefined();
      expect(client.currentUser).not.toHaveBeenCalled();
      localStorage.setItem(ACCESS_TOKEN_KEY, "first");
      vi.mocked(client.currentUser).mockResolvedValue({ id: 1, username: "tester", role: "CUSTOM", display_name: "员工", permissions: ["order.read"] });
      const initial = prepareInitialProfile();
      expect(client.currentUser).toHaveBeenCalledTimes(1);
      const view = render(<SessionProvider initialProfile={initial}><Probe /></SessionProvider>);
      expect(screen.getByTestId("perm-count")).toHaveTextContent("0");
      await waitFor(() => expect(screen.getByTestId("username")).toHaveTextContent("tester"));
      expect(client.currentUser).toHaveBeenCalledTimes(1);
      expect(initial?.()).toBeUndefined();
      view.unmount();
      const old = prepareInitialProfile();
      localStorage.setItem(ACCESS_TOKEN_KEY, "second");
      expect(old?.()).toBeUndefined();
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });
});

describe("开发版免密登录", () => {
  it("同步身份期间不提前授予开发角色的默认权限", async () => {
    vi.mocked(client.currentUser).mockResolvedValueOnce({
      id: 7, username: "tester", role: "CUSTOM", display_name: "查看人", permissions: ["order.read"],
    });
    renderLight(<Probe />, { user: "admin", syncDevUser: true });
    expect(screen.getByTestId("perm-count").textContent).toBe("0");
    await waitFor(() => expect(screen.getByTestId("username")).toHaveTextContent("tester"));
    expect(screen.getByTestId("perm-count").textContent).toBe("1");
    expect(screen.getByTestId("can-read-finance")).toHaveTextContent("false");
  });

  it("dev 启动忽略残留 token，不进入首次改密流程", async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, "stale-token");
    vi.mocked(client.currentUser).mockResolvedValue({ id: 1, username: "19873133890", role: "ADMIN", display_name: "何一", must_change_password: true });
    renderLight(<Probe />, { user: "admin", syncDevUser: true });

    await waitFor(() => expect(screen.getByTestId("authenticated")).toHaveTextContent("true"));
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    expect(screen.getByTestId("must-change-password")).toHaveTextContent("false");
  });

  it("admin 留空密码时直接建立开发会话，不调用真实密码登录接口", async () => {
    renderLight(<Probe />);

    await ui.click(screen.getByRole("button", { name: "开发免密登录" }));

    expect(screen.getByTestId("role")).toHaveTextContent("admin");
    expect(screen.getByTestId("authenticated")).toHaveTextContent("true");
    expect(client.login).not.toHaveBeenCalled();
  });
});

describe("角色与用户分离", () => {
  it("开发态同步后端当前用户，负责人默认值按实际用户名匹配", async () => {
    vi.mocked(client.currentUser).mockResolvedValue({ id: 1, username: "19873133890", employee_code: "yy001", role: "ADMIN", display_name: "何一" });
    renderLight(<MemoryRouter initialEntries={["/me"]}><Probe /><MyPage /></MemoryRouter>, { user: "admin", syncDevUser: true });

    await waitFor(() => expect(screen.getByTestId("username")).toHaveTextContent("19873133890"));
    expect(screen.getByTestId("role")).toHaveTextContent(/^admin$/);
    const card = screen.getByLabelText("个人名片");
    expect(card.querySelector(".h5-profile__avatar")).toHaveTextContent(/^一$/);
    expect(card.querySelector(".h5-profile__employee-code")).toHaveTextContent(/^yy001$/);
    expect(card).not.toHaveTextContent("19873133890");
    const info = screen.getByLabelText("版本与开发团队");
    expect(info).toHaveTextContent(`V${h5Version.trim()}`);
    expect(info).toHaveTextContent("宜游轩技术团队");
  });

  it("登录后 role 取 users.role、username 取 users.username，不互相代替", async () => {
    // 原实现把两者塞进同一个 user 字段：dev 态是用户名、生产态是角色，
    // 于是「按人匹配」的地方拿角色去比 username，生产必不命中。
    vi.mocked(client.login).mockResolvedValue({ id: 5, username: "xiaoxuan", employee_code: "yy005", role: "OPERATOR", display_name: "小轩", owner_scope: "ALL" });
    renderLight(<Probe />, { user: "admin" });
    expect(screen.getByTestId("role")).toHaveTextContent("admin");

    await ui.click(screen.getByRole("button", { name: "真实登录" }));

    expect(screen.getByTestId("role")).toHaveTextContent("operator");
    expect(screen.getByTestId("username")).toHaveTextContent("xiaoxuan");
    expect(screen.getByTestId("employee-code")).toHaveTextContent("yy005");
    expect(screen.getByTestId("owner-scope")).toHaveTextContent("ALL");
    // 权限仍按角色判定
    expect(screen.getByTestId("can-create")).toHaveTextContent("true");
    await ui.click(screen.getByRole("button", { name: "切到财务" }));
    expect(screen.getByTestId("employee-code")).toBeEmptyDOMElement();
    expect(screen.getByTestId("role")).toHaveTextContent("finance");
    expect(screen.getByTestId("can-update")).toHaveTextContent("false");
    expect(localStorage.getItem(DEV_USER_KEY)).toBe("finance");
  });
});

describe("useSession 边界", () => {
  it.each([["CUSTOM_123", "客户专员"], ["OPERATOR", "销售专员"]])("手机我的页面显示 %s 的实际角色名称", async (role, roleName) => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    vi.mocked(client.currentUser).mockResolvedValue({ id: 9, username: "xiaoxuan", role, role_name: roleName, display_name: "小轩", permissions: ["customer.read"] });
    try {
      renderLight(<MemoryRouter initialEntries={["/me"]}><MyPage /></MemoryRouter>, { syncDevUser: true });
      await waitFor(() => expect(screen.getByLabelText("个人名片")).toHaveTextContent(roleName));
      expect(screen.getByLabelText("个人名片")).not.toHaveTextContent("未设置角色");
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });
  it("恢复登录资料遇到闪断后联网补读，凭据切换后不再读取旧身份", async () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "existing-token");
    const offline = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
    const current = vi.mocked(client.currentUser).mockRejectedValueOnce(offline)
      .mockResolvedValueOnce({ id: 7, username: "viewer", role: "VIEWER", display_name: "查看人", permissions: ["finance.read"] });
    try {
      const view = renderLight(<Probe />, { user: "admin", syncDevUser: true });
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByTestId("perm-count")).toHaveTextContent("0");
      await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
      expect(screen.getByTestId("username")).toHaveTextContent("viewer");
      current.mockRejectedValueOnce(offline).mockResolvedValueOnce({
        id: 7, username: "viewer", role: "VIEWER", display_name: "查看人", permissions: ["customer.read", "finance.read"],
      });
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByTestId("perm-count")).toHaveTextContent("1");
      await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
      expect(screen.getByTestId("perm-count")).toHaveTextContent("2");
      view.unmount();
      current.mockRejectedValueOnce(offline);
      renderLight(<Probe />, { user: "admin", syncDevUser: true });
      await act(async () => { await Promise.resolve(); });
      localStorage.setItem(ACCESS_TOKEN_KEY, "other-token");
      await act(async () => { window.dispatchEvent(new Event("erp:connection-restored")); });
      expect(current).toHaveBeenCalledTimes(5);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("生产环境恢复会话时，服务端确认身份前不展示管理员权限", async () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "existing-token");
    let resolveUser!: (user: client.SessionUser) => void;
    vi.mocked(client.currentUser).mockReturnValue(new Promise((resolve) => { resolveUser = resolve; }));
    try {
      renderLight(<Probe />, { user: "admin", syncDevUser: true });
      expect(screen.getByTestId("perm-count")).toHaveTextContent("0");
      expect(screen.getByTestId("can-create")).toHaveTextContent("false");
      await act(async () => { resolveUser({ id: 7, username: "viewer", role: "VIEWER", display_name: "查看人", permissions: ["finance.read"] }); });
      await waitFor(() => expect(screen.getByTestId("perm-count")).toHaveTextContent("1"));
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });
  it("会话过期事件回到登录状态并保留提示", () => {
    renderLight(<Probe />, { user: "admin" });
    act(() => window.dispatchEvent(new CustomEvent("erp:session-expired", { detail: { message: "登录已过期，请重新登录" } })));
    expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
    expect(screen.getByTestId("session-error")).toHaveTextContent("登录已过期，请重新登录");
  });

  it.each([null, "new-token"])("其他标签页变更登录凭据为 %s 时结束旧账号会话", async (newValue) => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "old-token");
    vi.mocked(client.currentUser).mockResolvedValue({ id: 5, username: "manager", employee_code: "yy005", role: "ADMIN", display_name: "主管" });
    try {
      renderLight(<Probe />, { user: "admin", syncDevUser: true });
      await waitFor(() => expect(screen.getByTestId("can-create")).toHaveTextContent("true"));
      expect(screen.getByTestId("employee-code")).toHaveTextContent("yy005");
      if (newValue) localStorage.setItem(ACCESS_TOKEN_KEY, newValue);
      else localStorage.removeItem(ACCESS_TOKEN_KEY);
      act(() => window.dispatchEvent(new StorageEvent("storage", {
        key: ACCESS_TOKEN_KEY, oldValue: "old-token", newValue, storageArea: localStorage,
      })));
      expect(screen.getByTestId("authenticated")).toHaveTextContent("false");
      expect(screen.getByTestId("username")).toBeEmptyDOMElement();
      expect(screen.getByTestId("employee-code")).toBeEmptyDOMElement();
      expect(screen.getByTestId("perm-count")).toHaveTextContent("0");
      expect(screen.getByTestId("owner-scope")).toHaveTextContent("SELF");
      expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe(newValue);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("刷新团队范围时保留同权限草稿，收窄到本人时重新加载页面数据", async () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    const manager: client.SessionUser = {
      id: 5, username: "manager", role: "OPERATOR", display_name: "主管",
      team_ids: [1, 2], owner_scope: "TEAM", permissions: ["customer.read", "customer.update"],
    };
    vi.mocked(client.currentUser).mockResolvedValueOnce(manager)
      .mockResolvedValueOnce({ ...manager, team_ids: [2, 1], permissions: ["customer.update", "customer.read"] })
      .mockResolvedValueOnce({ ...manager, owner_scope: "SELF" });
    try {
      renderLight(<><Probe /><input aria-label="客户草稿" /></>, { syncDevUser: true });
      await waitFor(() => expect(screen.getByTestId("owner-scope")).toHaveTextContent("TEAM"));
      await ui.type(screen.getByLabelText("客户草稿"), "团队客户");
      vi.mocked(client.clearApiCache).mockClear();
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByLabelText("客户草稿")).toHaveValue("团队客户");
      expect(client.clearApiCache).not.toHaveBeenCalled();
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByTestId("owner-scope")).toHaveTextContent("SELF");
      expect(screen.getByLabelText("客户草稿")).toHaveValue("");
      expect(client.clearApiCache).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("同一岗位撤回编辑授权时清空旧草稿，迟到的身份响应不能恢复权限", async () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "local-session");
    const profile: client.SessionUser = {
      id: 5, username: "operator", role: "OPERATOR", display_name: "运营",
      owner_scope: "TEAM", team_ids: [1], permissions: ["order.read", "order.update"],
    };
    let finishOldRead!: (data: client.SessionUser) => void;
    const oldRead = new Promise<client.SessionUser>(resolve => { finishOldRead = resolve; });
    vi.mocked(client.currentUser).mockResolvedValueOnce(profile).mockReturnValueOnce(oldRead)
      .mockResolvedValueOnce({ ...profile, permissions: ["order.read"] });
    try {
      renderLight(<><Probe /><input aria-label="订单草稿" /></>, { syncDevUser: true });
      await waitFor(() => expect(screen.getByTestId("can-update")).toHaveTextContent("true"));
      await ui.type(screen.getByLabelText("订单草稿"), "待修改");
      vi.mocked(client.clearApiCache).mockClear();
      act(() => { window.dispatchEvent(new Event("focus")); });
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByTestId("can-update")).toHaveTextContent("false");
      expect(screen.getByLabelText("订单草稿")).toHaveValue("");
      await act(async () => { finishOldRead(profile); });
      expect(screen.getByTestId("perm-list")).toHaveTextContent('["order.read"]');
      expect(client.clearApiCache).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("只撤回资金账户也清空常驻明细，账户顺序改变时保留原页面", async () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "pool-token");
    const profile = {
      id: 7, username: "cashier", role: "FINANCE", display_name: "财务",
      team_ids: [1], permissions: ["cashflow.read", "finance.read"], pool_ids: [1, 2],
    };
    vi.mocked(client.currentUser).mockResolvedValueOnce(profile)
      .mockResolvedValueOnce({ ...profile, pool_ids: [2, 1] })
      .mockResolvedValueOnce({ ...profile, pool_ids: [1] });
    try {
      renderLight(<><Probe /><input aria-label="已加载的流水" /></>, { syncDevUser: true });
      await waitFor(() => expect(screen.getByTestId("username")).toHaveTextContent("cashier"));
      await ui.type(screen.getByLabelText("已加载的流水"), "账户2旧数据");
      vi.mocked(client.clearApiCache).mockClear();
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByLabelText("已加载的流水")).toHaveValue("账户2旧数据");
      expect(client.clearApiCache).not.toHaveBeenCalled();
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(screen.getByLabelText("已加载的流水")).toHaveValue("");
      expect(client.clearApiCache).toHaveBeenCalledTimes(1);
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });

  it("返回页面时从后端刷新当前角色", async () => {
    vi.stubEnv("DEV", false);
    localStorage.setItem(ACCESS_TOKEN_KEY, "token");
    vi.mocked(client.currentUser).mockResolvedValueOnce({ id: 5, username: "xiaoxuan", role: "OPERATOR", display_name: "小轩" }).mockResolvedValueOnce({ id: 5, username: "xiaoxuan", role: "VIEWER", display_name: "小轩" });
    try {
      renderLight(<Probe />, { user: "admin", syncDevUser: true });
      await waitFor(() => expect(screen.getByTestId("role")).toHaveTextContent("operator"));
      act(() => window.dispatchEvent(new Event("focus")));
      await waitFor(() => expect(screen.getByTestId("role")).toHaveTextContent("viewer"));
      expect(screen.getByTestId("can-create")).toHaveTextContent("false");
    } finally {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
      vi.unstubAllEnvs();
    }
  });
  it("脱离 Provider 使用会明确报错（而不是静默给空权限）", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const errorEvent = (event: ErrorEvent) => {
      if (event.error instanceof Error && /SessionProvider/.test(event.error.message)) event.preventDefault();
    };
    window.addEventListener("error", errorEvent);
    try {
      expect(() => render(<Probe />)).toThrow(/SessionProvider/);
    } finally {
      window.removeEventListener("error", errorEvent);
      consoleError.mockRestore();
    }
  });

  it("未知权限返回 false，已授权权限仍可用", () => {
    function PermissionProbe() {
      const { can } = useSession();
      return <span>{`已知：${can("order.create")}，未知：${can("not.a.real.permission")}`}</span>;
    }
    renderLight(<PermissionProbe />, { user: "admin" });
    expect(screen.getByText("已知：true，未知：false")).toBeInTheDocument();
  });
});

it("多团队超级管理员在手机我的页显示当前工作室，取消切换保留原选择", async () => {
  const { requestTeamId, resetTeamScope } = await import("@/shared/api/teamSelection");
  sessionStorage.setItem("erp.activeTeam", "7/2");
  try {
    vi.mocked(client.currentUser).mockResolvedValue({
      id: 7, username: "member", role: "CUSTOM_SUPER_ADMIN", display_name: "成员", team_ids: [1, 2],
      team_choices: [{ id: 1, name: "宜游轩" }, { id: 2, name: "独立工作室" }], permissions: ["account.self"],
    });
    renderLight(<App><AppFeedbackBridge /><MemoryRouter initialEntries={["/me"]}><MyPage /></MemoryRouter></App>, { syncDevUser: true });
    await ui.click(await screen.findByRole("button", { name: "切换工作室，当前独立工作室" }));
    await ui.click(await screen.findByText("宜游轩"));
    await ui.click(await screen.findByRole("button", { name: /取\s*消/ }));
    expect(requestTeamId()).toBe(2);
  } finally {
    resetTeamScope();
  }
});

it("普通管理员多团队和超级管理员单团队均只读显示当前团队", async () => {
  for (const role of ["ADMIN", "OPERATOR", "CUSTOM_SUPER_ADMIN"]) {
    vi.mocked(client.currentUser).mockResolvedValue({
      id: 7, username: "member", display_name: "成员", role, team_ids: [1], permissions: ["account.self"],
      team_choices: [{ id: 1, name: "宜游轩" }, ...role === "CUSTOM_SUPER_ADMIN" ? [] : [{ id: 2, name: "其他" }]],
    });
    const view = renderLight(<App><TeamSwitcher /></App>, { syncDevUser: true });
    expect(await screen.findByText("宜游轩")).toBeVisible();
    expect(screen.queryByRole("button", { name: /切换工作室/ })).toBeNull();
    view.unmount();
  }
});
