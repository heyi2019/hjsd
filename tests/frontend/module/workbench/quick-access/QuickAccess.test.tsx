import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import { ROLE_PERMISSIONS } from "@/shared/state/session";
import { QuickAccess } from "@/workbench/quick-access/QuickAccess";
import { AiFinderConditions } from "@/workbench/quick-access/AiFinderConditions";
import { poolsApi } from "@/shared/api/pools.api";
import { employeesApi } from "@/shared/api/org.api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { aiFinderApi } from "@/shared/api/aiFinder.api";
import { appMessage } from "@/shared/ui/appFeedback";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { today } from "@/shared/lib/format";
import { optionSetsApi } from "@/shared/api/options.api";
import { OPTION_SET_SEED, seedOptionSets } from "@fixtures/optionSetsSeed";
import * as depositModal from "@/finance/deposits/DepositModal";
import * as studioModal from "@/finance/studio/StudioRegisterModal";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/deposits.api");
vi.mock("@/shared/api/aiFinder.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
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
  vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([]);
  vi.mocked(aiFinderApi.glossary.candidates.suggest).mockResolvedValue({} as never);
});

describe("QuickAccess 快捷入口", () => {
  it("只有 AI作图 权限时工具分组可用，其他工具保持隐藏", () => {
    const onWorkbenchNavigate = vi.fn();
    const prior = ROLE_PERMISSIONS.viewer;
    try {
      ROLE_PERMISSIONS.viewer = ["artwork.use"];
      renderLight(<QuickAccess onWorkbenchNavigate={onWorkbenchNavigate} />, { user: "viewer" });
      fireEvent.click(screen.getByRole("button", { name: "AI作图" }));
      expect(onWorkbenchNavigate).toHaveBeenCalledWith("/workbench/artwork");
      fireEvent.click(screen.getByRole("button", { name: "AI描述" }));
      expect(onWorkbenchNavigate).toHaveBeenCalledWith("/workbench/artwork/describe");
      expect(screen.queryByRole("button", { name: "AI 找号" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "AI获客分析" })).not.toBeInTheDocument();
    } finally {
      ROLE_PERMISSIONS.viewer = prior;
    }
  });

  it("仅有微信查看权限也能从工具进入 AI 获客分析", async () => {
    const onWorkbenchNavigate = vi.fn();
    renderLight(<QuickAccess onWorkbenchNavigate={onWorkbenchNavigate} />, { user: "viewer" });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "AI获客分析" }));
    expect(onWorkbenchNavigate).toHaveBeenCalledWith("/workbench/acquisition");
    expect(screen.queryByRole("button", { name: "AI 找号" })).not.toBeInTheDocument();
  });

  it.each(["押金", "工作室收支"] as const)("%s表单内容延迟挂载时不访问未连接的表单", async (kind) => {
    clearOptionSetsCache();
    seedOptionSets();
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([]);
    let resume!: () => void;
    let ready = false;
    const pending = new Promise<void>((resolve) => { resume = () => { ready = true; resolve(); }; });
    const Deposit = depositModal.DepositModal;
    const Studio = studioModal.StudioRegisterModal;
    const modal = kind === "押金"
      ? vi.spyOn(depositModal, "DepositModal").mockImplementation((props) => { if (!ready) throw pending; return <Deposit {...props} />; })
      : vi.spyOn(studioModal, "StudioRegisterModal").mockImplementation((props) => { if (!ready) throw pending; return <Studio {...props} />; });
    const errors = vi.spyOn(console, "error");
    try {
      renderLight(<QuickAccess />, { user: "admin" });
      fireEvent.click(screen.getByRole("button", { name: kind }));
      await waitFor(() => expect(modal).toHaveBeenCalled());
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
      expect(errors.mock.calls.flat().join(" ")).not.toContain("Instance created by `useForm` is not connected");
      await act(async () => { resume(); await pending; });
      expect(await screen.findByLabelText(kind === "押金" ? "占用金额" : "金额")).toBeInTheDocument();
      expect(errors.mock.calls.flat().join(" ")).not.toContain("Instance created by `useForm` is not connected");
    } finally {
      modal.mockRestore();
      errors.mockRestore();
    }
  });
  it("修改找号预算时拒绝超过两位小数", async () => {
    const onConfirm = vi.fn();
    renderLight(<AiFinderConditions initial={{ game: null, platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] }} pending={false} onConfirm={onConfirm} />, { user: "employee" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(screen.getByLabelText("预算上限（元）"), "1.234");
    await ui.click(screen.getByRole("button", { name: "按修改条件重新找号" }));
    expect(screen.getByText(/最多两位小数/)).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });
  it("修改条件重试失败后保留输入", async () => {
    const errors = vi.spyOn(console, "error");
    const filters = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.search).mockResolvedValueOnce({ filters, items: [], scanned: 0, matched: 0, ai_parsed: true, notice: null }).mockRejectedValueOnce(new Error("网络错误"));
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(within(dialog).getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多"), "王者");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    await ui.click(await within(dialog).findByRole("button", { name: "修改条件" }));
    await ui.clear(within(dialog).getByLabelText("预算上限（元）"));
    await ui.type(within(dialog).getByLabelText("预算上限（元）"), "2000");
    await ui.click(within(dialog).getByRole("button", { name: "按修改条件重新找号" }));
    expect(await within(dialog).findByText(/网络错误/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("预算上限（元）")).toHaveValue("2000");
    expect(errors.mock.calls.flat().join(" ")).not.toContain("NaN");
    errors.mockRestore();
  });
  it("直接找号后可修改识别条件重新搜索", async () => {
    const initial = { game: "王者荣耀", platform: "安卓QQ", region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: ["不可改实名"] };
    vi.mocked(aiFinderApi.search).mockResolvedValue({ filters: initial, items: [], scanned: 0, matched: 0, ai_parsed: true, notice: null });
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(within(dialog).getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多"), "王者猴子");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    await waitFor(() => expect(aiFinderApi.search).toHaveBeenCalledWith("王者猴子", 20, undefined));
    expect(await within(dialog).findByText(/扫描 0 个候选/)).toBeInTheDocument();
    expect(within(dialog).queryByText("确认识别条件")).not.toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "修改条件" }));
    expect(within(dialog).getByLabelText("预算上限（元）")).toHaveValue("3000");
    await ui.clear(within(dialog).getByLabelText("预算上限（元）"));
    await ui.type(within(dialog).getByLabelText("预算上限（元）"), "2000");
    await ui.clear(within(dialog).getByLabelText("需要包含"));
    await ui.type(within(dialog).getByLabelText("需要包含"), "孙悟空，天鹅之梦");
    await ui.click(within(dialog).getByRole("button", { name: "按修改条件重新找号" }));
    await waitFor(() => expect(aiFinderApi.search).toHaveBeenCalledWith("王者猴子", 20, expect.objectContaining({ price_max: 2000, keywords: ["孙悟空", "天鹅之梦"], exclude_keywords: ["不可改实名"] })));
  });
  it("AI 找号入口提供输入框，输入要求后展示筛选结果", async () => {
    vi.mocked(aiFinderApi.search).mockResolvedValue({
      filters: { game: "王者荣耀", platform: "安卓QQ", region: null, price_min: null, price_max: 3000, keywords: ["皮肤"], exclude_keywords: [] },
      items: [{ id: 1, title: "安卓QQ 默认服", price: "1888", sub_title: "皮肤数: 780", image: null, source_url: "https://yxjyzh.com/#/goods/detail?id=1", match_score: 100, matched_conditions: ["游戏:王者荣耀", "皮肤"], missed_conditions: [] }],
      scanned: 160, matched: 20, ai_parsed: true, notice: null,
    });
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(input, "王者荣耀 皮肤多");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    await waitFor(() => expect(aiFinderApi.search).toHaveBeenCalledWith("王者荣耀 皮肤多", 20, undefined));
    expect(await within(dialog).findByText(/扫描 160 个候选，命中 20 个/)).toBeInTheDocument();
    expect(within(dialog).getByText("100%")).toBeInTheDocument();
    expect(within(dialog).getByText(/命中 100%/)).toBeInTheDocument();
    expect(within(dialog).getByText("已命中：游戏:王者荣耀、皮肤")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "查看详情（不用跳站）" })).toBeInTheDocument();
  });
  it("模糊要求待核实时不显示百分百命中", async () => {
    vi.mocked(aiFinderApi.search).mockResolvedValue({
      filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: ["皮肤多", "全英雄"], exclude_keywords: [] },
      items: [{ id: 1, title: "安卓QQ", price: "1888", sub_title: "皮肤数: 499", skin_count: 499, image: null, source_url: "", match_score: null, matched_conditions: ["游戏:王者荣耀"], missed_conditions: [], unverified_conditions: ["皮肤多", "全英雄"] }],
      scanned: 1, matched: 1, ai_parsed: true, notice: null,
    });
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(within(dialog).getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多"), "王者皮肤多 全英雄");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    expect(await within(dialog).findByText("待核实：皮肤多、全英雄")).toBeInTheDocument();
    expect(within(dialog).queryByText(/命中 100%/)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/皮肤数: 499/)).toBeInTheDocument();
    expect(within(dialog).getByText("皮肤数量：499")).toBeInTheDocument();
    vi.mocked(aiFinderApi.detail).mockResolvedValueOnce({
      id: 1, game: "王者荣耀", area: "安卓QQ", server: "", price: "1888", status: "", title: "", description: "",
      cover: null, screenshots: [], properties: [], safety: [], listed_at: null, source_url: "",
      collections: [{ name: "英雄", owned: 125, total: 134, complete: false, terms: ["全英雄"] }],
    });
    await ui.click(within(dialog).getByRole("button", { name: "查看详情（不用跳站）" }));
    expect(await within(dialog).findByText("未满足：全英雄")).toBeInTheDocument();
    expect(within(dialog).getByText(/125.*134/)).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "收起详情" }));
    expect(within(dialog).getByText("待核实：皮肤多")).toBeInTheDocument();
    expect(within(dialog).getByText("未满足：全英雄")).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    expect(await within(dialog).findByText("待核实：皮肤多、全英雄")).toBeInTheDocument();
  });
  it("AI 找号零结果后改写命中时自动上报简称候选", async () => {
    const searchResult = (keywords: string[], matched: number) => ({
      filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords, exclude_keywords: [] },
      items: matched > 0 ? [{ id: 1, title: "安卓QQ", price: "100", sub_title: "英雄 瑶", image: null, source_url: "", match_score: 100, matched_conditions: ["瑶"], missed_conditions: [] }] : [],
      scanned: 160, matched, ai_parsed: false, notice: null,
    });
    vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([]);
    vi.mocked(aiFinderApi.glossary.candidates.suggest).mockResolvedValue({} as never);
    vi.mocked(aiFinderApi.search)
      .mockResolvedValueOnce(searchResult(["瑶瑶"], 0) as never)
      .mockResolvedValueOnce(searchResult(["瑶"], 3) as never);

    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });

    await ui.type(input, "王者荣耀 瑶瑶");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    await waitFor(() => expect(aiFinderApi.search).toHaveBeenCalledTimes(1));

    await ui.clear(input);
    await ui.type(input, "王者荣耀 瑶");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    await waitFor(() => expect(aiFinderApi.glossary.candidates.suggest).toHaveBeenCalledWith({
      alias: "瑶瑶", canonical: "瑶", game: "王者荣耀", type: "term",
    }));
  });
  it("从账号描述选中词后加入训练样本", async () => {
    vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([]);
    vi.mocked(aiFinderApi.glossary.candidates.suggest).mockResolvedValue({} as never);
    vi.mocked(aiFinderApi.search).mockResolvedValue({
      filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] },
      items: [{ id: 1, title: "安卓QQ", price: "100", sub_title: "皮肤数 天鹅之梦", image: null, source_url: "", match_score: 100, matched_conditions: [], missed_conditions: [] }],
      scanned: 160, matched: 1, ai_parsed: false, notice: null,
    } as never);
    const selection = vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "天鹅之梦",
    } as Selection);

    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(within(dialog).getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多"), "王者荣耀 天鹅");
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    expect(await within(dialog).findByText(/天鹅之梦/)).toBeInTheDocument();

    await ui.click(within(dialog).getByRole("button", { name: "学这个词" }));
    expect(within(dialog).getByRole("textbox", { name: "学习标准词" })).toHaveValue("天鹅之梦");
    await ui.type(within(dialog).getByRole("textbox", { name: "学习训练词" }), "天鹅");
    await ui.click(within(dialog).getByRole("button", { name: "加入训练" }));
    await waitFor(() => expect(aiFinderApi.glossary.candidates.suggest).toHaveBeenCalledWith({
      alias: "天鹅", canonical: "天鹅之梦", game: "王者荣耀", type: "item",
    }));
    selection.mockRestore();
  });
  it("AI 找号空输入时搜索按钮禁用", async () => {
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "开始找号" })).toBeDisabled();
  });
  it("押金入口直接登记业务押金", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(depositsApi.create).mockResolvedValue({} as never);
    renderLight(<QuickAccess />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: "押金" }));
    const amount = await screen.findByLabelText("占用金额", {}, { timeout: 10_000 });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(amount, "100");
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: "提交" }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledWith(expect.objectContaining({ pool_id: 1, ledger_type: "BUSINESS", amount: "100" }), expect.any(String)));
  });
  it("押金登记成功后回调失败仍关闭快捷入口并提示已保存", async () => {
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(depositsApi.create).mockResolvedValue({} as never);
    renderLight(<QuickAccess onCreated={() => { throw new Error("刷新失败"); }} />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: "押金" }));
    const amount = await screen.findByLabelText("占用金额", {}, { timeout: 10_000 });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(amount, "100");
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: "提交" }));
    await waitFor(() => expect(depositsApi.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(warning).toHaveBeenCalledWith("押金已保存，但刷新失败，请手动刷新"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    warning.mockRestore();
  });
  it("工作室收支入口直接打开登记弹窗", async () => {
    clearOptionSetsCache();
    seedOptionSets();
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    renderLight(<QuickAccess />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: /工作室收支/ }));
    const amount = await screen.findByLabelText("金额", {}, { timeout: 10_000 });
    const dialog = screen.getByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(within(dialog).getByRole("combobox", { name: "科目" }));
    await ui.click(await screen.findByTitle("房租"));
    await ui.type(amount, "100");
    await ui.click(within(dialog).getByRole("button", { name: "登记入账" }));
    await waitFor(() => expect(cashflowsApi.create).toHaveBeenCalledWith(expect.objectContaining({ pool_id: 1, direction: "OUT", ledger_type: "STUDIO", amount: "100" }), expect.any(String)));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it("工作室快捷登记使用默认账户、日期和科目提交", async () => {
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: OPTION_SET_SEED.map((set, index) => ({
      id: index + 1, ...set,
      options: set.options.map((option, optionIndex) => ({ ...option, is_default: set.code === "STUDIO_EXPENSE_ITEM" && optionIndex === 0 })),
    })) } as never);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    renderLight(<QuickAccess />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: /工作室收支/ }));
    const amount = await screen.findByLabelText("金额", {}, { timeout: 10_000 });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.type(amount, "100");
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: "登记入账" }));
    await waitFor(() => expect(cashflowsApi.create).toHaveBeenCalledWith(expect.objectContaining({
      pool_id: 1, occurred_on: today(), direction: "OUT", category: "房租", amount: "100",
    }), expect.any(String)));
  });
  it("工作室登记成功后完成回调异常仍关闭快捷入口", async () => {
    clearOptionSetsCache();
    seedOptionSets();
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    renderLight(<QuickAccess onCreated={() => { throw new Error("刷新失败"); }} />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: /工作室收支/ }));
    const amount = await screen.findByLabelText("金额", {}, { timeout: 10_000 });
    const dialog = screen.getByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(within(dialog).getByRole("combobox", { name: "科目" }));
    await ui.click(await screen.findByTitle("房租"));
    await ui.type(amount, "100");
    await ui.click(within(dialog).getByRole("button", { name: "登记入账" }));
    await waitFor(() => expect(cashflowsApi.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
  it.each(["押金", "工作室收支"] as const)("%s保存后异步完成回调失败仍提示并关闭", async (kind) => {
    const warning = vi.spyOn(appMessage, "warning").mockImplementation(() => undefined as never);
    clearOptionSetsCache();
    seedOptionSets();
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 1, code: "A", name: "经营账户", pool_type: "OPERATING", status: "ACTIVE", is_default: true, note: null }]);
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    vi.mocked(depositsApi.create).mockResolvedValue({} as never);
    vi.mocked(cashflowsApi.create).mockResolvedValue({} as never);
    renderLight(<QuickAccess onCreated={async () => { throw new Error("异步刷新失败"); }} />, { user: "admin" });
    fireEvent.click(screen.getByRole("button", { name: kind }));
    const amount = await screen.findByLabelText(kind === "押金" ? "占用金额" : "金额", {}, { timeout: 10_000 });
    const dialog = screen.getByRole("dialog");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    if (kind === "工作室收支") {
      await ui.click(within(dialog).getByRole("combobox", { name: "科目" }));
      await ui.click(await screen.findByTitle("房租"));
    }
    await ui.type(amount, "100");
    await ui.click(within(dialog).getByRole("button", { name: kind === "押金" ? "提交" : "登记入账" }));
    await waitFor(() => expect(kind === "押金" ? depositsApi.create : cashflowsApi.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(warning).toHaveBeenCalledWith(kind === "押金" ? "押金已保存，但刷新失败，请手动刷新" : "工作室收支已保存，但后续处理失败，请手动刷新"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    warning.mockRestore();
  });
  it("viewer 无 order.create → 看不到新建业务卡", async () => {
    await act(async () => {
      renderLight(<QuickAccess />, { user: "viewer" });
      await Promise.resolve();
    });
    // 无卡可点：给一帧让权限门控渲染完再断言（sync 渲染，无需 waitFor 数据）。
    expect(screen.queryByRole("button", { name: /自营·回收/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /工作室收支/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "押金" })).toBeNull();
  });

  it("点击回收账号卡直接打开回收登记弹窗（不跳转页面）", async () => {
    renderLight(<QuickAccess />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: /自营·回收/ }));
    const modal = await screen.findByText("新建回收订单", {}, { timeout: 10_000 });
    expect(modal.closest(".ant-modal-content")).toBeTruthy();
  });

  it.each([
    { user: "employee", entry: /查看库存账号/ },
    { user: "operator", entry: /售出库存账号/ },
  ])("$user 从对应入口进入库存中心", async ({ user, entry }) => {
    const onNavigate = vi.fn();
    renderLight(<QuickAccess onNavigate={onNavigate} />, { user });
    fireEvent.click(await screen.findByRole("button", { name: entry }));
    expect(onNavigate).toHaveBeenCalledWith("business", "inventory");
  });

  it("点击提号卡直接打开提号登记弹窗（不跳转页面）", async () => {
    renderLight(<QuickAccess />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "提号" }));
    const modal = await screen.findByText("新建提号订单", {}, { timeout: 10_000 });
    expect(modal.closest(".ant-modal-content")).toBeTruthy();
  });

  it("点「代挂」卡打开代挂登记弹窗", async () => {
    renderLight(<QuickAccess />, { user: "admin" });
    await screen.findByRole("button", { name: "代挂" });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "代挂" }));
    expect(await screen.findByText("新建代挂订单", {}, { timeout: 10_000 })).toBeInTheDocument();
  });
});
