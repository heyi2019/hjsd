import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { leadsApi } from "@/shared/api/leads.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { installmentsApi } from "@/shared/api/installments.api";
import { gameTypesApi, sequencesApi } from "@/shared/api/misc.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi, teamsApi, usersApi } from "@/shared/api/org.api";
import { profitAllocationApi } from "@/shared/api/profitAllocation.api";
import { poolsApi } from "@/shared/api/pools.api";
import { reconciliationsApi } from "@/shared/api/reconciliations.api";
import { transfersApi } from "@/shared/api/transfers.api";
import { rebatesApi } from "@/shared/api/rebates.api";
import { auditApi, reportsApi } from "@/shared/api/reports.api";
import { stocksApi } from "@/shared/api/stocks.api";
import * as authClient from "@/shared/api/client";
import { screen, waitFor, within, fireEvent, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { workbenchApi } from "@/shared/api/workbench.api";
vi.mock("@/shared/api/workbench.api");
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/orderCashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api");
vi.mock("@/shared/api/deposits.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/notifications.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");
vi.mock("@/shared/api/transfers.api");
import { renderApp } from "@fixtures/shared/render";
import { cashflowPage, orderLedgerSummary, pageResponse } from "@fixtures/shared/api/api-responses";
import { AppShell } from "@/app/AppShell";
import { HashRouter, MemoryRouter } from "react-router-dom";

let ui: ReturnType<typeof userEvent.setup>;

const __allApi = { workbenchApi, cashflowsApi, orderCashflowsApi, counterpartiesApi, customersApi, leadsApi, depositsApi, installmentsApi, gameTypesApi, notificationsApi, sequencesApi, optionSetsApi, listColumnsApi, orderFormFieldsApi, orderTypesApi, ordersApi, employeesApi, teamsApi, usersApi, profitAllocationApi, poolsApi, reconciliationsApi, transfersApi, rebatesApi, auditApi, reportsApi, stocksApi };

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.spyOn(authClient, "getBackendVersion").mockResolvedValue("");
  vi.spyOn(authClient, "checkBackendHealth").mockResolvedValue(undefined);
  vi.spyOn(authClient, "logout").mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  // antd Modal / Popconfirm portal 渲染在 body 下，cleanup 不覆盖，需手动清防残留
  document.body
    .querySelectorAll('[class*="ant-modal"], [class*="ant-popconfirm"]')
    .forEach((el) => el.remove());
  localStorage.clear();
});

/** catalog 深兜底：让子页面（OrdersPage/FinancePage/... lazy 加载）在导航切换时不依赖后端、只验证 AppShell 自身分支。 */
const { deepStub, OBJECT_SHAPED } = vi.hoisted(() => {
  function deepStub(): unknown {
    const target = function () {} as unknown as Record<string | symbol, unknown>;
    return new Proxy(target, {
      get(_t, prop) {
        if (prop === Symbol.toPrimitive) return () => 0;
        if (prop === "toString") return () => "0";
        if (prop === "valueOf") return () => 0;
        if (prop === "length") return 0;
        if (prop === "map" || prop === "filter" || prop === "slice") return () => [];
        if (prop === "reduce") return (_fn: unknown, init: unknown) => init ?? 0;
        if (prop === "forEach") return () => undefined;
        if (prop === "some" || prop === "every") return () => false;
        if (prop === "toFixed") return () => "0.00";
        if (prop === "items" || prop === "rows" || prop === "list" || prop === "data") return [];
        return deepStub();
      },
    });
  }
  const OBJECT_SHAPED = new Set(["workbenchApi", "reportsApi", "auditApi", "profitAllocationApi"]);
  return { deepStub, OBJECT_SHAPED };
});

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(__allApi)) {
    if (!key.endsWith("Api")) continue;
    const apiObj = (__allApi as Record<string, unknown>)[key] as Record<string, unknown>;
    if (!apiObj || typeof apiObj !== "object") continue;
    for (const method of Object.keys(apiObj)) {
      const fn = (apiObj as Record<string, unknown>)[method];
      if (fn && typeof (fn as { mockResolvedValue?: unknown }).mockResolvedValue === "function") {
        const isObjectShaped = OBJECT_SHAPED.has(key) || method === "balance";
        (fn as { mockResolvedValue: (v: unknown) => void }).mockResolvedValue(
          isObjectShaped ? deepStub() : [],
        );
      }
    }
  }
  vi.mocked(cashflowsApi.list).mockResolvedValue(cashflowPage([]));
  vi.mocked(ordersApi.ledgerSummary).mockResolvedValue(orderLedgerSummary());
  vi.mocked(ordersApi.listPage).mockResolvedValue(pageResponse([]));
});

async function renderShell(options: { user?: string; initialPath?: string } = {}) {
  const { initialPath = "/workbench", ...rest } = options;
  await act(async () => {
    renderApp(
      <MemoryRouter initialEntries={[initialPath]}>
        <AppShell />
      </MemoryRouter>,
      rest,
    );
    await Promise.resolve();
  });
  await screen.findByRole("main", {}, { timeout: 10_000 });
}

describe("AppShell：主题切换", () => {
  it("点系统/浅色/深色分别写入 localStorage 且对应按钮激活", async () => {
    await renderShell({ user: "admin" });
    expect(screen.getByRole("radiogroup", { name: "主题切换" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "系统" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("radio", { name: "浅色" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "深色" })).toHaveAttribute("aria-checked", "false");
    expect(document.documentElement.dataset.theme).toBe("light");
    const sys = () => screen.getByRole("radio", { name: /系统/ });
    const light = () => screen.getByRole("radio", { name: /浅色/ });
    const dark = () => screen.getByRole("radio", { name: /深色/ });

    await ui.click(light());
    expect(localStorage.getItem("heijin-theme-mode")).toBe("light");
    // 双轨同步：data-theme 驱动自定义 CSS，localStorage 只存选择；两者缺一则半边仍浅色。
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(light().className).toContain("is-active");
    expect(dark().className).not.toContain("is-active");

    await ui.click(dark());
    expect(localStorage.getItem("heijin-theme-mode")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(dark().className).toContain("is-active");
    expect(light().className).not.toContain("is-active");

    await ui.click(sys());
    expect(localStorage.getItem("heijin-theme-mode")).toBe("system");
    expect(sys().className).toContain("is-active");
  });

  it("顶栏科技黑与深色互斥，切回深色时清除科技黑色板", async () => {
    localStorage.setItem("heijin-theme-mode", "black");
    await renderShell({ user: "admin" });
    const group = within(screen.getByRole("radiogroup", { name: "主题切换" }));
    const black = group.getByRole("radio", { name: "科技黑" });
    const dark = group.getByRole("radio", { name: "深色" });

    expect(black).toHaveAttribute("aria-checked", "true");
    expect(dark).toHaveAttribute("aria-checked", "false");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.darkSurface).toBe("black");

    await ui.click(dark);
    expect(black).toHaveAttribute("aria-checked", "false");
    expect(document.documentElement.dataset.darkSurface).toBeUndefined();
    expect(localStorage.getItem("heijin-theme-mode")).toBe("dark");
  });
});

describe("AppShell：「我的」账户与导航", () => {
  beforeEach(() => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.mocked(window.matchMedia).mockImplementation((query) => ({
      ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
    }));
  });

  it("手机从我的进入经营中心或设置时收起主导航，返回我的后恢复", async () => {
    await renderShell({ user: "admin" });
    const nav = within(screen.getByRole("navigation", { name: "主导航" }));
    expect(nav.getAllByRole("button").map(item => item.textContent)).toEqual(["业务", "客户", "工作台", "资金", "我的"]);
    const profile = nav.getByRole("button", { name: "我的" });
    await ui.click(profile);
    const main = within(screen.getByRole("main"));
    // 三个路由均按需加载，冷启动时等待目标内容出现再检查底栏。
    const routeLoad = { timeout: 10_000 };
    expect(await main.findByRole("link", { name: "用户中心" }, routeLoad)).toBeVisible();
    expect(main.queryByRole("heading", { name: "我的" })).toBeNull();
    expect(profile).toHaveAttribute("aria-current", "page");
    expect(main.getByRole("link", { name: "设置" })).toBeVisible();

    await ui.click(main.getByRole("link", { name: "经营中心" }));
    expect(await main.findByRole("tab", { name: "经营损益" }, routeLoad)).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();

    await ui.click(screen.getByRole("button", { name: "返回我的" }));
    expect(await screen.findByRole("button", { name: "我的" })).toHaveAttribute("aria-current", "page");
    await ui.click(await main.findByRole("link", { name: "设置" }));
    expect(await main.findByRole("navigation", { name: "设置项目" }, routeLoad)).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();
    const header = within(document.querySelector<HTMLElement>(".topbar")!);
    expect(header.getByRole("heading", { name: "设置" })).toBeVisible();
    expect(main.queryByRole("button", { name: "返回我的" })).toBeNull();
    await ui.click(main.getByRole("link", { name: "配置中心" }));
    expect(await header.findByRole("heading", { name: "配置中心" })).toBeVisible();
    expect(header.getAllByRole("heading")).toHaveLength(1);
    await ui.click(header.getByRole("button", { name: "返回设置" }));
    await ui.click(await header.findByRole("button", { name: "返回我的" }));
    expect(await main.findByRole("link", { name: "用户中心" })).toBeVisible();
    expect(header.queryByRole("heading")).toBeNull();
    expect(header.queryByRole("button", { name: /^返回/ })).toBeNull();
  });

  it("员工从我的进入用户中心后才看到账号信息和修改入口", async () => {
    await renderShell({ user: "employee", initialPath: "/me" });
    const main = within(screen.getByRole("main"));
    const account = await main.findByRole("link", { name: "用户中心" });
    expect(main.getByLabelText("个人名片")).toHaveTextContent("employee");
    expect(main.queryByRole("link", { name: "经营中心" })).toBeNull();
    expect(main.getByRole("link", { name: "设置" })).toBeVisible();
    expect(main.queryByText("当前角色")).toBeNull();
    expect(main.queryByLabelText("新密码")).toBeNull();

    await ui.click(account);
    expect(await main.findByText("当前角色")).toBeVisible();
    expect(main.getByRole("link", { name: "修改密码" })).toBeVisible();
    expect(main.queryByLabelText("更改用户名")).toBeNull();
    await ui.click(main.getByRole("link", { name: "修改用户名" }));
    expect(await main.findByLabelText("更改用户名")).toBeVisible();
    expect(main.queryByLabelText("新密码")).toBeNull();
  });

  it("用户中心的修改密码入口只打开密码表单", async () => {
    await renderShell({ user: "employee", initialPath: "/me/account" });
    const main = within(screen.getByRole("main"));
    await ui.click(await main.findByRole("link", { name: "修改密码" }));
    expect(await main.findByLabelText("新密码")).toBeVisible();
    expect(main.queryByLabelText("更改用户名")).toBeNull();
  });

  it("从「我的」取消退出可继续操作，确认退出再登录后进入工作台", async () => {
    vi.spyOn(authClient, "login").mockResolvedValueOnce({ id: 6, username: "employee", role: "EMPLOYEE", display_name: "员工" });
    await renderShell({ user: "employee" });
    await ui.click(screen.getByRole("button", { name: "我的" }));
    const profile = within(screen.getByRole("main"));
    const logout = await profile.findByRole("button", { name: "退出登录" });
    await ui.click(logout);
    await ui.click(await screen.findByRole("button", { name: /取\s*消/ }));
    expect(authClient.logout).not.toHaveBeenCalled();
    expect(profile.getByRole("link", { name: "用户中心" })).toBeVisible();
    await ui.click(logout);
    await ui.click(await screen.findByRole("button", { name: /^退\s*出$/ }));
    expect(await screen.findByText("登录工作台")).toBeInTheDocument();
    expect(authClient.logout).toHaveBeenCalledTimes(1);
    await ui.type(screen.getByLabelText("用户名", { exact: true }), "employee");
    await ui.type(screen.getByLabelText("密码", { exact: true }), "test-password");
    await ui.click(screen.getByRole("button", { name: "登录" }));
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    await waitFor(() => expect(within(nav).getByRole("button", { name: "工作台" })).toHaveAttribute("aria-current", "page"));
    expect(await screen.findByTestId("workbench-personal-orders")).toBeVisible();
  });
});

describe("AppShell：退出登录", () => {
  it("未登录打开收藏的订单台账，完成首次改密后按原查询条件进入", async () => {
    vi.stubEnv("DEV", false);
    const original = window.location.href;
    const bookmark = "#/business/ledger?status=COMPLETED&keyword=HS0022";
    try {
      window.history.replaceState(null, "", bookmark);
      vi.spyOn(authClient, "login").mockResolvedValueOnce({
        id: 1, username: "admin", role: "ADMIN", display_name: "管理员", must_change_password: true,
      });
      vi.spyOn(authClient, "changePassword").mockResolvedValueOnce(undefined);
      renderApp(<HashRouter><AppShell /></HashRouter>);
      expect(await screen.findByRole("heading", { name: "登录工作台" })).toBeVisible();
      expect(workbenchApi.daySchedule).not.toHaveBeenCalled();
      expect(workbenchApi.dayImage).not.toHaveBeenCalled();
      expect(document.documentElement.dataset.dayPeriod).toBeUndefined();
      expect(window.location.hash).toBe(bookmark);
      expect(ordersApi.listPage).not.toHaveBeenCalled();
      await ui.type(screen.getByLabelText("用户名", { exact: true }), "admin");
      await ui.type(screen.getByLabelText("密码", { exact: true }), "test-password");
      await ui.click(screen.getByRole("button", { name: "登录" }));
      expect(await screen.findByRole("heading", { name: "首次登录设置密码" })).toBeVisible();
      expect(workbenchApi.daySchedule).not.toHaveBeenCalled();
      expect(ordersApi.listPage).not.toHaveBeenCalled();
      await ui.type(screen.getByLabelText("当前密码"), "test-password");
      await ui.type(screen.getByLabelText("新密码"), "changed-password");
      await ui.type(screen.getByLabelText("确认新密码"), "changed-password");
      await ui.click(screen.getByRole("button", { name: "保存新密码" }));
      expect(await screen.findByRole("tab", { name: "订单台账" })).toHaveAttribute("aria-selected", "true");
      expect(window.location.hash).toBe(bookmark);
      await waitFor(() => expect(ordersApi.listPage).toHaveBeenCalledWith(expect.objectContaining({
        status: "COMPLETED", keyword: "HS0022",
      }), expect.any(AbortSignal)));
    } finally {
      cleanup();
      window.history.replaceState(null, "", original);
      vi.unstubAllEnvs();
    }
  });

  it("点退出登录弹出确认，确认后落登录页", async () => {
    await renderShell({ user: "admin" });
    await ui.click(screen.getByRole("button", { name: "退出登录" }));
    const desc = await screen.findByText("退出后需要重新登录才能继续操作。");
    const popconfirm = desc.closest(".ant-popconfirm") as HTMLElement;
    await ui.click(within(popconfirm).getByRole("button", { name: /退出/ }));
    expect(await screen.findByText("登录工作台")).toBeInTheDocument();
    expect(document.documentElement.dataset.dayPeriod).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--day-scene-image")).toBe("");
  });

  it("重新登录后为新侧栏绑定滚动边缘效果", async () => {
    await renderShell({ user: "admin", initialPath: "/business/ledger?keyword=HS0022" });
    await ui.click(screen.getByRole("button", { name: "退出登录" }));
    const desc = await screen.findByText("退出后需要重新登录才能继续操作。");
    await ui.click(within(desc.closest(".ant-popconfirm") as HTMLElement).getByRole("button", { name: /退出/ }));
    await ui.type(await screen.findByLabelText("用户名", { exact: true }), "admin");
    await ui.click(screen.getByRole("button", { name: "登录" }));
    const nav = await screen.findByRole("navigation", { name: "主导航" });
    expect(within(nav).getByRole("button", { name: "工作台" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(nav.style.getPropertyValue("--edge-top")).toBe("0px"));
    Object.defineProperty(nav, "scrollHeight", { configurable: true, value: 200 });
    Object.defineProperty(nav, "clientHeight", { configurable: true, value: 100 });
    nav.scrollTop = 10;
    fireEvent.scroll(nav);
    await waitFor(() => expect(nav.style.getPropertyValue("--edge-top")).toBe("10px"));
  });
});

describe("AppShell：业务中心首页落点", () => {
  it("深链到订单台账子页，切走再切回进入库存中心首页", async () => {
    await renderShell({ user: "admin", initialPath: "/business/ledger" });
    const ordersTab = await screen.findByRole("tab", { name: "订单台账" });
    expect(ordersTab).toHaveAttribute("aria-selected", "true");

    // 切到工作台，检查导航选中状态
    await ui.click(screen.getByRole("button", { name: /工作台/ }));
    await waitFor(() =>
      expect(document.querySelector('[aria-current="page"]')?.textContent).toContain("工作台"),
    );

    // 再点业务中心（不指定子页）→ 应进入库存中心首页
    await ui.click(screen.getByRole("button", { name: /业务中心/ }));
    const inventoryTab = await screen.findByRole("tab", { name: "库存中心" });
    expect(inventoryTab).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "业务总览" })).toBeNull();
    expect(screen.getByRole("tab", { name: "订单台账" })).toHaveAttribute("aria-selected", "false");
  });
});

/** 审计「处理」列深链：目标页已在 keep-alive 缓存中时，URL 参数变化仍须生效。
 *  HashRouter 下改 location.hash 即模拟页面内点 <a href="/#/..."> 的导航。 */
describe("AppShell：审计处理列二次深链", () => {
  const originalHref = window.location.href;
  function goHash(hash: string) {
    act(() => { window.location.hash = hash; });
  }
  async function renderShellAt(hash: string) {
    window.history.replaceState(null, "", hash);
    await act(async () => {
      renderApp(<HashRouter><AppShell /></HashRouter>, { user: "admin" });
      await Promise.resolve();
    });
  }
  afterEach(() => window.history.replaceState(null, "", originalHref));

  it("资金页已访问过：二次深链切到资金明细并预填流水关键词", async () => {
    await renderShellAt("#/funds");
    expect(await screen.findByRole("tab", { name: "资金明细" })).toBeTruthy();
    // 资金页已 mount（keep-alive），此时从审计页跳来带 tab/keyword 参数。
    goHash("#/funds?tab=cashflows&keyword=TH0090");
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "资金明细" })).toHaveAttribute("aria-selected", "true"),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("流水搜索", { selector: "input" })).toHaveValue("TH0090"),
    );
    goHash("#/funds?tab=deposits");
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "押金" })).toHaveAttribute("aria-selected", "true"),
    );
  });

  it("业务中心已访问过：二次深链跳库存并按账号编号预填搜索", async () => {
    await renderShellAt("#/business/inventory");
    expect(await screen.findByRole("tab", { name: "库存中心" })).toBeTruthy();
    goHash("#/business/inventory?keyword=KU00123");
    await waitFor(() =>
      expect(screen.getByLabelText("搜索库存账号", { selector: "input" })).toHaveValue("KU00123"),
    );
  });
});
