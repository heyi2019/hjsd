import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { ROLE_PERMISSIONS } from "@/shared/state/session";
import { QuickAccess } from "@/workbench/quick-access/QuickAccess";
import { AiFinderConditions } from "@/workbench/quick-access/ai_finder/AiFinderConditions";
import { poolsApi } from "@/shared/api/pools.api";
import { employeesApi } from "@/shared/api/org.api";
import { cashflowsApi } from "@/shared/api/cashflows.api";
import { depositsApi } from "@/shared/api/deposits.api";
import { gameLearningApi } from "@/shared/api/gameLearning.api";
import { aiTrainingApi } from "@/shared/api/aiTraining.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { aiFinderApi } from "@/shared/api/aiFinder.api";
import { appMessage } from "@/shared/ui/appFeedback";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { today } from "@/shared/lib/format";
import { optionSetsApi } from "@/shared/api/options.api";
import { OPTION_SET_SEED, seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import * as depositModal from "@/finance/deposits/DepositModal";
import * as studioModal from "@/finance/studio/StudioRegisterModal";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/deposits.api");
vi.mock("@/shared/api/aiFinder.api");
vi.mock("@/shared/api/aiTraining.api");
vi.mock("@/shared/api/gameLearning.api");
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
  it("王者同区服同实名且指定英雄和皮肤相同才比价，展开详情改价后重排", async () => {
    const basis = { area: "安卓QQ", server: "默认服", identity: "可二次实名" };
    const match = { matched_conditions: ["小乔", "天鹅之梦"], missed_conditions: [], match_score: 100 };
    const items = ["1200.10", "999.99", "800", "700", "600", "500"].map((price, index) => ({
      ...match, id: index + 1, title: "测试号" + index, sub_title: "", price, skin_count: 400 + 50 * index,
      price_basis: [basis, basis, { ...basis, server: "28区" }, { ...basis, identity: "不可二次实名" }, null, basis][index],
      image: null, source_url: "", ...(index === 5 ? { match_score: null, unverified_conditions: ["小乔"] } : {}),
    }));
    vi.mocked(aiFinderApi.search).mockResolvedValueOnce({
      filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: ["小乔", "天鹅之梦"], exclude_keywords: [] },
      items, scanned: 6, matched: 6, ai_parsed: true, notice: null,
    });
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "王者小乔和天鹅之梦" } });
    fireEvent.click(dialog.getByRole("button", { name: "开始找号" }));
    await dialog.findByText(/同条件最低价/);
    expect(dialog.getAllByText(/同条件比价/)).toHaveLength(2);
    expect(dialog.getAllByText(/^测试号/)[0]).toHaveTextContent("测试号1");
    vi.mocked(aiFinderApi.detail).mockResolvedValueOnce({
      ...basis, id: 1, game: "王者荣耀", price: "990", status: "已上架", title: "", description: "",
      cover: null, screenshots: [], properties: [], safety: [], listed_at: null, source_url: "",
      verification: match, price_basis: basis,
    });
    fireEvent.click(dialog.getAllByRole("button", { name: /查看详情/ })[1]);
    await waitFor(() => expect(dialog.getAllByText(/^测试号/)[0]).toHaveTextContent("测试号0"));
    expect(dialog.getByText("990.00")).toBeInTheDocument();
  });
  it("无全匹配时仅推荐放宽偏好最少的账号，有全匹配时不放宽", async () => {
    const preferences = ["天鹅之梦", "皮肤偏好500个"];
    const filters = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null,
      keywords: ["必须:小乔", ...preferences], exclude_keywords: [] };
    const items = [preferences, ["天鹅之梦"], ["必须:小乔"], []].map((missed, i) => ({
      id: i + 1, title: "候选" + i, sub_title: "", price: "1100", image: null, source_url: "",
      match_score: [33, 67, 67, 100][i], matched_conditions: filters.keywords.filter(k => !missed.includes(k)),
      missed_conditions: missed, preferences,
    }));
    const response = { filters, items, scanned: 4, matched: 4, ai_parsed: true, notice: null };
    vi.mocked(aiFinderApi.search).mockResolvedValueOnce({ ...response, items: items.slice(0, 3) }).mockResolvedValueOnce(response);
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "王者必须小乔，最好天鹅之梦，最好有500个皮肤" } });
    fireEvent.click(dialog.getByRole("button", { name: "开始找号" }));
    expect(await dialog.findByText(/已放宽偏好：天鹅之梦$/)).toBeInTheDocument();
    expect(dialog.getAllByText(/已放宽偏好/)).toHaveLength(1);
    expect(dialog.getAllByText(/^候选/)[0]).toHaveTextContent("候选1");
    fireEvent.click(dialog.getByRole("button", { name: "开始找号" }));
    await dialog.findByText("候选3");
    expect(dialog.queryByText(/已放宽偏好/)).toBeNull();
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
    expect(aiFinderApi.detail).not.toHaveBeenCalled();
    vi.mocked(aiFinderApi.detail).mockResolvedValueOnce({
      id: 1, game: "王者荣耀", area: "安卓QQ", server: "", price: "1888", status: "", title: "", description: "",
      cover: null, screenshots: [], properties: [], safety: [], listed_at: null, source_url: "",
      collections: [{ name: "英雄", owned: 125, total: 134, complete: false, terms: ["全英雄"] }],
      verification: { matched_conditions: ["游戏:王者荣耀"], missed_conditions: ["全英雄"], unverified_conditions: ["皮肤多"], match_score: null },
    });
    await ui.click(within(dialog).getByRole("button", { name: "查看详情（不用跳站）" }));
    expect(await within(dialog).findByText("未满足：全英雄")).toBeInTheDocument();
    expect(aiFinderApi.detail).toHaveBeenCalledWith(1, {
      matched_conditions: ["游戏:王者荣耀"], missed_conditions: [], unverified_conditions: ["皮肤多", "全英雄"],
    });
    expect(within(dialog).getByText(/125.*134/)).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "收起详情" }));
    expect(within(dialog).getByText("待核实：皮肤多")).toBeInTheDocument();
    expect(within(dialog).getByText("未满足：全英雄")).toBeInTheDocument();
    await ui.click(within(dialog).getByRole("button", { name: "开始找号" }));
    expect(await within(dialog).findByText("待核实：皮肤多、全英雄")).toBeInTheDocument();
  });
  it("账号卡片和最高命中度均使用后端图鉴复核的得分", async () => {
    const missed = ["典藏", "瑶", "武则天", "貂蝉", "孙尚香", "鲁班", "赵云"];
    vi.mocked(aiFinderApi.search).mockResolvedValueOnce({
      filters: { game: null, platform: null, region: null, price_min: null, price_max: null, keywords: ["全皮", ...missed], exclude_keywords: [] },
      items: [{ id: 2, title: "账号", price: "100", sub_title: "", image: null, source_url: "", match_score: null,
        matched_conditions: [], missed_conditions: missed, unverified_conditions: ["全皮"] }],
      scanned: 1, matched: 1, ai_parsed: true, notice: null,
    });
    vi.mocked(aiFinderApi.detail).mockResolvedValueOnce({
      id: 2, game: "王者荣耀", area: "", server: "", price: "100", status: "", title: "", description: "",
      cover: null, screenshots: [], properties: [], safety: [], listed_at: null, source_url: "",
      collections: [{ name: "皮肤", owned: 900, total: 900, complete: true, terms: ["全皮"] }],
      verification: { matched_conditions: ["全皮"], missed_conditions: missed, unverified_conditions: [], match_score: 12 },
    });
    renderLight(<QuickAccess mobile />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByPlaceholderText("例如：王者荣耀 安卓QQ 3000以内 皮肤多"), { target: { value: "全皮" } });
    fireEvent.click(dialog.getByRole("button", { name: "开始找号" }));
    fireEvent.click(await dialog.findByRole("button", { name: "查看详情（不用跳站）" }));
    expect(await dialog.findByText("命中 12%")).toBeInTheDocument();
    expect(dialog.getByText("12%")).toBeInTheDocument();
    expect(dialog.queryByText(/部分要求待核实/)).toBeNull();
    expect(aiFinderApi.detail).toHaveBeenCalledTimes(1);
  });
  it("AI 找号改写命中后不再自动送训或展示学词入口", async () => {
    const searchResult = (keywords: string[], matched: number) => ({
      filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords, exclude_keywords: [] },
      items: matched > 0 ? [{ id: 1, title: "安卓QQ", price: "100", sub_title: "英雄 瑶", image: null, source_url: "", match_score: 100, matched_conditions: ["瑶"], missed_conditions: [] }] : [],
      scanned: 160, matched, ai_parsed: false, notice: null,
    });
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
    expect(await within(dialog).findByText("已命中：瑶")).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "学这个词" })).toBeNull();
    expect(aiTrainingApi.create).not.toHaveBeenCalled();
  });
  it("修改找号条件后以原识别结果和新条件提交专项纠正", async () => {
    vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 8, name: "王者荣耀", value: "game_8", is_active: true, is_default: true, sort_order: 0 }]);
    const initial = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: ["天鹅"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.search).mockImplementation(async (_text, _limit, conditions) => ({
      filters: conditions ?? initial, items: [], scanned: 0, matched: 0, ai_parsed: !conditions, notice: null,
    }));
    renderLight(<QuickAccess />, { user: "employee" });
    fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
    fireEvent.change(await screen.findByPlaceholderText(/例如：王者荣耀/), { target: { value: "王者荣耀 天鹅" } });
    fireEvent.click(screen.getByRole("button", { name: "开始找号" }));
    fireEvent.click(await screen.findByRole("button", { name: "修改条件" }));
    fireEvent.change(screen.getByLabelText("需要包含"), { target: { value: "天鹅之梦" } });
    fireEvent.click(screen.getByRole("button", { name: "按修改条件重新找号" }));
    await screen.findByText("王者荣耀 · 天鹅之梦");
    fireEvent.click(screen.getByRole("button", { name: "找号纠正" }));
    const submit = screen.getByRole("button", { name: "保存并生效" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await screen.findByText(/找号反馈已保存并生效/);
    expect(aiTrainingApi.create).toHaveBeenCalledWith("finder", {
      game_id: 8, feedback: "correct", input: "王者荣耀 天鹅", output: "王者荣耀 · 天鹅", correction: "王者荣耀 · 天鹅之梦",
    }, expect.any(String));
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
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认占用" }));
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
    await ui.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认占用" }));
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
    await ui.click(within(dialog).getByRole("button", { name: kind === "押金" ? "确认占用" : "登记入账" }));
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

it("找号采纳将原话和识别条件提交到对应游戏专项", async () => {
  vi.mocked(gameTypesApi.list).mockResolvedValue([{ id: 8, name: "王者荣耀", value: "game_8", is_active: true, is_default: true, sort_order: 0 }]);
  vi.mocked(aiFinderApi.search).mockResolvedValue({
    filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 2000, keywords: ["孙悟空"], exclude_keywords: [] },
    items: [], scanned: 0, matched: 0, ai_parsed: true, notice: null,
  });
  renderLight(<QuickAccess />, { user: "employee" });
  fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
  fireEvent.change(await screen.findByPlaceholderText(/例如：王者荣耀/), { target: { value: "王者荣耀猴子两千内" } });
  fireEvent.click(screen.getByRole("button", { name: "开始找号" }));
  fireEvent.click(await screen.findByRole("button", { name: "找号采纳" }));
  const submit = screen.getByRole("button", { name: "保存并生效" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await screen.findByText(/找号反馈已保存并生效/);
  expect(aiTrainingApi.create).toHaveBeenCalledWith("finder", {
    input: "王者荣耀猴子两千内", game_id: 8, output: "王者荣耀 · 2000元以内 · 孙悟空", correction: "", feedback: "adopt",
  }, expect.any(String));
});

it("找号直接教给知识库，皮肤按游戏选择英雄，保存重试复用请求键", async () => {
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 8, name: "王者荣耀", value: "game_8", is_active: true, is_default: true, sort_order: 0 },
    { id: 9, name: "光遇", value: "game_9", is_active: true, is_default: false, sort_order: 1 },
  ]);
  vi.mocked(aiFinderApi.search).mockResolvedValue({
    filters: { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: ["凤求凰"], exclude_keywords: [] },
    items: [], scanned: 0, matched: 0, ai_parsed: true, notice: null,
  });
  vi.mocked(gameLearningApi.heroes).mockResolvedValue([{ id: 2, name: "李白" }]);
  vi.mocked(gameLearningApi.learn).mockRejectedValueOnce(new Error("暂时无法学习")).mockResolvedValue({ created: 0, updated: 1, unchanged: 0 });
  renderLight(<QuickAccess />, { user: "employee" });
  fireEvent.click(screen.getByRole("button", { name: "AI 找号" }));
  fireEvent.change(await screen.findByPlaceholderText(/例如：王者荣耀/), { target: { value: "王者荣耀凤求凰" } });
  fireEvent.click(screen.getByRole("button", { name: "开始找号" }));
  fireEvent.click(await screen.findByRole("button", { name: "找号教给知识库" }));
  expect(await screen.findByLabelText("资料标准名")).toHaveValue("");
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "资料类别" }));
  fireEvent.click(await screen.findByText("皮肤"));
  expect(gameLearningApi.heroes).toHaveBeenCalledWith(8);
  fireEvent.change(screen.getByLabelText("资料标准名"), { target: { value: "凤求凰" } });
  fireEvent.change(screen.getByLabelText("资料别名"), { target: { value: "大白鸟、 大白鸟，凤凰" } });
  const submit = screen.getByRole("button", { name: "保存并生效" });
  expect(submit).toBeDisabled();
  fireEvent.mouseDown(screen.getByRole("combobox", { name: "所属英雄" }));
  fireEvent.click(await screen.findByText("李白"));
  fireEvent.click(submit);
  fireEvent.click(submit);
  await screen.findByText(/暂时无法学习/);
  expect(gameLearningApi.learn).toHaveBeenCalledTimes(1);
  fireEvent.click(submit);
  await screen.findByText(/公共知识已保存并生效/);
  expect(gameLearningApi.learn).toHaveBeenCalledWith(8, "finder", [
    { kind: "skin", name: "凤求凰", aliases: ["大白鸟", "凤凰"], hero_id: 2 },
  ], expect.any(String));
  expect(vi.mocked(gameLearningApi.learn).mock.calls[0]).toEqual(vi.mocked(gameLearningApi.learn).mock.calls[1]);
  expect(aiTrainingApi.create).not.toHaveBeenCalled();
});
