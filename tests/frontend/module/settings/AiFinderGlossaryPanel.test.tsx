// AIFINDER-01 找号简称库：按游戏分类配置、解析与匹配双阶段生效。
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
  { alias: "全皮", canonical: "皮肤", game: "", type: "term" },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_001", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true, channel_regions: [] },
  ] as never);
  vi.mocked(aiFinderApi.glossary.get).mockResolvedValue(entries);
  vi.mocked(aiFinderApi.glossary.save).mockImplementation(async (next) => next);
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
    await ui.click(screen.getByRole("button", { name: "新增简称" }));
    await ui.type(screen.getByLabelText("简称"), "天鹅");
    await ui.type(screen.getByLabelText("标准词"), "天鹅之梦");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(aiFinderApi.glossary.save).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ alias: "天鹅", canonical: "天鹅之梦" })]),
    ));
    expect(await screen.findByText("天鹅之梦")).toBeInTheDocument();
  });

  it("AI 设置中提供简称库页签", async () => {
    renderLight(<AiSettingsPanel />, { user: "admin" });
    const panel = screen.getByRole("tab", { name: "简称库" });
    await userEvent.setup({ pointerEventsCheck: 0 }).click(panel);
    expect(await within(screen.getByRole("tabpanel")).findByText("按游戏类型维护简称")).toBeInTheDocument();
  });
});
