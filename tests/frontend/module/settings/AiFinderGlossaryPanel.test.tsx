// AIFINDER-01 找号模型训练：按游戏分组、游戏/英雄/皮肤/道具四类别配置，双阶段生效。
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { aiFinderApi, type AiFinderGlossaryEntry } from "@/shared/api/aiFinder.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { AiFinderGlossaryPanel } from "@/settings/ai_finder_glossary/AiFinderGlossaryPanel";
import { wechatApi } from "@/shared/api/wechat.api";
import { AiSettingsPanel } from "@/settings/ai_configuration/AiSettingsPanel";
import { downloadBlob } from "@/shared/api/download";
import * as clientApi from "@/shared/api/client";
import projectVersion from "../../../../VERSION?raw";

vi.mock("@/shared/api/aiFinder.api");
vi.mock("@/shared/api/wechat.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/aiConfiguration.api");
vi.mock("@/shared/api/aiSearchConfiguration.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/download");

const entries: AiFinderGlossaryEntry[] = [
  { alias: "瑶瑶", canonical: "瑶", game: "王者荣耀", type: "hero", hero: "" },
  { alias: "天鹅", canonical: "天鹅之梦", game: "王者荣耀", type: "skin", hero: "瑶" },
  { alias: "暴击铭文", canonical: "暴击铭文", game: "王者荣耀", type: "item", hero: "" },
  { alias: "全皮", canonical: "皮肤", game: "", type: "item", hero: "" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 0, business_types: [] });
  vi.mocked(aiFinderApi.samples.list).mockResolvedValue([]);
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_001", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true, channel_regions: [] },
  ] as never);
  vi.mocked(aiFinderApi.glossary.get).mockResolvedValue(entries);
  vi.mocked(aiFinderApi.glossary.save).mockImplementation(async (next) => next);
  vi.spyOn(clientApi, "getBackendVersion").mockResolvedValue(projectVersion.trim());
  vi.mocked(aiFinderApi.glossary.supplement).mockResolvedValue({ proposed: [], skipped: 0 });
  vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([]);
  vi.mocked(aiFinderApi.glossary.candidates.accept).mockImplementation(async () => entries);
  vi.mocked(aiFinderApi.glossary.candidates.dismiss).mockImplementation(async () => []);
});

describe("AI 找号简称库", () => {
  it("AI 用量单独成页并显示调用明细", async () => {
    vi.mocked(wechatApi.aiUsage).mockResolvedValue({ price_version: "test", by_operation: [], totals: { calls: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0, cached_tokens: 0, voice_duration_ms: 0, estimated_yuan: "0", unknown_calls: 0, unpriced_calls: 0 }, recent: [] });
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 用量" }));
    expect(await screen.findByText("暂无调用记录")).toBeInTheDocument();
    expect(screen.getByText("调用明细")).toBeInTheDocument();
  });
  it("AI 工具中配置 AI 获客识别与自动分析", async () => {
    vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false });
    vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false });
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 获客" }));
    expect(await screen.findByRole("switch", { name: "语音转写" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "图片识别" })).toBeInTheDocument();
    expect(await screen.findByRole("switch", { name: "自动分析" })).toBeInTheDocument();
  });

  it("AI 获客支持新增业务分类与关键词并按版本保存", async () => {
    vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 3, business_types: [{ code: "BUY", label: "买号", enabled: true, keywords: [] }] });
    const save = vi.mocked(wechatApi.saveLeadRules).mockResolvedValue({ revision: 4, business_types: [{ code: "BUY", label: "买号", enabled: true, keywords: [] }, { code: "RENT", label: "租号", enabled: true, keywords: ["租赁", "短租"] }] });
    vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false });
    vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false });
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 获客" }));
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
  });

  it("获客规则保存冲突时保留输入并显示原因", async () => {
    vi.mocked(wechatApi.leadRules).mockResolvedValue({ revision: 3, business_types: [{ code: "BUY", label: "买号", enabled: true, keywords: [] }] });
    vi.mocked(wechatApi.saveLeadRules).mockRejectedValue(new Error("获客规则已更改，请重新读取"));
    vi.mocked(wechatApi.recognitionSettings).mockResolvedValue({ voice_enabled: false, image_enabled: false });
    vi.mocked(wechatApi.autoSettings).mockResolvedValue({ auto_enabled: false });
    renderLight(<AiSettingsPanel />, { user: "admin" });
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
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await ui.click(await screen.findByRole("button", { name: "删除样本" }));
    expect(screen.getByText(/删除后无法恢复/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认删除" })).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(aiFinderApi.samples.remove).not.toHaveBeenCalled();
  });
  it("话术样本预算超过两位小数时提示并阻止保存", async () => {
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await ui.click(await screen.findByRole("button", { name: "新增话术样本" }));
    await ui.type(screen.getByLabelText("找号原话"), "测试预算");
    await ui.type(screen.getByLabelText("最高预算"), "1.234");
    await ui.click(screen.getByRole("button", { name: "保存样本" }));
    expect(await screen.findByText("最高预算必须是数字，最多两位小数")).toBeInTheDocument();
    expect(aiFinderApi.samples.create).not.toHaveBeenCalled();
  });
  it("训练词草稿填写后仍显示各字段标签", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(await screen.findByRole("button", { name: "新增训练词" }));
    await ui.type(screen.getByLabelText("训练词"), "新简称");
    await ui.type(screen.getByLabelText("标准词"), "新标准词");
    for (const label of ["训练词", "标准词", "游戏类型", "分组"]) {
      expect(screen.getByText(label, { selector: "label" })).toBeVisible();
    }
  });

  it("删除训练词前须确认，取消保留词条，确认后才保存删除", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    const row = (await screen.findByText("瑶瑶")).closest("tr")!;
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    expect(aiFinderApi.glossary.save).not.toHaveBeenCalled();
    await ui.click(await screen.findByRole("button", { name: "取消" }));
    expect(screen.getByText("瑶瑶")).toBeInTheDocument();
    expect(aiFinderApi.glossary.save).not.toHaveBeenCalled();
    await ui.click(within(row).getByRole("button", { name: "删除" }));
    await ui.click(await screen.findByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(screen.queryByText("瑶瑶")).not.toBeInTheDocument());
    expect(aiFinderApi.glossary.save).toHaveBeenCalledWith(entries.filter((entry) => entry.alias !== "瑶瑶"));
  });

  it("同一简称在不同游戏可分别保存", async () => {
    vi.mocked(gameTypesApi.list).mockResolvedValue([
      { id: 1, value: "game_001", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true, channel_regions: [] },
      { id: 2, value: "game_002", name: "光遇", sort_order: 1, is_active: true, is_default: false, channel_regions: [] },
    ] as never);
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await screen.findByText("瑶瑶");
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("button", { name: "新增训练词" }));
    await ui.type(screen.getByLabelText("训练词"), "瑶瑶");
    await ui.type(screen.getByLabelText("标准词"), "光遇别名");
    await ui.click(screen.getByRole("combobox", { name: "游戏类型" }));
    await ui.click(await screen.findByRole("option", { name: "光遇" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(aiFinderApi.glossary.save).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ alias: "瑶瑶", game: "光遇", canonical: "光遇别名" })])));
  });
  it("AI 识别填写需确认，结果供人工核对且不会自动保存", async () => {
    const suggested = { game: "王者荣耀", platform: "安卓QQ", region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: ["封号"] };
    vi.mocked(aiFinderApi.samples.suggest).mockResolvedValue(suggested);
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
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
  it("相似话术超过一页时可查看后续结果", async () => {
    const expected = { game: null, platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "base", requirement: "王者安卓QQ三千内要猴子天鹅", purpose: "train", status: "approved", version: 1, expected },
      ...Array.from({ length: 21 }, (_, i) => ({ id: `test-${i}`, requirement: `王者安卓QQ三千内要猴子天鹅${i}`, purpose: "test" as const, status: "approved" as const, version: 1, expected })),
    ]);
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await screen.findByText(/王者安卓QQ三千内要猴子天鹅 ·/);
    await ui.click(screen.getByRole("button", { name: "检查跨组相似话术" }));
    await ui.click(await screen.findByRole("button", { name: "下一页相似话术" }));
    expect(screen.getByText("第 2 / 2 页")).toBeInTheDocument();
  });
  it("手动检查跨组近似话术，保留样本供人工判断", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: [], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "train", requirement: "王者安卓QQ三千内要猴子", purpose: "train", status: "approved", version: 1, expected },
      { id: "test", requirement: "王者安卓QQ三千内要猴子和天鹅", purpose: "test", status: "approved", version: 1, expected },
      { id: "same", requirement: "王者安卓QQ三千内要猴子和鲁班", purpose: "train", status: "approved", version: 1, expected },
    ]);
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await screen.findByText(/王者安卓QQ三千内要猴子 ·/);
    await ui.click(screen.getByRole("button", { name: "检查跨组相似话术" }));
    const region = screen.getByLabelText("跨组相似话术检查结果");
    expect(within(region).getByText(/训练集.*王者安卓QQ三千内要猴子.*测试集.*王者安卓QQ三千内要猴子和天鹅/)).toBeInTheDocument();
    expect(within(region).queryByText(/训练集.*王者安卓QQ三千内要猴子.*训练集/)).not.toBeInTheDocument();
    expect(aiFinderApi.samples.update).not.toHaveBeenCalled();
    expect(aiFinderApi.samples.remove).not.toHaveBeenCalled();
  });
  it("训练数据按组导出且只包含已审核样本", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "one", requirement: "王者找猴子", purpose: "train", status: "approved", version: 2, expected },
      { id: "pending", requirement: "待审核", purpose: "train", status: "pending", version: 1, expected },
      { id: "legacy", requirement: "历史沿用", purpose: "train", status: "legacy", version: 1, expected },
      { id: "test", requirement: "测试原话", purpose: "test", status: "approved", version: 1, expected },
    ]);
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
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
  it("导出前重新核验审核状态，已撤回的样本不导出", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: null, keywords: [], exclude_keywords: [] };
    const sample = { id: "one", requirement: "王者找号", purpose: "train" as const, status: "approved" as const, version: 1, expected };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValueOnce([sample]).mockResolvedValueOnce([{ ...sample, status: "pending", version: 2 }]);
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await screen.findByText(/王者找号/);
    await ui.click(screen.getByRole("button", { name: "导出训练集" }));
    await waitFor(() => expect(aiFinderApi.samples.list).toHaveBeenCalledTimes(2));
    expect(downloadBlob).not.toHaveBeenCalled();
  });
  it("批量评测可导出可查看的报告并保留模型与逐项结果", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([{ id: "one", requirement: "=王者找猴子", purpose: "test", status: "approved", version: 1, expected }]);
    vi.mocked(aiFinderApi.samples.evaluate).mockResolvedValue({ sample_id: "one", success: true, elapsed_ms: 100, expected, actual: { ...expected, price_max: 2000 }, fields: { game: true, price_max: false }, notice: null, status: "success", sample_version: 1, purpose: "test", whole_match: false, model_signature: "snapshot-one" });
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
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
  it("待审核样本可以查看标准条件并审核，旧评测样本归入测试组", async () => {
    const expected = { game: "王者荣耀", platform: null, region: null, price_min: null, price_max: 3000, keywords: ["孙悟空"], exclude_keywords: [] };
    vi.mocked(aiFinderApi.samples.list).mockResolvedValue([
      { id: "one", requirement: "王者找猴子", purpose: "train", status: "pending", version: 1, expected },
      { id: "old", requirement: "历史评测", purpose: "eval", version: 1, expected },
    ]);
    vi.mocked(aiFinderApi.samples.review).mockResolvedValue({ id: "one", requirement: "王者找猴子", purpose: "train", status: "approved", version: 2, expected });
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    expect(await screen.findByText(/王者找猴子/)).toBeInTheDocument();
    expect(screen.getByText(/历史评测 · 测试集 · 历史沿用/)).toBeInTheDocument();
    const sample = screen.getByText(/王者找猴子/).parentElement!;
    expect(within(sample).getByText(/需要包含：孙悟空/)).toBeInTheDocument();
    await ui.click(within(sample).getByRole("button", { name: "审核通过" }));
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
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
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
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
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
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await ui.click(await screen.findByRole("button", { name: "选择本组未完成" }));
    await ui.click(screen.getByRole("button", { name: "开始批量评测" }));
    await ui.click(await screen.findByRole("button", { name: "确认开始评测" }));
    expect(await screen.findByText(/不同配置的结果不能合并比较/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText(/有效识别 2 条，失败 1 条，已失效 1 条/)).toBeInTheDocument());
    expect(screen.queryByText(/全句一致 \d+\//)).not.toBeInTheDocument();
  });
  it("模型训练中可录入完整找号话术及期望条件", async () => {
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await ui.hover(screen.getByRole("button", { name: "找号话术样本说明" }));
    expect(await screen.findByText(/评测时使用词库，不引用训练样本/)).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: "新增话术样本" }));
    await ui.type(screen.getByLabelText("找号原话"), "王者3000内要猴子");
    await ui.type(screen.getByLabelText("游戏"), "王者荣耀");
    await ui.type(screen.getByLabelText("最高预算"), "3000");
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
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    expect(await screen.findByText(/王者要猴子/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "测试识别" })).toHaveLength(1);
    await ui.click(screen.getByRole("button", { name: "测试识别" }));
    await ui.click(await screen.findByRole("button", { name: "确认测试" }));
    expect(await screen.findByText(/期望 3000，识别为 1000/)).toBeInTheDocument();
    expect(aiFinderApi.samples.evaluate).toHaveBeenCalledWith("eval1", 1);
  });
  it("按游戏类型分类展示，通用词在所有筛选下可见", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    expect(await screen.findByText("瑶瑶")).toBeInTheDocument();
    expect(screen.getByText("全皮")).toBeInTheDocument();

    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("通用（不限游戏）"));
    await waitFor(() => expect(screen.queryByText("瑶瑶")).not.toBeInTheDocument());
    expect(screen.getByText("全皮")).toBeInTheDocument();
  });

  it("新增简称后整表提交保存", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    expect(await screen.findByText("瑶瑶")).toBeInTheDocument();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("button", { name: "新增训练词" }));
    await ui.type(screen.getByLabelText("训练词"), "瑶妹妹");
    await ui.type(screen.getByLabelText("标准词"), "瑶");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(aiFinderApi.glossary.save).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ alias: "瑶妹妹", canonical: "瑶" })]),
    ));
    expect(await screen.findByText("瑶妹妹")).toBeInTheDocument();
  });

  it("AI 设置中提供简称库页签", async () => {
    renderLight(<AiSettingsPanel />, { user: "admin" });
    expect(screen.queryByRole("tab", { name: "模型训练" })).toBeNull();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "AI 找号" }));
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    await ui.click(screen.getByRole("button", { name: "找号模型训练说明" }));
    expect(await screen.findByText(/训练样本按「游戏 → 英雄\/道具 → 皮肤」分级配置/)).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "批量评测说明" }));
    expect(await screen.findByText(/按组手动选择审核通过或历史沿用的样本/)).toBeVisible();
  });

  it("按分组筛选训练词，游戏/英雄/皮肤/道具四组可选", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    expect(await screen.findByText("瑶瑶")).toBeInTheDocument();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按分组筛选" }));
    expect(screen.getByTitle("游戏")).toBeInTheDocument();
    expect(screen.getByTitle("英雄")).toBeInTheDocument();
    expect(screen.getByTitle("皮肤")).toBeInTheDocument();
    expect(screen.getByTitle("道具")).toBeInTheDocument();
    await ui.click(screen.getByTitle("道具"));
    await waitFor(() => expect(screen.queryByText("瑶瑶")).not.toBeInTheDocument());
    expect(screen.getByText("全皮")).toBeInTheDocument();
  });

  it("AI 学到的样本需人工采纳后才进训练库", async () => {
    vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([
      { alias: "瑶瑶", canonical: "瑶", game: "王者荣耀", type: "hero", hits: 3 },
    ]);
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    expect(await screen.findByText(/AI 学到的新样本/)).toBeInTheDocument();
    expect(screen.getByText(/命中 3 次/)).toBeInTheDocument();
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("button", { name: "采纳" }));
    await waitFor(() => expect(aiFinderApi.glossary.candidates.accept).toHaveBeenCalledWith({
      alias: "瑶瑶", game: "王者荣耀",
    }));
    await waitFor(() => expect(screen.queryByText(/AI 学到的新样本/)).not.toBeInTheDocument());
  });

  it("忽略样本不会写入训练库", async () => {
    vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([
      { alias: "瑶瑶", canonical: "瑶", game: "王者荣耀", type: "hero", hits: 1 },
    ]);
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    expect(await screen.findByText(/AI 学到的新样本/)).toBeInTheDocument();
    const before = vi.mocked(aiFinderApi.glossary.save).mock.calls.length;
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "忽略" }));
    await waitFor(() => expect(aiFinderApi.glossary.candidates.dismiss).toHaveBeenCalledWith({
      alias: "瑶瑶", game: "王者荣耀",
    }));
    expect(aiFinderApi.glossary.save).toHaveBeenCalledTimes(before);
  });

  // antd 在数据到达后会重建 <table> 节点，切勿缓存 table 引用，每次重新查询。
  const inTable = () => within(screen.getByRole("table", { name: "找号模型训练列表" }));

  it("三级联动：选游戏解锁英雄/道具，选英雄解锁皮肤", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    const subject = screen.getByRole("combobox", { name: "按英雄或道具筛选" });
    const skin = screen.getByRole("combobox", { name: "按皮肤筛选" });
    expect(subject).toBeDisabled();  // 未选游戏时二级锁定
    expect(skin).toBeDisabled();     // 未选英雄时三级锁定

    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("王者荣耀"));
    await waitFor(() => expect(subject).not.toBeDisabled());
    expect(skin).toBeDisabled();

    await ui.click(subject);
    await ui.click(await screen.findByTitle("英雄·瑶"));
    await waitFor(() => expect(skin).not.toBeDisabled());
    // 选中英雄后展示该英雄与其名下皮肤，道具被排除
    expect(inTable().getByText("瑶瑶")).toBeInTheDocument();
    expect(inTable().getByText("天鹅之梦")).toBeInTheDocument();
    expect(inTable().queryByText("暴击铭文")).not.toBeInTheDocument();

    await ui.click(skin);
    await ui.click(await screen.findByRole("option", { name: "天鹅之梦" }));
    await waitFor(() => expect(inTable().queryByText("瑶瑶")).not.toBeInTheDocument());
    expect(inTable().getByText("天鹅之梦")).toBeInTheDocument();
  });

  it("切换游戏会重置英雄与皮肤筛选", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("王者荣耀"));
    await ui.click(screen.getByRole("combobox", { name: "按英雄或道具筛选" }));
    await ui.click(await screen.findByTitle("英雄·瑶"));
    await waitFor(() => expect(inTable().queryByText("暴击铭文")).not.toBeInTheDocument());

    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("通用（不限游戏）"));
    await waitFor(() => expect(inTable().getByText("全皮")).toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "按英雄或道具筛选" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "按皮肤筛选" })).toBeDisabled();
  });

  it("皮肤训练词可配置所属英雄并在表格展示", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("天鹅之梦")).toBeInTheDocument());
    expect(inTable().getByRole("columnheader", { name: "所属英雄" })).toBeInTheDocument();  // 表格新增列

    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("button", { name: "新增训练词" }));
    await ui.type(screen.getByLabelText("训练词"), "凤凰");
    await ui.type(screen.getByLabelText("标准词"), "凤求凰");
    expect(screen.queryByLabelText("所属英雄")).not.toBeInTheDocument();  // 非皮肤不显示
    await ui.click(screen.getByRole("combobox", { name: /^分组$/ }));
    await ui.click(await screen.findByRole("option", { name: "皮肤" }));
    await ui.type(await screen.findByLabelText("所属英雄"), "李白");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(aiFinderApi.glossary.save).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({
        alias: "凤凰", canonical: "凤求凰", type: "skin", hero: "李白",
      })]),
    ));
  });

  it("AI 补充：按所选游戏生成词条并写入训练库", async () => {
    vi.mocked(aiFinderApi.glossary.supplement).mockResolvedValue({
      proposed: [{ alias: "青莲", canonical: "青莲剑仙", game: "王者荣耀", type: "hero", hero: "" }], skipped: 0,
    });
    vi.mocked(aiFinderApi.glossary.confirmSupplement).mockResolvedValue({ entries: [...entries, { alias: "青莲", canonical: "青莲剑仙", game: "王者荣耀", type: "hero", hero: "" }], added: 1, skipped: 0 });
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("王者荣耀"));
    await ui.click(screen.getByRole("button", { name: "AI 补充" }));
    // 只选游戏 → subject 范围补英雄/道具
    await waitFor(() => expect(aiFinderApi.glossary.supplement).toHaveBeenCalledWith("王者荣耀", "subject", ""));
    expect(await screen.findByText(/青莲 → 青莲剑仙/)).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "找号模型训练列表" })).queryByText("青莲")).not.toBeInTheDocument();
    expect(aiFinderApi.glossary.confirmSupplement).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "确认加入选中词条" })).toBeDisabled();
    await ui.click(screen.getByRole("checkbox", { name: "青莲 → 青莲剑仙" }));
    await ui.click(screen.getByRole("button", { name: "确认加入选中词条" }));
    await waitFor(() => expect(aiFinderApi.glossary.confirmSupplement).toHaveBeenCalledWith("王者荣耀", "subject", "", expect.arrayContaining([expect.objectContaining({ alias: "青莲" })])));
    await waitFor(() => expect(inTable().getByText("青莲")).toBeInTheDocument());
  });

  it("AI 补充前发现页面版本过旧时提示刷新并停止生成", async () => {
    vi.mocked(clientApi.getBackendVersion).mockResolvedValue("999.0.0");
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("王者荣耀"));
    await ui.click(screen.getByRole("button", { name: "AI 补充" }));
    expect(await screen.findByText(/系统已更新.*刷新页面/)).toBeInTheDocument();
    expect(aiFinderApi.glossary.supplement).not.toHaveBeenCalled();
  });

  it("AI 补充进行中不能切换目标游戏和英雄", async () => {
    let resolveVersion!: (value: string) => void;
    vi.mocked(clientApi.getBackendVersion).mockImplementation(() => new Promise((resolve) => { resolveVersion = resolve; }));
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("王者荣耀"));
    await ui.click(screen.getByRole("button", { name: "AI 补充" }));
    expect(screen.getByRole("combobox", { name: "按游戏类型筛选" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "按英雄或道具筛选" })).toBeDisabled();
    await act(async () => { resolveVersion(projectVersion.trim()); });
    await waitFor(() => expect(aiFinderApi.glossary.supplement).toHaveBeenCalled());
  });

  it("AI 补充：选了英雄后按 skin 范围补该英雄的皮肤", async () => {
    vi.mocked(aiFinderApi.glossary.supplement).mockResolvedValue({
      proposed: [], skipped: 0,
    });
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByRole("option", { name: "王者荣耀" }));
    await ui.click(screen.getByRole("combobox", { name: "按英雄或道具筛选" }));
    await ui.click(await screen.findByRole("option", { name: "英雄·瑶" }));
    await ui.click(screen.getByRole("button", { name: "AI 补充" }));
    await waitFor(() => expect(aiFinderApi.glossary.supplement).toHaveBeenCalledWith("王者荣耀", "skin", "瑶"));
    expect(await screen.findByText(/AI 补充预览：/)).toBeInTheDocument();
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByRole("option", { name: "全部游戏" }));
    expect(screen.queryByText(/AI 补充预览：/)).not.toBeInTheDocument();
  });

  it("AI 补充：未选具体游戏时提示先选择，不发起请求", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "AI 补充" }));
    expect(aiFinderApi.glossary.supplement).not.toHaveBeenCalled();
  });
});
