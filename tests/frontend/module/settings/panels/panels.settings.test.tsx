/**
 * 设置面板（资金账户 / 游戏类型）——由 3 个碎片文件合并而来：
 *   SettingsPanels.test.tsx / PoolsPanel.test.tsx / GameTypeSettingsPanel.test.tsx
 * 合并动因：每个测试文件都要走一遍模块图加载与 transform（实测约 2s/文件），
 * 与本文件用例数无关；合并只减少文件数，用例与断言逐条保留（各自 describe 隔离）。
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { artworkRead, saveSkin } from "@/shared/api/artwork.api";
import { gameLearningApi } from "@/shared/api/gameLearning.api";
import { gameCatalogApi } from "@/shared/api/gameCatalog.api";
import { gameTypesApi } from "@/shared/api/misc.api";
import { poolsApi } from "@/shared/api/pools.api";
import { PoolsPanel } from "@/settings/config_center/business_categories/fund_accounts/PoolsPanel";
import { GameTypeSettingsPanel } from "@/settings/config_center/business_categories/games/GameTypeSettingsPanel";
import { InventoryAccountSummary } from "@/business/shared/inventory/InventoryAccountSummary";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/artwork.api");
vi.mock("@/shared/api/gameCatalog.api");
vi.mock("@/shared/api/gameLearning.api");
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
vi.mock("@/shared/api/stocks.api");;

let ui: ReturnType<typeof userEvent.setup>;

const pools = [
  { id: 1, code: "HJ_CUSTODY", name: "托管池", pool_type: "OTHER", status: "ACTIVE" },
];

beforeEach(() => {
  vi.clearAllMocks();
  seedOrderFormFields();
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(poolsApi).list.mockResolvedValue(pools);
  vi.mocked(gameTypesApi).list.mockResolvedValue([
    { id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true, is_default: true },
    { id: 2, value: "game_02", name: "原神", sort_order: 20, is_active: true, is_default: false },
  ]);
});

afterEach(cleanup);

describe("设置面板：资金账户", () => {
  it("缺少字段配置时新增账户名称仍有可见标签", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增资金账户" }));
    const name = await screen.findByRole("textbox", { name: "名称" });
    await ui.type(name, "新账户");
    expect(screen.getByText("名称", { selector: "label" })).toBeVisible();
  });
  it("停用资金账户期间锁定其他写操作", async () => {
    vi.mocked(poolsApi.setStatus).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<PoolsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "停用" }));
    await ui.click(await screen.findByRole("button", { name: "确认" }));
    await waitFor(() => expect(poolsApi.setStatus).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "新增资金账户" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "托管池设为默认" })).toBeDisabled();
  });
  it("资金账户状态显示启用和停用", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 1, code: "P1", name: "账户甲", pool_type: "OTHER", status: "ACTIVE" },
      { id: 2, code: "P2", name: "账户乙", pool_type: "OTHER", status: "DISABLED" },
    ]);
    renderLight(<PoolsPanel />, { user: "admin" });
    const activeRow = (await screen.findByText("账户甲")).closest("tr")!;
    const inactiveRow = (await screen.findByText("账户乙")).closest("tr")!;
    expect(within(activeRow).getByText("启用", { selector: ".ant-tag" })).toBeVisible();
    expect(within(inactiveRow).getByText("停用", { selector: ".ant-tag" })).toBeVisible();
  });

  it("admin 可见新增资金账户入口", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    expect(await screen.findByText("托管池")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增资金账户/ })).toBeInTheDocument();
  });

  it("资金账户可上移并切换默认账户", async () => {
    vi.mocked(poolsApi.list).mockResolvedValue([
      { id: 1, code: "P1", name: "账户甲", pool_type: "OTHER", status: "ACTIVE", is_default: true },
      { id: 2, code: "P2", name: "账户乙", pool_type: "OTHER", status: "ACTIVE", is_default: false },
    ]);
    vi.mocked(poolsApi.reorder).mockResolvedValue([] as never);
    vi.mocked(poolsApi.update).mockResolvedValue({} as never);
    renderLight(<PoolsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "上移账户乙" }));
    await waitFor(() => expect(poolsApi.reorder).toHaveBeenCalledWith([2, 1], [1, 2]));
    await ui.click(screen.getByRole("checkbox", { name: "账户乙设为默认" }));
    await waitFor(() => expect(poolsApi.update).toHaveBeenCalledWith(2, expect.objectContaining({ is_default: true })));
  });

  it("新增资金账户时隐藏入口，取消后恢复", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增资金账户" }));
    expect(screen.queryByRole("button", { name: "新增资金账户" })).toBeNull();
    expect(await screen.findByRole("button", { name: "保存" })).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByPlaceholderText("显示名")).toBeNull();
    expect(screen.getByRole("button", { name: "新增资金账户" })).toBeVisible();
  });

  it("viewer 无 pool.manage 时显示只读回退且无新增按钮", async () => {
    renderLight(<PoolsPanel />, { user: "viewer" });
    expect(await screen.findByText("托管池")).toBeInTheDocument();
    expect(screen.getByText("当前角色无主数据维护权限。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /新增资金账户/ })).toBeNull();
  });

  it("admin 可编辑资金账户名称和用途", async () => {
    vi.mocked(poolsApi).update.mockResolvedValue({ ...pools[0], name: "新托管池" });
    renderLight(<PoolsPanel />, { user: "admin" });
    expect(await screen.findByText("托管池")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /编辑/ }));
    const dialog = screen.getByRole("dialog", { name: /编辑资金账户/ });
    const name = within(dialog).getAllByRole("textbox")[0];
    await ui.clear(name);
    await ui.type(name, "新托管池");
    await ui.click(within(dialog).getByRole("button", { name: /保存/ }));
    await waitFor(() => expect(vi.mocked(poolsApi).update).toHaveBeenCalledWith(1, expect.objectContaining({ name: "新托管池", pool_type: "OTHER" })));
  });
});

describe("PoolsPanel：失败态与空态", () => {
  it("新增资金账户期间锁定输入", async () => {
    vi.mocked(poolsApi.create).mockReturnValueOnce(new Promise(() => {}));
    renderLight(<PoolsPanel />, { user: "admin" });
    await screen.findByText("托管池");
    await ui.click(screen.getByRole("button", { name: "新增资金账户" }));
    const name = await screen.findByPlaceholderText("显示名");
    await ui.type(name, "新账户");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(poolsApi.create).toHaveBeenCalledTimes(1));
    expect(name).toBeDisabled();
  });

  it("账户版本冲突时保留输入并可放弃后加载最新资料", async () => {
    vi.mocked(poolsApi.update).mockRejectedValueOnce({
      isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "资金账户已被其他人修改" } },
    });
    renderLight(<PoolsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", { name: /编辑资金账户/ });
    const name = within(dialog).getByDisplayValue("托管池");
    await ui.clear(name);
    await ui.type(name, "我的修改");
    await ui.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(await within(dialog).findByText("资金账户已被其他人修改")).toBeInTheDocument();
    expect(name).toHaveValue("我的修改");
    vi.mocked(poolsApi.list).mockResolvedValue([{ ...pools[0], name: "最新账户" }]);
    await ui.click(within(dialog).getByRole("button", { name: "放弃修改并重新加载" }));
    expect(await screen.findByText("最新账户")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    expect(await screen.findByDisplayValue("最新账户")).toBeInTheDocument();
  });

  it("保存期间不能关闭资金账户编辑弹窗", async () => {
    let finish!: (value: typeof pools[0]) => void;
    vi.mocked(poolsApi.update).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderLight(<PoolsPanel />, { user: "admin" });
    await screen.findByText("托管池");
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog", { name: /编辑资金账户/ });
    await ui.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(poolsApi.update).toHaveBeenCalled());
    expect(within(dialog).getByDisplayValue("托管池")).toBeDisabled();
    await ui.keyboard("{Escape}");
    expect(within(dialog).getByDisplayValue("托管池")).toBeInTheDocument();
    finish(pools[0]);
    await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(2));
  });

  it("shows pool configuration without the removed pool account feature", async () => {
    renderLight(<PoolsPanel />, { user: "admin" });

    expect(await screen.findByText("托管池")).toBeInTheDocument();
    expect(screen.queryByText("资金账户账户")).not.toBeInTheDocument();
  });

  it("编辑资金账户保存失败时弹窗内显示错误且不关闭（L1801）", async () => {
    const local = userEvent.setup();
    vi.mocked(poolsApi).update.mockRejectedValue(new Error("资金账户保存失败"));
    renderLight(<PoolsPanel />, { user: "admin" });
    await screen.findByText("托管池");

    await local.click(screen.getByText("编辑"));
    expect(await screen.findByText("编辑资金账户 · 托管池")).toBeInTheDocument();
    await local.click(screen.getByText("保存"));

    // 编辑弹窗内即时显示错误，用户无需关闭弹窗去页面顶部找错误（限定弹窗体，避开页面级 ErrorBanner 的同文案）
    const modalBody = document.querySelector(".ant-modal-body") as HTMLElement;
    expect(await within(modalBody).findByText(/资金账户保存失败/)).toBeInTheDocument();
    // 弹窗保持打开，保留已填表单供修正
    expect(screen.getByText("编辑资金账户 · 托管池")).toBeInTheDocument();
    // 失败不触发列表重载，避免覆盖错误态
    expect(vi.mocked(poolsApi).list).toHaveBeenCalledTimes(1);
    await local.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "新增资金账户" })).toBeEnabled();
  });

  it("FE-239：资金账户主数据失败时显示错误空态并禁用新增", async () => {
    vi.mocked(poolsApi).list.mockRejectedValueOnce(new Error("pools down"));
    renderLight(<PoolsPanel />, { user: "admin" });

    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("资金账户数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新增资金账户/ })).toBeDisabled();
  });
});

describe("设置面板：游戏类型", () => {
  it("AI 补充只保存选定的资料，写入失败重试复用请求键并刷新", async () => {
    const row = { kind: "hero" as const, name: "钟离", hero_id: null, aliases: ["岩王爷"] };
    vi.mocked(gameCatalogApi.list).mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...row, id: 1, game_id: 2, revision: 1 }]);
    vi.mocked(gameLearningApi.suggest).mockResolvedValue([row, { ...row, name: "温迪", aliases: [] }]);
    vi.mocked(gameLearningApi.learn).mockRejectedValueOnce(new Error("保存失败"))
      .mockResolvedValueOnce({ created: 1, updated: 0, unchanged: 0 });
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "原神资料库" }));
    await ui.click(await screen.findByRole("button", { name: "AI 补充" }));
    expect(gameLearningApi.suggest).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "生成预览" }));
    expect(gameLearningApi.suggest).toHaveBeenCalledWith(2, "hero", null, "");
    expect(gameLearningApi.learn).not.toHaveBeenCalled();
    const save = screen.getByRole("button", { name: "保存所选资料" });
    expect(save).toBeDisabled();
    await ui.click(await screen.findByRole("checkbox", { name: /钟离/ }));
    await ui.click(save);
    await screen.findByText("保存失败");
    await ui.click(save);
    expect(gameLearningApi.learn).toHaveBeenCalledTimes(2);
    expect(gameLearningApi.learn).toHaveBeenCalledWith(2, "ai", [row], expect.any(String));
    expect(vi.mocked(gameLearningApi.learn).mock.calls[1]).toEqual(vi.mocked(gameLearningApi.learn).mock.calls[0]);
    expect(await screen.findByText("钟离")).toBeVisible();
  });

  it("行业术语仅在当前游戏新增或编辑，停用不覆盖别名", async () => {
    const term = { game_id: 2, id: -1, kind: "term" as const, name: "全皮肤", hero_id: null, aliases: ["满皮", "全皮"], revision: 1 };
    vi.mocked(gameCatalogApi.list).mockResolvedValueOnce([]);
    vi.mocked(gameCatalogApi.save).mockResolvedValueOnce(term).mockResolvedValueOnce({ ...term, revision: 2, is_active: false });
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "原神资料库" }));
    await ui.click(await screen.findByRole("tab", { name: /行业术语/ }));
    await ui.type(screen.getByLabelText("标准名称"), term.name);
    await ui.type(screen.getByLabelText("别名"), "满皮、全皮");
    expect(screen.queryByLabelText("稀有属性")).toBeNull();
    expect(gameCatalogApi.save).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "新增行业术语" }));
    expect(gameCatalogApi.save).toHaveBeenCalledWith(2, expect.objectContaining({
      kind: "term", name: term.name, aliases: term.aliases, revision: 0, is_active: true,
    }));
    const row = (await screen.findByText(term.name)).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    await ui.click(screen.getByRole("checkbox", { name: "启用" }));
    await ui.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(gameCatalogApi.save).toHaveBeenLastCalledWith(2,
      expect.objectContaining({ id: -1, revision: 1, aliases: term.aliases, is_active: false })));
    expect(await screen.findByText("已停用")).toBeVisible();
  });

  it("按英雄打开同名皮肤优先级并沿用旧记录的名称和版本", async () => {
    const base = { game_id: 1, aliases: [], revision: 1, hero_id: null };
    vi.mocked(gameCatalogApi.list).mockResolvedValueOnce([
      { ...base, id: 1, kind: "hero", name: "吕布" }, { ...base, id: 2, kind: "hero", name: "孙尚香" },
      { ...base, id: 3, kind: "skin", name: "末日机甲", hero_id: 1 },
      { ...base, id: 4, kind: "skin", name: "末日机甲", hero_id: 2 },
    ]);
    const current = { name: "吕布-末日机甲", priority: 8, revision: 2, source: "人工", quality: "史诗" };
    vi.mocked(artworkRead).mockResolvedValueOnce([{ ...current, name: "孙尚香·末日机甲", revision: 5 }, current]);
    vi.mocked(saveSkin).mockResolvedValueOnce(undefined);
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "王者荣耀资料库" }));
    await ui.click(await screen.findByRole("tab", { name: /皮肤.*2/ }));
    await ui.click(await screen.findByRole("button", { name: "吕布·末日机甲展示优先级" }));
    expect(await screen.findByLabelText("皮肤全名")).toHaveValue(current.name);
    expect(screen.getByLabelText("皮肤全名")).toBeDisabled();
    await ui.type(screen.getByLabelText("排序依据"), "复核");
    await ui.click(screen.getByRole("button", { name: "保存优先级" }));
    expect(artworkRead).toHaveBeenCalledWith("/skin-values?game_id=1");
    await waitFor(() => expect(saveSkin).toHaveBeenCalledWith({ ...current, game_id: 1, source: "人工复核" }));
  });

  it("手机资料库搜索无匹配时可清空且新增英雄保留字段名", async () => {
    const base = window.matchMedia("");
    const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...base, media: query, matches: query.includes("max-width: 640px"),
    }));
    try {
      vi.mocked(gameCatalogApi.list).mockResolvedValueOnce([
        { game_id: 2, aliases: [], revision: 1, hero_id: null, id: 72, kind: "hero", name: "旅行者" },
      ]);
      renderLight(<GameTypeSettingsPanel />, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: "原神资料库" }));
      expect(await screen.findByText("旅行者")).toBeVisible();
      await ui.type(screen.getByPlaceholderText("搜名称、简称或属性"), "未找到");
      await ui.click(await screen.findByRole("button", { name: "清空搜索" }));
      expect(screen.getByText("旅行者")).toBeVisible();
      await ui.click(screen.getByRole("button", { name: "新增英雄" }));
      for (const label of ["英雄名称", "简称", "稀有属性", "价值等级"]) {
        expect(screen.getByText(label, { selector: "label" })).toBeVisible();
      }
    } finally {
      media.mockRestore();
    }
  });

  it("电脑资料库读取失败暂停写入并在重试后保留草稿", async () => {
    vi.mocked(gameCatalogApi.list).mockRejectedValueOnce(new Error("资料读取失败")).mockResolvedValueOnce([]);
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "王者荣耀资料库" }));
    expect(await screen.findByText("资料读取失败")).toBeVisible();
    expect(screen.queryByText("游戏资料加载失败")).toBeNull();
    for (const name of ["导入游戏资料", "AI 补充"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    const input = screen.getByPlaceholderText("英雄名称");
    await ui.type(input, "示例英雄");
    const add = screen.getByRole("button", { name: "新增英雄" });
    expect(add).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(add).toBeEnabled());
    expect(input).toHaveValue("示例英雄");
  });

  it("资料库按游戏查看皮肤归属并新增道具简称", async () => {
    const base = { game_id: 1, aliases: [], revision: 1, hero_id: null };
    vi.mocked(gameCatalogApi.list).mockResolvedValueOnce([
      { ...base, id: 1, kind: "hero", name: "吕布" },
      { ...base, id: 2, kind: "skin", name: "末日机甲", hero_id: 1 },
    ]);
    const attributes = { rarity: "限定", value_grade: "S", is_active: false };
    vi.mocked(gameCatalogApi.save).mockResolvedValueOnce({ ...base, id: 3, kind: "item", name: "荣耀水晶", aliases: ["水晶"], ...attributes });
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "王者荣耀资料库" }));
    await ui.click(await screen.findByRole("tab", { name: /皮肤.*1/ }));
    expect(await screen.findByText("末日机甲")).toBeVisible();
    expect(screen.getByText("吕布")).toBeVisible();
    await ui.click(screen.getByRole("tab", { name: /道具/ }));
    await ui.type(screen.getByLabelText("标准名称"), "荣耀水晶");
    await ui.type(screen.getByLabelText("简称"), "水晶");
    await ui.type(screen.getByLabelText("稀有属性"), "限定");
    await ui.type(screen.getByLabelText("价值等级"), "S");
    await ui.click(screen.getByRole("checkbox", { name: "启用" }));
    await ui.click(screen.getByRole("button", { name: "新增道具" }));
    expect(gameCatalogApi.save).toHaveBeenCalledWith(1, expect.objectContaining({ kind: "item", name: "荣耀水晶", aliases: ["水晶"], ...attributes }));
    expect(await screen.findByText("荣耀水晶")).toBeVisible();
    expect(screen.getByText("限定 / S")).toBeVisible();
    expect(screen.getByText("已停用")).toBeVisible();
  });
  it("按资料编号上传多张参考图，重试保留首张已成功的图片", async () => {
    const files = ["a", "b"].map(text => new File([text], text + ".png", { type: "image/png" }));
    vi.mocked(gameCatalogApi.list).mockResolvedValueOnce([
      { game_id: 2, aliases: [], revision: 1, hero_id: null, id: 72, kind: "hero", name: "旅行者" },
    ]);
    vi.mocked(gameCatalogApi.image).mockResolvedValue(new Blob(["preview"]));
    vi.mocked(gameCatalogApi.upload).mockResolvedValueOnce(10).mockRejectedValueOnce(new Error("第二张失败"))
      .mockResolvedValueOnce(10).mockResolvedValueOnce(11);
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:preview";
      static revokeObjectURL = vi.fn();
    });
    try {
      renderLight(<GameTypeSettingsPanel />, { user: "admin" });
      await ui.click(await screen.findByRole("button", { name: "原神资料库" }));
      await ui.click(await screen.findByRole("button", { name: "旅行者参考图" }));
      await ui.upload(screen.getByLabelText("选择参考图"), files);
      await ui.click(screen.getByRole("button", { name: "上传参考图" }));
      expect(await screen.findByText("第二张失败")).toBeVisible();
      expect(screen.getByText("旅行者 · 参考图（1）")).toBeVisible();
      await ui.click(screen.getByRole("button", { name: "上传参考图" }));
      expect(await screen.findByText("旅行者 · 参考图（2）")).toBeVisible();
      expect(gameCatalogApi.upload).toHaveBeenLastCalledWith(72, files[1], expect.stringContaining("data:image/png"));
      expect(gameCatalogApi.image).toHaveBeenCalledWith(11);
      cleanup();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("新增游戏类型时隐藏入口并使用保存和取消", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "新增游戏类型" }));
    expect(screen.queryByRole("button", { name: "新增游戏类型" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: "新增游戏类型" })).toBeInTheDocument();
  });
  it("游戏类型加载失败时显示不可用并暂停写入，重试后恢复", async () => {
    vi.mocked(gameTypesApi.list).mockRejectedValueOnce(new Error("游戏类型读取失败"));
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "重新加载" })).toBeVisible();
    expect(screen.queryByText("游戏类型数据不可用，请点击重新加载")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增游戏类型" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("王者荣耀")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增游戏类型" })).toBeEnabled();
  });

  it("库存账号摘要将游戏编码展示为中文名称", async () => {
    vi.mocked(gameTypesApi).list.mockResolvedValue([{
      id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true,
      is_default: true, channel_regions: [],
    }]);
    renderLight(<InventoryAccountSummary account={{ game_type: "game_01" } as never} />, { user: "admin" });
    expect(await screen.findByText("王者荣耀")).toBeInTheDocument();
  });

  it("修改渠道名称时保留原渠道编码", async () => {
    vi.mocked(gameTypesApi).list.mockResolvedValue([{
      id: 1, value: "game_01", name: "王者荣耀", sort_order: 10,
      is_active: true, is_default: true,
      channel_regions: [{ value: "channel_01", label: "安卓区" }],
    }] as never);
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑王者荣耀" }));
    const channel = screen.getByLabelText("渠道名称 1");
    await ui.clear(channel);
    await ui.type(channel, "安卓新版");
    await ui.click(screen.getByRole("button", { name: /保存游戏类型/ }));
    await waitFor(() => expect(vi.mocked(gameTypesApi).update).toHaveBeenCalledWith(1, {
      name: "王者荣耀", sort_order: 10,
      channel_regions: [{ value: "channel_01", label: "安卓新版" }],
      expected: { name: "王者荣耀", sort_order: 10, channel_regions: [{ value: "channel_01", label: "安卓区" }] },
    }));
  });

  it("展示游戏类型并可勾选默认游戏类型", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });

    expect(await screen.findByText("王者荣耀")).toBeInTheDocument();
    await ui.click(screen.getByRole("checkbox", { name: "原神设为默认" }));

    await waitFor(() => expect(vi.mocked(gameTypesApi).setDefault).toHaveBeenCalledWith(2, true));
  });

  it("手机只读员工展开和收起游戏类型详情", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    renderLight(<GameTypeSettingsPanel />, { user: "viewer" });
    const row = (await screen.findByText("王者荣耀")).closest("tr") as HTMLElement;
    await ui.click(within(row).getByRole("button", { name: "更多字段" }));
    expect(within(row).queryByText("操作")).not.toBeInTheDocument();
    const collapse = within(row).getByRole("button", { name: "收起字段" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await ui.click(collapse);
    expect(within(row).getByRole("button", { name: "更多字段" })).toHaveAttribute("aria-expanded", "false");
  });

  it("无主数据维护权限时只能查看默认游戏，不能发起修改", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "viewer" });
    const current = await screen.findByRole("checkbox", { name: "王者荣耀设为默认" });
    const other = screen.getByRole("checkbox", { name: "原神设为默认" });
    expect(current).toBeChecked();
    expect(current).toBeDisabled();
    expect(other).not.toBeChecked();
    expect(other).toBeDisabled();
    await ui.click(other);
    expect(gameTypesApi.setDefault).not.toHaveBeenCalled();
  });

  it("切换默认游戏进行中禁止其他写操作", async () => {
    let finish!: (value: never) => void;
    vi.mocked(gameTypesApi.setDefault).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("checkbox", { name: "原神设为默认" }));
    await waitFor(() => expect(gameTypesApi.setDefault).toHaveBeenCalled());
    expect(screen.getByRole("checkbox", { name: "原神设为默认" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "编辑王者荣耀" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "新增游戏类型" })).toBeDisabled();
    finish({} as never);
    await waitFor(() => expect(screen.getByRole("button", { name: "新增游戏类型" })).toBeEnabled());
  });

  it("游戏类型可上移并提交原顺序", async () => {
    vi.mocked(gameTypesApi.reorder).mockResolvedValue([] as never);
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "上移原神" }));
    await waitFor(() => expect(gameTypesApi.reorder).toHaveBeenCalledWith([2, 1], [1, 2]));
  });

  it("管理员可新增游戏类型", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });

    await screen.findByText("王者荣耀");
    await ui.click(screen.getByRole("button", { name: "新增游戏类型" }));
    await ui.type(await screen.findByPlaceholderText("如：王者荣耀"), "和平精英");
    await ui.click(within(screen.getByPlaceholderText("如：王者荣耀").closest("form")!).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(vi.mocked(gameTypesApi).create).toHaveBeenCalledWith({ name: "和平精英", channel_regions: [] }));
  });

  it("手机点击编辑会把焦点移到游戏编辑区，重复选择同一条也会定位", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    const record = (await screen.findByText("原神")).closest(".h5-record") as HTMLElement;
    await ui.click(within(record).getByRole("button", { name: "更多字段" }));
    const edit = await screen.findByRole("button", { name: "编辑原神" });
    await ui.click(edit);
    const heading = screen.getByRole("region", { name: "编辑游戏类型" });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByPlaceholderText("如：王者荣耀")).toHaveValue("原神");
    await ui.click(edit);
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it("管理员可编辑游戏类型名称和排序", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });

    await screen.findByText("王者荣耀");
    await ui.click(screen.getByRole("button", { name: "编辑王者荣耀" }));
    await ui.clear(screen.getByPlaceholderText("如：王者荣耀"));
    await ui.type(screen.getByPlaceholderText("如：王者荣耀"), "王者荣耀手游");
    await ui.click(screen.getByRole("button", { name: /保存游戏类型/ }));

    await waitFor(() => expect(vi.mocked(gameTypesApi).update).toHaveBeenCalledWith(1, {
      name: "王者荣耀手游",
      sort_order: 10,
      channel_regions: [],
      expected: { name: "王者荣耀", sort_order: 10, channel_regions: [] },
    }));
  });

  it("游戏类型保存期间不能切换或取消编辑", async () => {
    let finish!: (value: never) => void;
    vi.mocked(gameTypesApi.update).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑王者荣耀" }));
    await ui.click(screen.getByRole("button", { name: "保存游戏类型" }));
    await waitFor(() => expect(gameTypesApi.update).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "编辑原神" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(screen.getByPlaceholderText("如：王者荣耀")).toHaveValue("王者荣耀");
    finish({} as never);
    await waitFor(() => expect(screen.getByRole("button", { name: "新增游戏类型" })).toBeEnabled());
  });

  it("编辑游戏类型时不能删除当前类型，取消后恢复", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    const row = (await screen.findByText("原神")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑原神" }));
    expect(within(row).getByRole("button", { name: "删除" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(within(row).getByRole("button", { name: "删除" })).toBeEnabled();
  });

  it("其他标签页刷新后提交仍使用编辑时的快照", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑王者荣耀" }));
    vi.mocked(gameTypesApi.list).mockResolvedValue([
      { id: 1, value: "game_01", name: "新名称", sort_order: 10, is_active: true, is_default: true, channel_regions: [{ value: "channel_01", label: "新渠道" }] },
    ]);
    vi.mocked(gameTypesApi.update).mockRejectedValueOnce(new Error("游戏类型已被其他人修改"));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: "hj.reference-data-changed", newValue: JSON.stringify({ resource: "gameTypes" }) })));
    expect(await screen.findByText("新名称")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "保存游戏类型" }));
    await waitFor(() => expect(gameTypesApi.update).toHaveBeenCalledWith(1, expect.objectContaining({
      expected: { name: "王者荣耀", sort_order: 10, channel_regions: [] },
    })));
    expect(await screen.findByText(/游戏类型已被其他人修改/)).toBeInTheDocument();
    expect(screen.getByPlaceholderText("如：王者荣耀")).toHaveValue("王者荣耀");
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText(/游戏类型已被其他人修改/)).not.toBeInTheDocument());
    expect(screen.getByPlaceholderText("如：王者荣耀")).toHaveValue("王者荣耀");
    await ui.click(screen.getByRole("button", { name: "编辑新名称" }));
    expect(screen.getByPlaceholderText("如：王者荣耀")).toHaveValue("新名称");
  });
});

describe("GameTypeSettingsPanel：表单细节", () => {
  beforeEach(() => {
    vi.mocked(gameTypesApi).list.mockResolvedValue([]);
  });

  it("新增入口展开游戏类型表单并可取消", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });
    expect(screen.queryByPlaceholderText("如：王者荣耀")).not.toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "新增游戏类型" }));
    expect(await screen.findByPlaceholderText("如：王者荣耀")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByPlaceholderText("如：王者荣耀")).not.toBeInTheDocument();
  });

  it("does not let browser form-history values appear as game type suggestions", async () => {
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });

    await ui.click(await screen.findByRole("button", { name: "新增游戏类型" }));
    const input = await screen.findByPlaceholderText("如：王者荣耀");
    expect(input).toHaveAttribute("name", "game_type_name");
    expect(input).toHaveAttribute("autocomplete", "off");
  });

  it("新建时勾选默认类型 → payload 带 is_default（后端 create 支持，edit 不传）", async () => {
    vi.mocked(gameTypesApi).create.mockResolvedValue({ id: 3, value: "game_03", name: "蛋仔派对", sort_order: 0, is_active: true, is_default: true });
    renderLight(<GameTypeSettingsPanel />, { user: "admin" });

    await ui.click(await screen.findByRole("button", { name: "新增游戏类型" }));
    await ui.type(await screen.findByPlaceholderText("如：王者荣耀"), "蛋仔派对");
    await ui.click(screen.getByRole("switch", { name: "默认" }));
    await ui.click(within(screen.getByPlaceholderText("如：王者荣耀").closest("form")!).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(vi.mocked(gameTypesApi).create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "蛋仔派对", is_default: true }),
    ));
  });
});
