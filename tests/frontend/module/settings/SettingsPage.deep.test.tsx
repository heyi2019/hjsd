import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gameTypesApi } from "@/shared/api/misc.api";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { optionSetsApi } from "@/shared/api/options.api";
import { poolsApi } from "@/shared/api/pools.api";
import { auditApi } from "@/shared/api/reports.api";
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;
import * as client from "@/shared/api/client";
import { renderLight, renderApp } from "@fixtures/shared/render";
import { SettingsPage } from "@/settings/SettingsPage";
import { listResponse } from "@fixtures/shared/api/api-responses";

let ui: ReturnType<typeof userEvent.setup>;

const orderTypes = [
  { id: 1, code: "HS", name: "回收", is_active: true },
] as unknown as import("@/shared/api/types/orders").OrderType[];

const pools = [
  { id: 1, code: "HJ_CUSTODY", name: "托管池", status: "ACTIVE" },
] as unknown as import("@/shared/api/types/finance").Pool[];

// 复用现有 SettingsPage.test 的 client 桩，避免挂载面板时真实网络请求。
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  login: vi.fn(),
  logout: vi.fn(),
  setDevUser: vi.fn(),
  changePassword: vi.fn(),
  checkBackendHealth: vi.fn(),
}));

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.clearAllMocks();
  vi.mocked(orderTypesApi.list).mockResolvedValue(orderTypes);
  vi.mocked(poolsApi.list).mockResolvedValue(pools);
  vi.mocked(gameTypesApi.list).mockResolvedValue([]);
  vi.mocked(auditApi.list).mockResolvedValue(listResponse([]));
  vi.mocked(auditApi.actions).mockResolvedValue([]);
  vi.mocked(auditApi.entityTypes).mockResolvedValue([]);
  vi.mocked(client.api).get.mockResolvedValue({ data: [] });
  // 默认非紧凑：matchMedia 对任何查询返回 matches=false（与 setup.ts afterEach 一致）。
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

/** 进入配置中心并等待其渲染。 */
async function openConfigCenter() {
  await ui.click(screen.getByRole("tab", { name: "配置中心" }));
  await screen.findByTestId("center-nav-order-types");
}

function renderEmployeeSettings(path: string) {
  const media = window.matchMedia("(max-width: 640px)");
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    ...media, media: query, matches: query.includes("(max-width: 640px)") || query === "(max-width: 960px)",
  }));
  return renderApp(<MemoryRouter initialEntries={[path]}><SettingsPage /></MemoryRouter>, { user: "employee" });
}

describe("SettingsPage.deep", () => {
  it("手机配置分组摘要只列出当前员工有权打开的条目", async () => {
    renderEmployeeSettings("/settings/config-center");
    const fields = await screen.findByRole("link", { name: "字段配置" }, { timeout: 4000 });
    expect(fields).toHaveTextContent("列表字段");
    expect(fields).not.toHaveTextContent("表单字段");
    expect(fields.querySelector('[data-icon="right"]')).toHaveAttribute("viewBox", "0 0 24 24");
    const preferences = screen.getByRole("link", { name: "工作台与偏好" });
    expect(preferences).toHaveTextContent("首页工作台");
    expect(preferences).not.toHaveTextContent("消息通知");
  });

  it("手机业务字典保留工作室自定义说明，员工可展开和收起章节但不能编辑", async () => {
    const intro = "工作室说明；以保存内容为准。";
    vi.mocked(client.api).get.mockResolvedValue({
      data: { revision: "v1", overrides: { intro, "business_mode.self": "自定义自营口径" } },
    });
    renderEmployeeSettings("/settings/business-dictionary");
    const summary = await screen.findByRole("region", { name: "业务分类口径" }, { timeout: 4000 });
    expect(await screen.findByText(intro)).toBeVisible();
    expect(summary).toHaveTextContent(intro);
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    const chapter = screen.getByText("基础信息");
    expect(screen.getByText("自定义自营口径")).not.toBeVisible();
    await ui.click(chapter);
    expect(screen.getByText("自定义自营口径")).toBeVisible();
    await ui.click(chapter);
    expect(screen.getByText("自定义自营口径")).not.toBeVisible();
    await ui.type(screen.getByLabelText("搜索业务字典"), "自定义自营");
    await ui.click(screen.getByText("自定义自营", { selector: "mark" }));
    await waitFor(() => expect(screen.getByText("自定义自营口径")).toBeVisible());
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("手机配置中心从搜索进入后保留搜索词，按分组进入则返回分组", async () => {
    renderEmployeeSettings("/settings/config-center");
    const search = await screen.findByRole("textbox", { name: "搜索配置" });
    await ui.type(search, "首页工作台");
    await ui.click(screen.getByRole("link", { name: "首页工作台" }));
    await ui.click(screen.getByRole("button", { name: "返回配置中心" }));
    const restored = await screen.findByRole("textbox", { name: "搜索配置" });
    expect(restored).toHaveValue("首页工作台");
    expect(screen.getByRole("link", { name: "首页工作台" })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("link", { name: "首页工作台" })).toHaveFocus());
    expect(screen.getByText("匹配 1 项")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空配置搜索" }));
    expect(restored).toHaveValue("");
    await ui.click(screen.getByRole("link", { name: "工作台与偏好" }));
    await ui.click(screen.getByRole("link", { name: "首页工作台" }));
    await ui.click(screen.getByRole("button", { name: "返回工作台与偏好" }));
    expect(await screen.findByRole("navigation", { name: "工作台与偏好" })).toBeVisible();
  });

  it("手机配置项直链按上级分组返回配置中心", async () => {
    renderEmployeeSettings("/settings/config-center/preferences/workbench-layout");
    await ui.click(await screen.findByRole("button", { name: "返回工作台与偏好" }));
    expect(await screen.findByRole("link", { name: "首页工作台" })).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "返回配置中心" }));
    expect(await screen.findByRole("textbox", { name: "搜索配置" })).toHaveValue("");
  });

  it("手机员工打开业务规则分组时仅看到有权进入的配置", async () => {
    renderEmployeeSettings("/settings");
    const config = await screen.findByRole("link", { name: "配置中心" });
    expect(screen.getByRole("link", { name: "外观" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "人员与团队" })).toBeNull();
    await ui.click(config);
    expect(screen.queryByRole("link", { name: "业务规则" })).toBeNull();
  });

  it("手机员工通过当期设置链接进入可访问的配置目录并返回设置", async () => {
    renderEmployeeSettings("/settings/config-center/business/business-period");
    expect(await screen.findByRole("heading", { name: "配置中心" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "业务规则" })).toBeNull();
    expect(screen.queryByText("统一业务周期")).toBeNull();
    expect(optionSetsApi.get).not.toHaveBeenCalledWith("BUSINESS_PERIOD");
    await ui.click(screen.getByRole("button", { name: "返回设置" }));
    expect(await screen.findByRole("link", { name: "外观" })).toBeVisible();
  });

  it("管理员可在设置中找到订单导入入口，人员和团队合并", async () => {
    renderLight(<SettingsPage />, { user: "admin" });
    await screen.findByRole("tab", { name: "业务字典" });
    expect(screen.getByRole("tab", { name: "订单导入" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "经营规则" })).toBeNull();
    expect(screen.getByRole("tab", { name: "人员与团队" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "人员与权限" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "团队管理" })).toBeNull();
    expect(screen.getByRole("tab", { name: "审计记录" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "改动追溯" })).toBeNull();
    // 配置中心为聚合入口
    expect(screen.getByRole("tab", { name: "配置中心" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "外观" })).toBeInTheDocument();
    // 原独立业务配置页签已移除
    expect(screen.queryByRole("tab", { name: "业务类型" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "游戏与渠道" })).toBeNull();
    await ui.click(screen.getByRole("tab", { name: "审计记录" }));
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(screen.getByRole("tab", { name: "审计记录", selected: true })).toBeVisible();
    expect(await screen.findByRole("combobox", { name: "审计配置项" })).toBeInTheDocument();
    expect(document.querySelector(".audit-config-item-select")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "对象编号" })).toBeDisabled();
  });

  it("查看人(viewer)屏蔽 user.manage 条件 Tab，配置中心仍可见", async () => {
    renderLight(<SettingsPage />, { user: "viewer" });
    await screen.findByRole("tab", { name: "业务字典" });
    expect(screen.queryByRole("tab", { name: "订单导入" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "人员与权限" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "团队管理" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "人员与团队" })).toBeNull();
    // 配置中心（含无权限字段/主数据项）仍可作为入口
    expect(screen.getByRole("tab", { name: "配置中心" })).toBeInTheDocument();
  });

  it.each([
    ["紧凑"],
    ["默认"],
  ])("设置页在%s屏宽下均使用顶部页签", async (width) => {
    const media = window.matchMedia("(max-width: 960px)");
    vi.mocked(window.matchMedia).mockImplementation((query) => ({
      ...media, media: query, matches: width === "紧凑" && query === "(max-width: 960px)",
    }));
    const { container } = renderLight(<SettingsPage />, { user: "admin" });
    await screen.findByRole("tab", { name: "业务字典" });
    expect(container.querySelector(".ant-tabs-top")).not.toBeNull();
    expect(container.querySelector(".ant-tabs-left")).toBeNull();
  });


  it("切换 Tab 仅挂载激活面板：配置中心内点资金账户触发 PoolsPanel 挂载（poolsApi.list 被调用）", async () => {
    renderLight(<SettingsPage />, { user: "admin" });
    await screen.findByRole("tab", { name: "业务字典" });
    await openConfigCenter();
    // 惰性挂载的证据是「面板内容不在 DOM」。
    expect(screen.queryByText("托管池")).toBeNull();
    await ui.click(screen.getByTestId("center-nav-pools"));
    await waitFor(() => expect(vi.mocked(poolsApi.list)).toHaveBeenCalled());
    // 资金账户内容可见（托管池）
    expect(await screen.findByText("托管池")).toBeInTheDocument();
  });

  it("配置中心内可遍历业务类型与游戏类型，设置页仍可打开外观", async () => {
    // AppearancePanel 依赖 GlassProvider，需走 renderApp（含 AllProviders）。
    renderApp(<SettingsPage />, { user: "admin" });
    await screen.findByRole("tab", { name: "业务字典" });

    await openConfigCenter();
    await ui.click(screen.getByTestId("center-nav-order-types"));
    expect(await screen.findByRole("cell", { name: "回收" })).toBeInTheDocument();
    expect(screen.queryByText("HS")).not.toBeInTheDocument();

    await ui.click(screen.getByTestId("center-nav-game-types"));
    await waitFor(() => expect(vi.mocked(gameTypesApi.list)).toHaveBeenCalled());

    await ui.click(screen.getByRole("tab", { name: "外观" }));
    expect(await screen.findByText("玻璃材质透明度")).toBeInTheDocument();
  });
});
