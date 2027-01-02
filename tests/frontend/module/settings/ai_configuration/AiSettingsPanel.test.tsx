// AIFINDER-01 设置中的找号话术、评测与获客配置。
import { MemoryRouter } from "react-router-dom";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { aiSearchConfigurationApi } from "@/shared/api/aiSearchConfiguration.api";
import { aiFinderApi } from "@/shared/api/aiFinder.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { wechatApi } from "@/shared/api/wechat.api";
import { AiSettingsPanel } from "@/settings/ai_configuration/AiSettingsPanel";
import { downloadBlob } from "@/shared/api/download";
import { artworkSettings } from "@/shared/api/artwork.api";

vi.mock("@/shared/api/aiFinder.api");
vi.mock("@/shared/api/wechat.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/aiConfiguration.api");
vi.mock("@/shared/api/aiSearchConfiguration.api");
vi.mock("@/shared/api/artwork.api", () => ({
  artworkSettings: vi.fn(async (path: string) => {
    if (path === "devices") return [];
    if (path === "configuration") return { revision: 0, mode: "CLOUD", providers: {}, models: [] };
    if (path === "model-selection") return {
      revision: "1", default_model: "未配置", choices: [],
      values: { acquisition: "", artwork: "", description: "", finder: "" },
    };
    throw new Error(`未配置的作图设置请求：${path}`);
  }),
}));
vi.mock("@/shared/api/orders-api/list-columns", () => ({ listColumnsApi: { all: async () => [] } }));
vi.mock("@/shared/api/orders-api/order-form-fields", () => ({
  orderFormFieldsApi: { list: async () => [], listSectionLabels: async () => ({}) },
}));
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/download");
vi.mock("@/shared/api/aiTraining.api", () => ({ aiTrainingApi: { list: async () => null } }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 0, business_types: [] });
  vi.mocked(aiFinderApi.samples.list).mockResolvedValue([]);
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_001", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true, channel_regions: [] },
  ] as never);
});

describe("AI 配置与话术训练", () => {
  it("功能模型加载期间保持提示，失败后可重试并显示真实配置", async () => {
    let reject!: (reason: Error) => void;
    const pending = new Promise<never>((_, fail) => { reject = fail; });
    vi.mocked(artworkSettings).mockImplementationOnce(() => pending);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    expect(screen.getByRole("status", { name: "正在加载功能模型…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑功能模型" })).not.toBeInTheDocument();
    await act(async () => reject(new Error("模型读取失败")));
    expect(await screen.findByText("模型读取失败")).toBeInTheDocument();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("button", { name: "编辑功能模型" })).toBeEnabled();
  });
  it("找号网址禁止携带凭据，切换前保护未保存修改", async () => {
    vi.mocked(aiSearchConfigurationApi.get).mockResolvedValue({ website_url: "" });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    const field = await screen.findByPlaceholderText("https://example.com/");
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await ui.type(field, "https://user@example.com/");
    await ui.click(screen.getByRole("button", { name: "保存网址" }));
    expect(await screen.findByText(/且不能包含账号密码/)).toBeInTheDocument();
    expect(aiSearchConfigurationApi.save).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("tab", { name: /AI 接入$/ }));
    await ui.click(await screen.findByText("继续编辑"));
    expect(field).toHaveValue("https://user@example.com/");
    const tab = screen.getByRole("tab", { name: /AI 接入$/ });
    tab.focus();
    await ui.keyboard("{Enter}");
    await ui.click(await screen.findByText("继续编辑"));
    expect(field).toHaveValue("https://user@example.com/");
    tab.focus();
    await ui.keyboard("[Space]");
    await ui.click(await screen.findByText("放弃并离开"));
    await waitFor(() => expect(screen.getByRole("tab", { name: /AI 接入$/ })).toHaveAttribute("aria-selected", "true"));
  });

  it("无 AI 管理权限不加载找号配置和用量", () => {
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "viewer" });
    expect(screen.queryByRole("tab", { name: "AI 找号" })).not.toBeInTheDocument();
    expect(aiSearchConfigurationApi.get).not.toHaveBeenCalled();
    expect(wechatApi.aiUsage).not.toHaveBeenCalled();
  });

  it("AI 用量单独成页并显示调用明细", async () => {
    vi.mocked(wechatApi.aiUsage).mockResolvedValue({ price_version: "test", by_operation: [], totals: { calls: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0, cached_tokens: 0, voice_duration_ms: 0, estimated_yuan: "0", unknown_calls: 0, unpriced_calls: 0 }, recent: [] });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 用量" }));
    expect(await screen.findByText("暂无调用记录")).toBeInTheDocument();
    expect(screen.getByText("调用明细")).toBeInTheDocument();
    await ui.type(screen.getByPlaceholderText("完整模型名称"), "deepseek-flash");
    await ui.click(screen.getByRole("button", { name: "筛选模型" }));
    await waitFor(() => expect(wechatApi.aiUsage).toHaveBeenLastCalledWith(undefined, { model: "deepseek-flash" }));
  });
  it("AI 获客支持新增业务分类与关键词并按版本保存", async () => {
    vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 3, business_types: [{ code: "BUY", label: "买号", enabled: true, keywords: [] }] });
    const save = vi.mocked(wechatApi.saveLeadRules).mockResolvedValue({ revision: 4, business_types: [{ code: "BUY", label: "买号", enabled: true, keywords: [] }, { code: "RENT", label: "租号", enabled: true, keywords: ["租赁", "短租"] }] });
    vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false });
    vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 获客" }));
    expect(await screen.findByRole("switch", { name: "语音转写" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "图片识别" })).toBeInTheDocument();
    expect(await screen.findByRole("switch", { name: "自动分析" })).toBeInTheDocument();
    await ui.click(await screen.findByRole("button", { name: "新增业务分类" }));
    await ui.type(screen.getByLabelText("分类编码 2"), "BUY");
    expect(screen.getByLabelText("分类编码 2")).not.toBeDisabled();
    await ui.clear(screen.getByLabelText("分类编码 2"));
    await ui.type(screen.getByLabelText("分类编码 2"), "RENT");
    await ui.type(screen.getByLabelText("分类名称 2"), "租号");
    await ui.type(screen.getByLabelText("分类关键词 2"), "租赁，短租");
    await ui.click(screen.getByRole("button", { name: "保存获客规则" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(3, [
      { code: "BUY", label: "买号", enabled: true, keywords: [] },
      { code: "RENT", label: "租号", enabled: true, keywords: ["租赁", "短租"] },
    ]));
    await ui.hover(screen.getByRole("button", { name: "获客分类规则说明" }));
    expect(await screen.findByText(/仅影响之后新建的分析任务/)).toBeInTheDocument();
    expect(screen.getByText(/编码以大写英文字母开头/)).toBeInTheDocument();
  });

  it("获客规则保存冲突时保留输入并显示原因", async () => {
    vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 3, business_types: [{ code: "BUY", label: "买号", enabled: true, keywords: [] }] });
    vi.mocked(wechatApi.saveLeadRules).mockRejectedValue(new Error("获客规则已更改，请重新读取"));
    vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false });
    vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 获客" }));
    const label = await screen.findByLabelText("分类名称 1");
    await ui.clear(label);
    await ui.type(label, "买号新名称");
    await ui.click(screen.getByRole("button", { name: "保存获客规则" }));
    expect(await screen.findByText("获客规则已更改，请重新读取")).toBeInTheDocument();
    expect(label).toHaveValue("买号新名称");
  });

  it("删除话术样本前说明影响，取消不会删除", async () => {
    const expected = { game: null, platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([{ id: "one", requirement: "王者找号", purpose: "test", status: "approved", version: 1, expected }]);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    await ui.click(await screen.findByRole("button", { name: "删除样本" }));
    expect(screen.getByText(/删除后无法恢复/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认删除" })).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(aiFinderApi.samples.remove).not.toHaveBeenCalled();
  });
  it("AI 识别填写需确认，结果供人工核对且不会自动保存", async () => {
    const suggested = { game: "王者荣耀", platform: "安卓QQ", region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: ["封号"] };
    vi.mocked(aiFinderApi.samples.suggest).mockResolvedValue(suggested);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    await ui.click(await screen.findByRole("button", { name: "新增话术样本" }));
    await ui.type(screen.getByLabelText("找号原话"), "王者安卓QQ三千以内要猴子不要封号");
    await ui.click(screen.getByRole("button", { name: "AI 识别填写" }));
    expect(aiFinderApi.samples.suggest).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "确认识别" }));
    await waitFor(() => expect(screen.getByLabelText("游戏")).toHaveValue("王者荣耀"));
    expect(screen.getByLabelText("需要包含（逗号分隔）")).toHaveValue("孙悟空");
    expect(screen.getByLabelText("需要排除（逗号分隔）")).toHaveValue("封号");
    expect(aiFinderApi.samples.create).not.toHaveBeenCalled();
  });
  it("找号训练页签独立翻页，批量评测跨页勾选并保留话术草稿", async () => {
    const expected = { game: null, platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue(Array.from({ length: 12 }, (_, i) => ({
      id: String(i), requirement: `测试话术${i + 1}`, purpose: "test" as const, status: "approved" as const, version: 1, expected,
    })));
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const tab = (name: string) => ui.click(screen.getByRole("tab", { name }));
    await tab("专项训练");
    expect(screen.getByRole("tab", { name: "训练样本" })).toHaveAttribute("aria-selected", "true");
    await tab("话术样本");
    expect(await screen.findByText(/测试话术10 ·/)).toBeVisible();
    expect(screen.queryByText(/测试话术11 ·/)).toBeNull();
    await ui.click(within(screen.getByLabelText("话术样本分页")).getByTitle("2"));
    await tab("批量评测");
    await ui.click(screen.getByRole("checkbox", { name: "选择评测 测试话术1" }));
    await ui.click(within(screen.getByLabelText("批量评测分页")).getByTitle("2"));
    await ui.click(screen.getByRole("checkbox", { name: "选择评测 测试话术11" }));
    expect(screen.getByText(/已选 2 条/)).toBeVisible();
    await tab("话术样本");
    expect(screen.getByText(/测试话术11 ·/)).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "新增话术样本" }));
    await ui.type(screen.getByLabelText("找号原话"), "未保存草稿");
    await tab("训练样本");
    await tab("话术样本");
    expect(screen.getByLabelText("找号原话")).toHaveValue("未保存草稿");
    expect(aiFinderApi.samples.evaluate).not.toHaveBeenCalled();
  });

  it("相似话术超过一页时可查看后续结果", async () => {
    const expected = { game: null, platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "base", requirement: "王者安卓QQ三千内要猴子天鹅", purpose: "train", status: "approved", version: 1, expected },
      ...Array.from({ length: 21 }, (_, i) => ({ id: `test-${i}`, requirement: `王者安卓QQ三千内要猴子天鹅${i}`, purpose: "test" as const, status: "approved" as const, version: 1, expected })),
    ]);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "相似话术" }));
    await ui.click(screen.getByRole("button", { name: "检查跨组相似话术" }));
    await ui.click(within(await screen.findByLabelText("跨组相似话术检查结果")).getByTitle("3"));
    expect(within(screen.getByLabelText("跨组相似话术检查结果")).getByText(/天鹅20/)).toBeInTheDocument();
  });
  it("手动检查跨组近似话术，保留样本供人工判断", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "train", requirement: "王者安卓QQ三千内要猴子", purpose: "train", status: "approved", version: 1, expected },
      { id: "test", requirement: "王者安卓QQ三千内要猴子和天鹅", purpose: "test", status: "approved", version: 1, expected },
      { id: "same", requirement: "王者安卓QQ三千内要猴子和鲁班", purpose: "train", status: "approved", version: 1, expected },
    ]);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "相似话术" }));
    await ui.click(screen.getByRole("button", { name: "检查跨组相似话术" }));
    const region = screen.getByLabelText("跨组相似话术检查结果");
    expect(within(region).getByText(/训练集.*王者安卓QQ三千内要猴子.*测试集.*王者安卓QQ三千内要猴子和天鹅/)).toBeInTheDocument();
    expect(within(region).queryByText(/训练集.*王者安卓QQ三千内要猴子.*训练集/)).not.toBeInTheDocument();
    expect(aiFinderApi.samples.update).not.toHaveBeenCalled();
    expect(aiFinderApi.samples.remove).not.toHaveBeenCalled();
  });
  it("训练数据按组导出且只包含已启用样本", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "one", requirement: "王者找猴子", purpose: "train", status: "approved", version: 2, expected },
      { id: "pending", requirement: "待审核", purpose: "train", status: "pending", version: 1, expected },
      { id: "legacy", requirement: "历史沿用", purpose: "train", status: "legacy", version: 1, expected },
      { id: "test", requirement: "测试原话", purpose: "test", status: "approved", version: 1, expected },
    ]);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    await screen.findByText(/王者找猴子/);
    await ui.click(screen.getByRole("button", { name: "导出训练集" }));
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledOnce());
    const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0];
    expect(filename).toMatch(/训练集.*\.jsonl$/);
    const content = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob); });
    const rows = content.trim().split("\n").map((line) => JSON.parse(line));
    expect(rows).toEqual([{ id: "one", version: 2, purpose: "train", requirement: "王者找猴子", expected }]);
    expect(aiFinderApi.samples.list).toHaveBeenCalledTimes(2);
  });
  it("导出前重新核验启用状态，已撤回的样本不导出", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    const sample = { id: "one", requirement: "王者找号", purpose: "train" as const, status: "approved" as const, version: 1, expected };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValueOnce([sample]).mockResolvedValueOnce([{ ...sample, status: "pending", version: 2 }]);
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    await screen.findByText(/王者找号/);
    await ui.click(screen.getByRole("button", { name: "导出训练集" }));
    await waitFor(() => expect(aiFinderApi.samples.list).toHaveBeenCalledTimes(2));
    expect(downloadBlob).not.toHaveBeenCalled();
  });
  it("批量评测可导出可查看的报告并保留模型与逐项结果", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([{ id: "one", requirement: "=王者找猴子", purpose: "test", status: "approved", version: 1, expected }]);
    vi.mocked(aiFinderApi.samples.evaluate).mockResolvedValue({ sample_id: "one", success: true, elapsed_ms: 100, expected, actual: { ...expected, price_max: 2000 }, fields: { game: true, price_max: false }, notice: null, status: "success", sample_version: 1, purpose: "test", whole_match: false, model_signature: "snapshot-one" });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "批量评测" }));
    await ui.click(await screen.findByRole("checkbox", { name: "选择评测 =王者找猴子" }));
    await ui.click(screen.getByRole("button", { name: "开始批量评测" }));
    await ui.click(await screen.findByRole("button", { name: "确认开始评测" }));
    await screen.findByText(/全句一致 0\/1/);
    await ui.click(screen.getByRole("button", { name: "导出本组报告" }));
    expect(downloadBlob).toHaveBeenCalledOnce();
    const [blob, filename] = vi.mocked(downloadBlob).mock.calls[0];
    expect(filename).toMatch(/测试集.*\.csv$/);
    const content = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob); });
    expect(content).toContain("'=王者找猴子");
    expect(content).toContain("snapshot-one");
    expect(content).toContain("3000");
    expect(content).toContain("2000");
  });
  it("历史停用样本可以查看标准条件并启用，旧评测样本归入测试组", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "one", requirement: "王者找猴子", purpose: "train", status: "pending", version: 1, expected },
      { id: "old", requirement: "历史评测", purpose: "eval", version: 1, expected },
    ]);
    vi.mocked(aiFinderApi.samples.review).mockResolvedValue({ id: "one", requirement: "王者找猴子", purpose: "train", status: "approved", version: 2, expected });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    expect(await screen.findByText(/王者找猴子/)).toBeInTheDocument();
    expect(screen.getByText(/历史评测 · 测试集 · 历史沿用/)).toBeInTheDocument();
    const sample = screen.getByText(/王者找猴子/).parentElement!;
    expect(within(sample).getByText(/需要包含：孙悟空/)).toBeInTheDocument();
    await ui.click(within(sample).getByRole("button", { name: "启用话术" }));
    await waitFor(() => expect(aiFinderApi.samples.review).toHaveBeenCalledWith("one", 1, "approved"));
  });
  it("批量评测须确认费用，逐项执行并可停止后续请求", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "one", requirement: "测试一", purpose: "test", status: "approved", version: 1, expected },
      { id: "two", requirement: "测试二", purpose: "test", status: "approved", version: 2, expected },
    ]);
    let finish!: (value: Awaited<ReturnType<typeof aiFinderApi.samples.evaluate>>) => void;
    vi.mocked(aiFinderApi.samples.evaluate).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "批量评测" }));
    await ui.click(await screen.findByRole("checkbox", { name: "选择评测 测试一" }));
    await ui.click(screen.getByRole("checkbox", { name: "选择评测 测试二" }));
    await ui.click(screen.getByRole("button", { name: "开始批量评测" }));
    expect(aiFinderApi.samples.evaluate).not.toHaveBeenCalled();
    expect(await screen.findByText(/将逐条发送 2 条样本及相关词库至所选找号模型/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认开始评测" }));
    await waitFor(() => expect(aiFinderApi.samples.evaluate).toHaveBeenCalledTimes(1));
    expect(aiFinderApi.samples.evaluate).toHaveBeenCalledWith("one", 1);
    await ui.click(screen.getByRole("button", { name: "停止后续评测" }));
    finish({ sample_id: "one", success: true, elapsed_ms: 100, expected, actual: expected, fields: {}, notice: null, status: "success", sample_version: 1, purpose: "test", whole_match: true, model_signature: "same" });
    expect(await screen.findByText(/已停止，未开始的样本未发送/)).toBeInTheDocument();
    expect(aiFinderApi.samples.evaluate).toHaveBeenCalledTimes(1);
  });
  it("成功的样本默认不重复评测，清空本组结果后可手动重跑", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([{ id: "one", requirement: "重复评测样本", purpose: "test", status: "approved", version: 1, expected }]);
    vi.mocked(aiFinderApi.samples.evaluate).mockResolvedValue({ sample_id: "one", success: true, elapsed_ms: 100, expected, actual: expected, fields: { game: true }, notice: null, status: "success", sample_version: 1, purpose: "test", whole_match: true, model_signature: "same" });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "批量评测" }));
    await ui.click(await screen.findByRole("checkbox", { name: "选择评测 重复评测样本" }));
    await ui.click(screen.getByRole("button", { name: "开始批量评测" }));
    await ui.click(await screen.findByRole("button", { name: "确认开始评测" }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "选择评测 重复评测样本" })).toBeDisabled());
    expect(screen.getByText(/全句一致 1\/1/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "清空本组结果" }));
    await ui.click(await screen.findByRole("button", { name: "确认清空" }));
    expect(screen.getByRole("checkbox", { name: "选择评测 重复评测样本" })).toBeEnabled();
    expect(aiFinderApi.samples.evaluate).toHaveBeenCalledTimes(1);
  });
  it("评测区分失败和失效，不合并不同配置的正确率", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue(["甲", "乙", "丙", "丁"].map((name, index) => ({ id: String(index), requirement: name, purpose: "test" as const, status: "approved" as const, version: 1, expected })));
    const response = (id: string, signature: string) => ({ sample_id: id, success: true, elapsed_ms: 100, expected, actual: expected, fields: { game: true }, notice: null, status: "success" as const, sample_version: 1, purpose: "test" as const, whole_match: true, model_signature: signature });
    vi.mocked(aiFinderApi.samples.evaluate)
      .mockResolvedValueOnce(response("0", "first"))
      .mockResolvedValueOnce(response("1", "second"))
      .mockResolvedValueOnce({ ...response("2", "second"), success: false, status: "model_failed", notice: "模型调用失败" })
      .mockResolvedValueOnce({ ...response("3", "second"), success: false, status: "stale", notice: "样本已变更" });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "批量评测" }));
    await ui.click(await screen.findByRole("button", { name: "选择本组未完成" }));
    await ui.click(screen.getByRole("button", { name: "开始批量评测" }));
    await ui.click(await screen.findByRole("button", { name: "确认开始评测" }));
    expect(await screen.findByText(/不同配置的结果不能合并比较/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/有效识别 2 条，失败 1 条，已失效 1 条/)).toBeInTheDocument());
    expect(screen.queryByText(/全句一致 \d+\//)).not.toBeInTheDocument();
  });
  it("模型训练中可录入完整找号话术及期望条件", async () => {
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    await ui.hover(screen.getByRole("button", { name: "找号话术样本说明" }));
    expect(await screen.findByText(/评测时使用词库，不引用训练样本/)).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: "新增话术样本" }));
    await ui.type(screen.getByLabelText("找号原话"), "王者3000内要猴子");
    await ui.type(screen.getByLabelText("游戏"), "王者荣耀");
    const budget = screen.getByLabelText("最高预算");
    await ui.type(budget, "1.234");
    await ui.click(screen.getByRole("button", { name: "保存样本" }));
    expect(await screen.findByText("最高预算必须是数字，最多两位小数")).toBeInTheDocument();
    expect(aiFinderApi.samples.create).not.toHaveBeenCalled();
    await ui.clear(budget);
    await ui.type(budget, "3000");
    await ui.type(screen.getByLabelText("需要包含（逗号分隔）"), "孙悟空");
    await ui.click(screen.getByRole("button", { name: "保存样本" }));
    await waitFor(() => expect(aiFinderApi.samples.create).toHaveBeenCalledWith({
      requirement: "王者3000内要猴子", purpose: "test", expected: {
        game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000,
        keywords: ["孙悟空"], exclude_keywords: [],
      },
    }));
  });

  it("评测样本可手动测试并显示不同字段，训练样本不提供测试", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "eval1", requirement: "王者三千内", purpose: "eval", version: 1, expected },
      { id: "train1", requirement: "王者要猴子", purpose: "train", version: 1, expected },
    ]);
    vi.mocked(aiFinderApi.samples.evaluate).mockResolvedValue({ sample_id: "eval1", success: true, elapsed_ms: 100, expected, actual: { ...expected, price_max: 1000 }, fields: { price_max: false }, notice: null });
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "话术样本" }));
    expect(await screen.findByText(/王者要猴子/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "测试识别" })).toHaveLength(1);
    await ui.click(screen.getByRole("button", { name: "测试识别" }));
    await ui.click(await screen.findByRole("button", { name: "确认测试" }));
    expect(await screen.findByText(/期望 3000，识别为 1000/)).toBeInTheDocument();
    expect(aiFinderApi.samples.evaluate).toHaveBeenCalledWith("eval1", 1);
  });

  it("专项训练保留话术评测且不显示旧简称库入口", async () => {
    renderLight(<MemoryRouter><AiSettingsPanel /></MemoryRouter>, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "专项训练" }));
    await ui.click(screen.getByRole("tab", { name: "批量评测" }));
    expect(screen.queryByRole("button", { name: "新增训练词" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "批量评测说明" }));
    expect(await screen.findByText(/按组手动选择已启用或历史沿用的样本/)).toBeVisible();
  });
});
