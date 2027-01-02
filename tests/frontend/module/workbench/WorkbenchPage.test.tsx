/// <reference types="vitest/jsdom" />
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { ROLE_PERMISSIONS, useSession } from "@/shared/state/session";
import * as sessionApi from "@/shared/api/client";
import { connectionRestored, markReadExhausted } from "@/shared/reload/recoveryPolicy";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { teamsApi } from "@/shared/api/org.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { workbenchSummary } from "@fixtures/shared/api/api-responses";
import { currentReportPeriod, previousReportPeriod } from "@/shared/lib/reportPeriod";
/** 工作台页面组合、业务总览及消息交互；快捷入口功能由 QuickAccess.test.tsx 覆盖。 */

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/workbench.api");
vi.mock("@/shared/api/customers.api");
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
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");

beforeEach(() => {
  vi.clearAllMocks();
  seedOrderFormFields();
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  vi.mocked(workbenchApi.summary).mockImplementation(async (period) => workbenchSummary({ period: period === undefined ? currentReportPeriod() : period }));
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [], next_cursor: null });
  vi.mocked(notificationsApi.syncReminders).mockResolvedValue({ created: 0 });
  vi.mocked(notificationsApi.profitDetails).mockResolvedValue([]);
  vi.mocked(notificationsApi.markReadBatch).mockImplementation(async (ids) => ({ read_ids: ids, read_at: "2026-11-21T10:00:00", next_read_id: null }));
});

async function saveLayout() {
  fireEvent.click(screen.getByRole("button", { name: "保存布局" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}

describe("WorkbenchPage：动作入口（数据已迁数据中心）", () => {
  it("手机和桌面切换时消息与待办不残留重复区域", async () => {
    const viewport = new EventTarget();
    const base = window.matchMedia("");
    let mobile = true;
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...base, media: query, get matches() { return mobile && query.includes("max-width: 640px"); },
      addEventListener: viewport.addEventListener.bind(viewport),
      removeEventListener: viewport.removeEventListener.bind(viewport),
    }));
    const { container } = renderLight(<WorkbenchPage />, { user: "admin" });
    await waitFor(() => expect(container.querySelectorAll(".h5-latest-messages:not(.h5-pending-tasks)")).toHaveLength(1));
    for (const next of [false, true, false]) {
      act(() => { mobile = next; viewport.dispatchEvent(new Event("change")); });
      expect(container.querySelectorAll(".workbench-summary > .notifications--expanded")).toHaveLength(next ? 1 : 0);
      expect(container.querySelectorAll(".workbench-inbox > .notifications--expanded")).toHaveLength(next ? 0 : 1);
    }
  });

  it("本机电脑仅获微博铺货权限可进入工具，并能在个人布局中隐藏和恢复", async ({ onTestFinished }) => {
    const url = location.href;
    const prior = ROLE_PERMISSIONS.viewer;
    const key = "workbench.layout.v1.desktop.viewer";
    onTestFinished(() => {
      ROLE_PERMISSIONS.viewer = prior;
      localStorage.removeItem(key);
      jsdom.reconfigure({ url });
    });
    jsdom.reconfigure({ url: "http://localhost:5188/" });
    ROLE_PERMISSIONS.viewer = ["weibo.use"];
    const navigate = vi.fn();
    const mount = () => renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "viewer" });
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const first = mount();
    click("微博铺货");
    expect(navigate).toHaveBeenCalledWith("/workbench/weibo");
    click("自定义工作台");
    fireEvent.click(await screen.findByRole("checkbox", { name: "微博铺货" }));
    await saveLayout();
    first.unmount();
    mount();
    expect(screen.queryByRole("button", { name: "微博铺货" })).toBeNull();
    click("自定义工作台");
    fireEvent.click(await screen.findByRole("checkbox", { name: "微博铺货" }));
    await saveLayout();
    expect(screen.getByRole("button", { name: "微博铺货" })).toBeVisible();
  });

  it.each([
    { scope: "本机管理员", user: "admin", mobile: false, origin: "http://127.0.0.1:5188", visible: true },
    { scope: "无权限账号", user: "operator", mobile: false, origin: "http://127.0.0.1:5188", visible: false },
    { scope: "手机", user: "admin", mobile: true, origin: "http://127.0.0.1:5188", visible: false },
    { scope: "线上站点", user: "admin", mobile: false, origin: "https://yxjyzh.com", visible: true },
    { scope: "其他本机端口", user: "admin", mobile: false, origin: "http://localhost:5199", visible: true },
  ])("$scope 的微博铺货入口与工作台设置遵守相同的权限和端别限制", async ({ user, mobile, origin, visible }) => {
    const url = location.href;
    onTestFinished(() => jsdom.reconfigure({ url }));
    jsdom.reconfigure({ url: origin + "/" });
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("(max-width: 640px)"),
    }));
    renderLight(<WorkbenchPage />, { user });
    expect(screen.queryAllByRole("button", { name: "微博铺货" })).toHaveLength(visible ? 1 : 0);
    fireEvent.click(screen.getByRole("button", { name: "自定义工作台" }));
    expect(await screen.findByRole("checkbox", { name: "AI 找号" })).toBeChecked();
    expect(screen.queryAllByRole("checkbox", { name: "微博铺货" })).toHaveLength(visible ? 1 : 0);
  });

  it("手机可按个人偏好启用工作室和押金快捷登记，保留原隐藏项并支持恢复默认", async ({ onTestFinished }) => {
    const key = "workbench.layout.v1.mobile.admin";
    localStorage.setItem(key, JSON.stringify({ hidden: ["TH"], metrics: [] }));
    onTestFinished(() => localStorage.removeItem(key));
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const mount = () => renderLight(<WorkbenchPage />, { user: "admin" });
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const first = mount();
    expect(screen.queryByRole("button", { name: "工作室收支" })).toBeNull();
    click("自定义工作台");
    for (const name of ["工作室收支", "押金"]) {
      const option = await screen.findByRole("checkbox", { name });
      expect(option).not.toBeChecked();
      fireEvent.click(option);
    }
    await saveLayout();
    first.unmount();
    mount();
    expect(screen.getByRole("button", { name: "工作室收支" })).toBeVisible();
    expect(screen.getByRole("button", { name: "押金" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "提号" })).toBeNull();
    click("自定义工作台");
    click("恢复默认");
    await saveLayout();
    expect(screen.queryByRole("button", { name: "押金" })).toBeNull();
    expect(screen.getByRole("button", { name: "提号" })).toBeVisible();
  });

  it("工作台个性化保存指标排序和快捷入口，支持取消与恢复默认", async () => {
    const mount = () => renderLight(<WorkbenchPage />, { user: "admin" });
    const open = () => fireEvent.click(screen.getByRole("button", { name: "自定义工作台" }));
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const first = mount();
    open();
    fireEvent.click(await screen.findByRole("checkbox", { name: "提号" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "在库账号" }));
    click("上移我的收益");
    click("上移分销分组");
    click("上移押金入口");
    await saveLayout();
    first.unmount();
    const next = mount();
    try {
      expect(screen.queryByRole("button", { name: "提号" })).toBeNull();
      expect(screen.getByRole("button", { name: "代挂" })).toBeVisible();
      expect(screen.queryByTestId("workbench-inventory")).toBeNull();
      const shortcuts = within(screen.getByRole("group", { name: "快捷操作" })).getAllByRole("button").map(button => button.getAttribute("aria-label"));
      expect(shortcuts.indexOf("代挂")).toBeLessThan(shortcuts.indexOf("自营·回收"));
      expect(shortcuts.indexOf("押金")).toBeLessThan(shortcuts.indexOf("工作室收支"));
      const earnings = screen.getByTestId("workbench-personal-earnings");
      expect(earnings.compareDocumentPosition(screen.getByTestId("workbench-personal-orders")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      open();
      click("恢复默认");
      click("取消");
      expect(screen.queryByTestId("workbench-inventory")).toBeNull();
      open();
      click("恢复默认");
      await saveLayout();
      expect(screen.getByTestId("workbench-inventory")).toBeVisible();
      expect(screen.getByRole("button", { name: "提号" })).toBeVisible();
    } finally {
      next.unmount();
      Object.keys(localStorage).filter(key => key.startsWith("workbench.layout.v1.")).forEach(key => localStorage.removeItem(key));
    }
  });

  it("个人布局忽略并清除旧版欢迎语，保留快捷入口和指标顺序", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 15, 19, 0));
    const key = "workbench.layout.v1.desktop.admin";
    const layout = { hidden: ["TH"], metrics: ["workbench-personal-earnings"] };
    localStorage.setItem(key, JSON.stringify({ ...layout, schedule: {
      predawn: { start: "00:00", greeting: "凌晨好" }, morning: { start: "06:00", greeting: "上午好" },
      noon: { start: "11:00", greeting: "中午好" }, afternoon: { start: "13:00", greeting: "下午好" },
      evening: { start: "18:00", greeting: "旧个人问候" },
    } }));
    onTestFinished(() => { vi.useRealTimers(); localStorage.removeItem(key); });
    renderLight(<WorkbenchPage />, { user: "admin" });
    expect(screen.getByRole("heading", { name: /^晚上好，/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "提号" })).toBeNull();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(layout);
    fireEvent.click(screen.getByRole("button", { name: "自定义工作台" }));
    expect(screen.queryByText(/欢迎语与/)).toBeNull();
    await saveLayout();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(layout);
  });

  it("手机工作台按当前登录账号显示个人问候语", async ({ onTestFinished }) => {
    vi.setSystemTime(new Date(2026, 11, 15, 23, 59));
    onTestFinished(() => { vi.useRealTimers(); });
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    vi.spyOn(sessionApi, "currentUser").mockImplementation(async () => sessionApi.currentDevUser() === "viewer"
      ? { id: 2, username: "viewer", display_name: "何二", role: "VIEWER", team_ids: [] }
      : { id: 1, username: "admin", display_name: "何一", role: "ADMIN", team_ids: [2] });
    vi.mocked(teamsApi.list).mockResolvedValue([{ id: 2, code: "T2", name: "运营团队", description: null, is_active: true }]);
    function Screen() {
      const { switchUser } = useSession();
      return <><WorkbenchPage /><button onClick={() => switchUser("viewer")}>切换账号</button></>;
    }
    renderLight(<Screen />, { user: "admin", syncDevUser: true });
    expect(await screen.findByText(/何一/)).toBeVisible();
    expect(screen.getByText("12月15日 星期二")).toBeVisible();
    vi.setSystemTime(new Date(2026, 11, 16, 0, 1));
    await act(async () => { fireEvent(window, new Event("focus")); });
    expect(screen.getByText("12月16日 星期三")).toBeVisible();
    expect(screen.getByRole("heading", { name: "凌晨好，何一" })).toBeVisible();
    expect(screen.queryByText("运营团队")).not.toBeInTheDocument();
    expect(teamsApi.list).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "切换账号" })); });
    expect(await screen.findByRole("heading", { name: "凌晨好，何二" })).toBeVisible();
    expect(screen.queryByText(/何一/)).not.toBeInTheDocument();
    expect(screen.queryByText("运营团队")).not.toBeInTheDocument();
  });

  it.each([
    ["coarse", "none", 390, /查看库存账号/],
    ["coarse", "hover", 390, /查看库存账号/],
    ["fine", "hover", 308, /查看库存账号/],
    ["fine", "none", 308, /查看库存账号/],
    ["fine", "none", 768, /查看库存账号/],
    ["fine", "hover", 768, /查看库存账号/],
  ] as const)("宽屏按指针 %s、悬停 %s 和视口高度 %i 展示员工库存入口", async (pointer, hover, height, name) => {
    const features = new Set(["(orientation: landscape)", `(pointer: ${pointer})`, `(hover: ${hover})`]);
    if (height <= 500) features.add("(max-height: 500px)");
    const base = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
      ...base, media, matches: media.split(",").some((branch) =>
        branch.trim().split(" and ").every((feature) => features.has(feature))),
    }));
    const onNavigate = vi.fn();
    renderLight(<WorkbenchPage onNavigate={onNavigate} />, { user: "employee" });
    fireEvent.click(await screen.findByRole("button", { name }));
    expect(onNavigate).toHaveBeenCalledWith("business", "inventory");
  });

  it("电脑工作台无报表权限时不展示收益卡片", async () => {
    renderLight(<WorkbenchPage />, { user: "employee" });
    expect(await screen.findByText("我的订单")).toBeVisible();
    expect(screen.getByText("我的客户数")).toBeVisible();
    expect(screen.queryByTestId("workbench-personal-earnings")).not.toBeInTheDocument();
  });

  it.each(["查看全部消息", "打开其他消息", "收起消息", "切换分类"])("手机消息中心查询分润期间%s并继续查看所选内容", async (step) => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    let finish!: (value: Awaited<ReturnType<typeof notificationsApi.pendingOrder>>) => void;
    vi.mocked(notificationsApi.pendingOrder).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [
      { id: 17, notification_type: "PROFIT_PENDING", title: "分润", message: "等待分润", entity_type: "order", entity_id: "HS0002", read_at: null },
      { id: 18, notification_type: "OTHER", title: "提醒", message: "另一条消息", entity_type: "other", entity_id: "18", read_at: null },
    ], next_cursor: null });
    vi.mocked(notificationsApi.markReadBatch).mockResolvedValue({ read_ids: [18], read_at: "2026-12-01", next_read_id: null });
    const navigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    if (step === "收起消息" || step === "切换分类") {
      fireEvent.click(await screen.findByRole("button", { name: "查看全部消息" }));
    }
    fireEvent.click(await screen.findByRole("button", { name: /等待分润/ }));
    expect(notificationsApi.pendingOrder).toHaveBeenCalledWith(17);
    if (step === "切换分类") fireEvent.click(screen.getByRole("tab", { name: "库存" }));
    else fireEvent.click(screen.getByRole("button", { name: step === "打开其他消息" ? /另一条消息/ : step }));
    await act(async () => { finish({ order_no: "HS0002", order_id: 22, notification_id: 17 }); });
    if (step === "切换分类") expect(screen.getByRole("tab", { name: "库存" })).toHaveAttribute("aria-selected", "true");
    else if (step === "打开其他消息") expect(await screen.findByRole("dialog")).toHaveTextContent("另一条消息");
    else expect(screen.getByRole("button", { name: step === "查看全部消息" ? "收起消息" : "查看全部消息" })).toBeVisible();
    expect(navigate).not.toHaveBeenCalled();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalledWith([17], "latest");
  });

  it.each([
    { user: "employee", second: "我的客户数" },
    { user: "admin", second: "我的收益" },
  ])("手机工作台按 $user 权限展示个人指标并打开对应的未读分润提醒", async ({ user, second }) => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
    }));
    vi.mocked(notificationsApi.pendingOrder).mockResolvedValue({ order_no: "HS0002", order_id: 22, notification_id: 17 });
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [
      { id: 18, title: "库存提醒", message: "库存账号已超期", notification_type: "INVENTORY_AGING", entity_type: "account", entity_id: "1" },
      { id: 17, title: "待配置分润", message: "HS0002 待配置分润", notification_type: "PROFIT_PENDING", entity_type: "order", entity_id: "22" },
      { id: 16, title: "合约提醒", message: "分期即将到期", entity_type: "contract", entity_id: "3" },
      { id: 15, title: "历史提醒", message: "更早的消息", entity_type: "order", entity_id: "4" },
    ], next_cursor: null });
    const navigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user });
    const reminder = await screen.findByRole("button", { name: /HS0002 待配置分润/ });
    expect(screen.getByText("我的订单")).toBeVisible();
    expect(screen.getByText(second)).toBeVisible();
    expect(screen.getByText("在库账号")).not.toBeVisible();
    expect(screen.queryByRole("tab", { name: "售出" })).toBeNull();
    expect(screen.getByRole("heading", { name: "最新" })).toBeVisible();
    const preview = screen.getByRole("region", { name: "最新消息" });
    expect(within(preview).getAllByRole("button", { name: /未读|已读/ }).map((row) => row.textContent)).toEqual([
      expect.stringContaining("库存账号已超期"), expect.stringContaining("HS0002 待配置分润"), expect.stringContaining("分期即将到期"),
    ]);
    expect(screen.queryByText("更早的消息")).toBeNull();
    fireEvent.click(reminder);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/business/ledger?allocation_order_id=22&notification_id=17&keyword=HS0002"));
    fireEvent.click(screen.getByText("查看业务总览"));
    expect(screen.getByText("在库账号")).toBeVisible();
    const toggleMessages = screen.getByRole("button", { name: "查看全部消息" });
    expect(toggleMessages).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggleMessages);
    expect(toggleMessages).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("tab", { name: "最新" })).toBeVisible();
    expect(await screen.findByRole("tab", { name: "售出" })).toBeVisible();
    expect(await screen.findByText("更早的消息")).toBeVisible();
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
  });
it("周期配置和默认汇总并行加载，配置确认后复用同一个请求", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    let finishSummary!: (value: Awaited<ReturnType<typeof workbenchApi.summary>>) => void;
    vi.mocked(optionSetsApi.get).mockReturnValue(new Promise((resolve) => { finishConfig = resolve; }));
    vi.mocked(workbenchApi.summary).mockReturnValue(new Promise((resolve) => { finishSummary = resolve; }));

    renderLight(<WorkbenchPage />, { user: "admin" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledWith(undefined));
    const orders = screen.getByTestId("workbench-personal-orders");
    expect(screen.getByText("正在更新业务指标…")).toHaveClass("ui-visually-hidden");
    expect(screen.getByRole("button", { name: "刷新业务总览" })).toBeDisabled();
    expect(within(orders).getByText("-")).toBeInTheDocument();
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "16" }] } as never); });
    expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
    await act(async () => { finishSummary(workbenchSummary({ period: currentReportPeriod(), personal_orders: 7 })); });
    expect(await within(orders).findByText("7")).toBeInTheDocument();
    expect(screen.queryByText("正在更新业务指标…")).toBeNull();
    expect(screen.getByRole("button", { name: "刷新业务总览" })).toBeEnabled();
    expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
  });

it("当期汇总耗尽网络重试后等待重连，周期配置就绪不重复发起整轮读取", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    let rejectSummary!: (error: unknown) => void;
    vi.mocked(optionSetsApi.get).mockReturnValue(new Promise(resolve => { finishConfig = resolve; }));
    vi.mocked(workbenchApi.summary).mockReturnValueOnce(new Promise((_, reject) => { rejectSummary = reject; }))
      .mockResolvedValue(workbenchSummary({ period: currentReportPeriod(), personal_orders: 7 }));
    renderLight(<WorkbenchPage />, { user: "admin" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledWith(undefined));
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "16" }] } as never); });
    const failure = Object.assign(new Error("offline"), { code: "ERR_NETWORK" });
    markReadExhausted(failure);
    await act(async () => { rejectSummary(failure); });
    expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new Event(connectionRestored)); });
    expect(await within(screen.getByTestId("workbench-personal-orders")).findByText("7")).toBeInTheDocument();
    expect(workbenchApi.summary).toHaveBeenCalledTimes(2);
  });

it("自定义周期配置返回前隐藏汇总，确认一致后不重复请求", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    vi.mocked(optionSetsApi.get).mockReturnValue(new Promise((resolve) => { finishConfig = resolve; }));
    const custom = currentReportPeriod(undefined, 10);
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary({ period: custom, personal_orders: 8 }));

    renderLight(<WorkbenchPage />, { user: "admin" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledWith(undefined));
    const orders = screen.getByTestId("workbench-personal-orders");
    expect(within(orders).getByText("-")).toBeInTheDocument();
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "10" }] } as never); });
    expect(await within(orders).findByText("8")).toBeInTheDocument();
    expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
  });

it("周期配置与预取汇总不一致时隐藏旧数据并重新请求", async () => {
    let finishConfig!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    let finishFresh!: (value: Awaited<ReturnType<typeof workbenchApi.summary>>) => void;
    vi.mocked(optionSetsApi.get).mockReturnValue(new Promise((resolve) => { finishConfig = resolve; }));
    vi.mocked(workbenchApi.summary)
      .mockResolvedValueOnce(workbenchSummary({ period: currentReportPeriod(), personal_orders: 99 }))
      .mockReturnValueOnce(new Promise((resolve) => { finishFresh = resolve; }));

    renderLight(<WorkbenchPage />, { user: "admin" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledWith(undefined));
    await act(async () => { finishConfig({ code: "BUSINESS_PERIOD", options: [{ value: "start_day", label: "10" }] } as never); });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(currentReportPeriod(undefined, 10)));
    const orders = screen.getByTestId("workbench-personal-orders");
    expect(within(orders).queryByText("99")).not.toBeInTheDocument();
    expect(within(orders).getByText("-")).toBeInTheDocument();
    await act(async () => { finishFresh(workbenchSummary({ period: currentReportPeriod(undefined, 10), personal_orders: 8 })); });
    expect(await within(orders).findByText("8")).toBeInTheDocument();
  });

it("旧周期汇总晚返回时不覆盖新周期的数据", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof workbenchApi.summary>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof workbenchApi.summary>>>((resolve) => { finishOld = resolve; });
    vi.mocked(workbenchApi.summary)
      .mockReturnValueOnce(oldRequest)
      .mockResolvedValueOnce(workbenchSummary({ period: previousReportPeriod(), personal_orders: 2 }));

    renderLight(<WorkbenchPage />, { user: "admin" });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(previousReportPeriod()));
    const orders = screen.getByTestId("workbench-personal-orders");
    expect(await within(orders).findByText("2")).toBeInTheDocument();

    await act(async () => { finishOld(workbenchSummary({ period: currentReportPeriod(), personal_orders: 99 })); await oldRequest; });
    expect(within(orders).getByText("2")).toBeInTheDocument();
    expect(within(orders).queryByText("99")).not.toBeInTheDocument();
  });

it("收益含待调整订单时显示状态并可进入明细", async () => {
    vi.mocked(workbenchApi.summary).mockResolvedValueOnce(workbenchSummary({
      period: currentReportPeriod(), personal_earnings: null, personal_earnings_pending: true,
    }));
    const navigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    const card = screen.getByTestId("workbench-personal-earnings");
    expect(await within(card).findByText("待处理")).toBeInTheDocument();
    fireEvent.click(card);
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining("tab=my-earnings"));
});

it("切换周期加载期间隐藏旧统计并暂停旧周期跳转", async () => {
    let finish!: (value: Awaited<ReturnType<typeof workbenchApi.summary>>) => void;
    const pending = new Promise<Awaited<ReturnType<typeof workbenchApi.summary>>>((resolve) => { finish = resolve; });
    vi.mocked(workbenchApi.summary)
      .mockResolvedValueOnce(workbenchSummary({ period: currentReportPeriod(), personal_orders: 7, personal_customers: 3, personal_earnings: "88.00" }))
      .mockReturnValueOnce(pending);
    const navigate = vi.fn();
    renderLight(<WorkbenchPage onWorkbenchNavigate={navigate} />, { user: "admin" });
    const orders = screen.getByTestId("workbench-personal-orders");
    const earnings = screen.getByTestId("workbench-personal-earnings");
    const customers = screen.getByTestId("workbench-personal-customers");
    const businessCards = ["workbench-inventory", "workbench-installments"].map((id) => screen.getByTestId(id));
    await within(orders).findByText("7");
    fireEvent.click(screen.getByRole("button", { name: "上期" }));
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenLastCalledWith(previousReportPeriod()));
    for (const card of [orders, earnings, customers, ...businessCards]) {
      expect(within(card).getByText("-")).toBeInTheDocument();
      expect(card).not.toHaveAttribute("role", "button");
      fireEvent.click(card);
    }
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => { finish(workbenchSummary({ period: previousReportPeriod(), personal_orders: 2 })); await pending; });
    expect(within(orders).getByText("2")).toBeInTheDocument();
    fireEvent.click(orders);
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining(`trade_date_from=${previousReportPeriod().from}`));
  });

it("工作台展示业务总览指标和业务提醒", async () => {
    // 先固定时钟，让模拟响应与页面使用同一业务期间。
    vi.setSystemTime(new Date(2026, 10, 25, 9));
    vi.mocked(workbenchApi.summary).mockResolvedValue(workbenchSummary({
      period: currentReportPeriod(),
      orders: { total_count: 2 },
      inventory: { account_count: 1, aging_count: 1, overdue_count: 1, cost_alert: { cost: "500.00", limit: "499.99" } },
      installments: { total_count: 1, overdue_count: 1 },
    }));

    const profile = vi.spyOn(sessionApi, "currentUser").mockResolvedValue({ id: 1, username: "admin", role: "admin", display_name: "张三" });
    try {
      renderLight(<WorkbenchPage />, { user: "admin", syncDevUser: true });
      expect(await screen.findByText(/当前库存成本.*已超过上限.*499[.]99/)).toBeVisible();
      expect(await screen.findByRole("heading", { name: "上午好，张三" })).toBeInTheDocument();
      for (const [hour, greeting] of [[11, "中午好"], [14, "下午好"], [18, "晚上好"], [0, "凌晨好"]] as const) {
        vi.setSystemTime(new Date(2026, 10, 25, hour));
        fireEvent(window, new Event("focus"));
        expect(screen.getByRole("heading", { name: `${greeting}，张三` })).toBeInTheDocument();
      }
    } finally {
      vi.useRealTimers();
      profile.mockRestore();
    }

    expect(screen.getByRole("button", { name: /售出库存账号/ })).toBeInTheDocument();
    const overview = await screen.findByRole("region", { name: "我的业务总览" });
    for (const [label, value] of [
      ["在库账号", "1"],
      ["订单总量", "2"],
      ["我的客户数", "0"],
      ["分期合约", "1"],
    ]) {
      const card = within(overview).getByText(label).closest(".ui-stat") as HTMLElement | null;
      expect(card).not.toBeNull();
      expect(await within(card!).findByText(value)).toBeInTheDocument();
    }
    const alerts = await screen.findByRole("region", { name: "我的消息" });
    expect(within(alerts).getByRole("tab", { name: "库存消息" })).toBeInTheDocument();
  });

it("查看消息标记已读时不重复加载业务总览", async () => {
    vi.mocked(notificationsApi.list).mockResolvedValue({ items: [
      { id: 1, notification_type: "PROFIT_PENDING", title: "分润提醒", message: "订单 HS1 待分润", entity_type: "order", entity_id: "HS1", created_at: "2026-11-20T08:30:00", read_at: null },
      { id: 2, notification_type: "INVENTORY_AGING", title: "库存提醒", message: "库存已超期", entity_type: "account", entity_id: "2", created_at: "2026-11-20T08:30:00", read_at: null },
    ], next_cursor: null });
    renderLight(<WorkbenchPage />, { user: "admin" });
    await screen.findByRole("button", { name: /订单 HS1 待分润/ });
    await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /订单 HS1 待分润/ }));
    expect(notificationsApi.markReadBatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /库存已超期/ }));
    expect(await screen.findByText("库存提醒")).toBeInTheDocument();
    expect(notificationsApi.markReadBatch).toHaveBeenCalledWith([2], "latest");
    expect(workbenchApi.summary).toHaveBeenCalledTimes(1);
  });


});

it("H5 工作台快捷入口默认双列等宽", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { resolve, dirname } = await import("node:path");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const css = readFileSync(resolve(root, "frontend/H5/workbench/H5Workbench.css"), "utf8");
  const { parse } = await import("postcss");
  const columns: string[] = [];
  parse(css).walkRules(rule => {
    if (rule.selectors.includes(".h5-workbench.workbench-page .ui-entry-row")) {
      rule.walkDecls("grid-template-columns", decl => { columns.push(decl.value.replace(/\s/g, "")); });
    }
  });
  expect(columns[columns.length - 1]).toBe("repeat(2,minmax(0,1fr))");
});
