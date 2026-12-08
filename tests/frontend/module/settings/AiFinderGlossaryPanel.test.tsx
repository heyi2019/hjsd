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
  { alias: "瑶瑶", canonical: "瑶", game: "王者荣耀", type: "hero" },
  { alias: "全皮", canonical: "皮肤", game: "", type: "item" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_001", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true, channel_regions: [] },
  ] as never);
  vi.mocked(aiFinderApi.glossary.get).mockResolvedValue(entries);
  vi.mocked(aiFinderApi.glossary.save).mockImplementation(async (next) => next);
  vi.mocked(aiFinderApi.glossary.candidates.list).mockResolvedValue([]);
  vi.mocked(aiFinderApi.glossary.candidates.accept).mockImplementation(async () => entries);
  vi.mocked(aiFinderApi.glossary.candidates.dismiss).mockImplementation(async () => []);
});

describe("AI 找号简称库", () => {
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
    await ui.type(screen.getByLabelText("训练词"), "天鹅");
    await ui.type(screen.getByLabelText("标准词"), "天鹅之梦");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(aiFinderApi.glossary.save).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ alias: "天鹅", canonical: "天鹅之梦" })]),
    ));
    expect(await screen.findByText("天鹅之梦")).toBeInTheDocument();
  });

  it("AI 设置中提供简称库页签", async () => {
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const panel = screen.getByRole("tab", { name: "模型训练" });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(panel);
    expect(await within(screen.getByRole("tabpanel")).findByText("训练样本按游戏类型配置")).toBeInTheDocument();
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
});
