// AIFINDER-01 找号模型训练：按游戏分组、游戏/英雄/皮肤/道具四类别配置，双阶段生效。
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { aiFinderApi, type AiFinderGlossaryEntry } from "@/shared/api/aiFinder.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { AiFinderGlossaryPanel } from "@/settings/ai_finder_glossary/AiFinderGlossaryPanel";
import { AiSettingsPanel } from "@/settings/ai_configuration/AiSettingsPanel";

vi.mock("@/shared/api/aiFinder.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/aiConfiguration.api");
vi.mock("@/shared/api/aiSearchConfiguration.api");
vi.mock("@/shared/api/options.api");

const entries: AiFinderGlossaryEntry[] = [
  { alias: "瑶瑶", canonical: "瑶", game: "王者荣耀", type: "hero", hero: "" },
  { alias: "天鹅", canonical: "天鹅之梦", game: "王者荣耀", type: "skin", hero: "瑶" },
  { alias: "暴击铭文", canonical: "暴击铭文", game: "王者荣耀", type: "item", hero: "" },
  { alias: "全皮", canonical: "皮肤", game: "", type: "item", hero: "" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(aiFinderApi.samples.list).mockResolvedValue([]);
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_001", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true, channel_regions: [] },
  ] as never);
  vi.mocked(aiFinderApi.glossary.get).mockResolvedValue(entries);
  vi.mocked(aiFinderApi.glossary.save).mockImplementation(async (next) => next);
  vi.mocked(aiFinderApi.glossary.supplement).mockResolvedValue({ entries, added: 0, skipped: 0 });
  vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([]);
  vi.mocked(aiFinderApi.glossary.candidates.accept).mockImplementation(async () => entries);
  vi.mocked(aiFinderApi.glossary.candidates.dismiss).mockImplementation(async () => []);
});

describe("AI 找号简称库", () => {
  it("模型训练中可录入完整找号话术及期望条件", async () => {
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    expect(screen.getByText(/评测时使用词库，不引用训练样本/)).toBeInTheDocument();
    await ui.click(await screen.findByRole("button", { name: "新增话术样本" }));
    await ui.type(screen.getByLabelText("找号原话"), "王者3000内要猴子");
    await ui.type(screen.getByLabelText("游戏"), "王者荣耀");
    await ui.type(screen.getByLabelText("最高预算"), "3000");
    await ui.type(screen.getByLabelText("需要包含（逗号分隔）"), "孙悟空");
    await ui.click(screen.getByRole("button", { name: "保存样本" }));
    await waitFor(() => expect(aiFinderApi.samples.create).toHaveBeenCalledWith({
      requirement: "王者3000内要猴子", purpose: "eval", expected: {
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
    await ui.click(screen.getByRole("tab", { name: "模型训练" }));
    expect(await screen.findByText(/王者要猴子/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "测试识别" })).toHaveLength(1);
    await ui.click(screen.getByRole("button", { name: "测试识别" }));
    expect(await screen.findByText(/期望 3000，识别为 1000/)).toBeInTheDocument();
    expect(aiFinderApi.samples.evaluate).toHaveBeenCalledWith("eval1");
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
    const panel = screen.getByRole("tab", { name: "模型训练" });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(panel);
    expect(await within(screen.getByRole("tabpanel")).findByText("训练样本按「游戏 → 英雄/道具 → 皮肤」分级配置")).toBeInTheDocument();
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
      entries: [...entries, {
        alias: "青莲", canonical: "青莲剑仙", game: "王者荣耀", type: "skin", hero: "李白",
      }],
      added: 1, skipped: 0,
    });
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(screen.getByRole("combobox", { name: "按游戏类型筛选" }));
    await ui.click(await screen.findByTitle("王者荣耀"));
    await ui.click(screen.getByRole("button", { name: "AI 补充" }));
    // 只选游戏 → subject 范围补英雄/道具
    await waitFor(() => expect(aiFinderApi.glossary.supplement).toHaveBeenCalledWith("王者荣耀", "subject", ""));
    await waitFor(() => expect(inTable().getByText("青莲")).toBeInTheDocument());
  });

  it("AI 补充：选了英雄后按 skin 范围补该英雄的皮肤", async () => {
    vi.mocked(aiFinderApi.glossary.supplement).mockResolvedValue({
      entries, added: 2, skipped: 0,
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
  });

  it("AI 补充：未选具体游戏时提示先选择，不发起请求", async () => {
    renderLight(<AiFinderGlossaryPanel />, { user: "admin" });
    await waitFor(() => expect(inTable().getByText("瑶瑶")).toBeInTheDocument());
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByRole("button", { name: "AI 补充" }));
    expect(aiFinderApi.glossary.supplement).not.toHaveBeenCalled();
  });
});
