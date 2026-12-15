import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { SkinValues } from "@/workbench/artwork/SkinValues";
import { ArtworkPage } from "@/workbench/artwork/ArtworkPage";
import { saveSkin, artworkRead, uploadImage, artworkWrite, type Detail } from "@/shared/api/artwork.api";
import { aiTrainingApi } from "@/shared/api/aiTraining.api";
import { AccountDescription } from "@/workbench/artwork/AccountDescription";

vi.mock("@/shared/api/aiTraining.api");
vi.mock("@/shared/hooks/useGameReferences", () => ({ useGameReferences: () => ({
  data: [{ id: 3, name: "王者荣耀", is_active: true }], loading: false,
}) }));
vi.mock("@/shared/api/artwork.api", () => ({ saveSkin: vi.fn(), artworkWrite: vi.fn(), artworkRead: vi.fn(), uploadImage: vi.fn(), artworkImage: async () => new Blob(), requestKey: () => "a".repeat(32) }));
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: () => true }) }));

const job: Detail = {
  id: 18, revision: 2, status: "SUCCEEDED", kind: "DESCRIBE", result: { description: "苹果QQ" },
  created_at: "", created_by: "甲", error: "", recovery: "", step: "", inputs: [1], instructions: "",
  preview_id: 1, versions: [18],
};

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("复制当前描述并保存，连续点击只写一次", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const reload = vi.fn();
  vi.mocked(artworkWrite).mockResolvedValue(18);
  render(<AccountDescription job={job} reload={reload} />);
  fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "苹果QQ 瑶差无双" } });
  fireEvent.click(screen.getByRole("button", { name: "复制描述" }));
  await screen.findByText("已复制");
  expect(writeText).toHaveBeenCalledWith("苹果QQ 瑶差无双");
  const save = screen.getByRole("button", { name: "保存描述" });
  fireEvent.click(save);
  fireEvent.click(save);
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(artworkWrite).toHaveBeenCalledTimes(1);
  expect(artworkWrite).toHaveBeenCalledWith("works/18/description",
    { description: "苹果QQ 瑶差无双", expected_revision: 2 }, expect.any(String));
  expect(save).toBeDisabled();
});

it("多人更新不覆盖当前草稿，可载入最新描述", () => {
  const view = render(<AccountDescription job={job} reload={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "草稿" } });
  view.rerender(<AccountDescription job={{ ...job, revision: 3, result: { description: "新文案" } }} reload={vi.fn()} />);
  expect(screen.getByLabelText("账号描述")).toHaveValue("草稿");
  expect(screen.getByRole("button", { name: "保存描述" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "载入最新内容" }));
  expect(screen.getByLabelText("账号描述")).toHaveValue("新文案");
});

it("AI描述入口上传账号图后直接进入文案详情，不展示成品图操作", async () => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:preview";
    static revokeObjectURL = vi.fn();
  });
  vi.mocked(artworkRead).mockImplementation(async path => (
    path === "/runtime?describe=true" ? { mode: "CLOUD", provider: "模拟服务" } : job
  ) as never);
  vi.mocked(uploadImage).mockResolvedValue(1);
  vi.mocked(artworkWrite).mockResolvedValue(18);
  render(<MemoryRouter initialEntries={["/workbench/artwork/describe"]}><ArtworkPage /></MemoryRouter>);
  await screen.findByText(/模拟服务/);
  const image = new File(["img"], "a.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("＋ 选择账号截图"), { target: { files: [image] } });
  fireEvent.click(screen.getByRole("button", { name: "生成账号描述" }));
  expect(await screen.findByLabelText("账号描述")).toHaveValue("苹果QQ");
  expect(artworkWrite).toHaveBeenCalledWith("descriptions", { asset_ids: [1], instructions: "" }, expect.any(String));
  expect(screen.queryByText("下载原图")).not.toBeInTheDocument();
  expect(screen.queryByText("加入学习库")).not.toBeInTheDocument();
});

it("无模型时可粘贴原文并追加 TXT，保存后进入纯文字作品", async () => {
  vi.mocked(artworkRead).mockImplementation(async path => (
    path === "/runtime?describe=true" ? { mode: null } :
    path.startsWith("/jobs?") ? { total: 1, items: [{ ...job, preview_id: null, description_preview: "已保存的描述摘要" }] } : {
      ...job, inputs: [], preview_id: null, instructions: "苹果QQ\n瑶差无双", result: { description: "✨ 苹果QQ\n💖 瑶差无双" },
    }
  ) as never);
  vi.mocked(artworkWrite).mockResolvedValue(18);
  render(<MemoryRouter initialEntries={["/workbench/artwork/describe"]}><ArtworkPage /></MemoryRouter>);
  const submit = screen.getByRole("button", { name: "文字转描述" });
  expect(submit).toBeDisabled();
  const input = screen.getByLabelText("账号原文");
  fireEvent.change(input, { target: { value: "苹果QQ" } });
  const file = new File(["瑶差无双"], "描述.txt", { type: "text/plain" });
  Object.defineProperty(file, "text", { value: async () => "瑶差无双" });
  fireEvent.change(screen.getByLabelText("导入 TXT"), { target: { files: [file] } });
  await waitFor(() => expect(input).toHaveValue("苹果QQ\n瑶差无双"));
  fireEvent.click(screen.getByText(/补充售价/));
  fireEvent.change(screen.getByLabelText("编号"), { target: { value: "YYW410" } });
  fireEvent.click(submit);
  expect(await screen.findByLabelText("账号描述")).toHaveValue("✨ 苹果QQ\n💖 瑶差无双");
  expect(artworkWrite).toHaveBeenCalledWith("descriptions/text", { text: "苹果QQ\n瑶差无双", use_model: false, details: { code: "YYW410" } }, expect.any(String));
  fireEvent.click(screen.getByText("加入描述学习库"));
  expect(screen.getByLabelText("训练原文")).toHaveValue("苹果QQ\n瑶差无双");
  expect(screen.getByLabelText("满意成稿")).toHaveValue("✨ 苹果QQ\n💖 瑶差无双");
  expect(uploadImage).not.toHaveBeenCalled();
  expect(screen.queryByText("账号截图")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("link", { name: "返回作品库" }));
  fireEvent.click(await screen.findByText("已保存的描述摘要"));
  expect(artworkRead).toHaveBeenCalledWith("/jobs?kind=DESCRIBE&status=&offset=0", expect.any(AbortSignal));
  expect(await screen.findByLabelText("账号描述")).toHaveValue("✨ 苹果QQ\n💖 瑶差无双");
});

it("图片清单提取后可校对原文并从同一作品生成新版本", async () => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:preview";
    static revokeObjectURL = vi.fn();
  });
  vi.mocked(artworkRead).mockImplementation(async path => (
    path === "/runtime?describe=true" ? { mode: "CLOUD", provider: "模拟服务" } : {
      ...job, result: { extracted_text: "【传说皮】无双飞将", text_indices: [0], description: "传说：无双飞将" },
    }
  ) as never);
  vi.mocked(artworkWrite).mockResolvedValue(19);
  render(<MemoryRouter initialEntries={["/workbench/artwork/works/18"]}><ArtworkPage /></MemoryRouter>);
  fireEvent.click(await screen.findByText("核对图片提取的原文，补充资料"));
  const input = screen.getByLabelText("账号原文");
  expect(input).toHaveValue("【传说皮】无双飞将");
  fireEvent.change(input, { target: { value: "89传说【传说皮】无双飞将" } });
  fireEvent.click(screen.getByRole("button", { name: "生成新版本" }));
  await waitFor(() => expect(artworkWrite).toHaveBeenCalledWith("descriptions/text",
    { source_id: 18, text: "89传说【传说皮】无双飞将", details: {}, use_model: false }, expect.any(String)));
});

it("描述训练保留切换前草稿，提交成对样本并停用", async () => {
  const pair = { original: "V10 1无双", target: "🔥无双：时之魔女" };
  let enabled = true;
  vi.mocked(artworkRead).mockImplementation(async path => (path === "/runtime?describe=true" ? { mode: null } :
    { total: 1, items: [{ id: 7, revision: 1, ...pair, enabled, created_by: "测试",
      model: { order: ["无双"], marks: { 无双: "🔥" }, separators: {} } }] }) as never);
  vi.mocked(artworkWrite).mockImplementation(async path => {
    if (path.endsWith("state")) enabled = false;
    return 7;
  });
  render(<MemoryRouter initialEntries={["/workbench/artwork/describe"]}><ArtworkPage /></MemoryRouter>);
  fireEvent.click(screen.getByText("学习库"));
  fireEvent.change(screen.getByLabelText("训练原文"), { target: { value: pair.original } });
  fireEvent.click(screen.getByText("生成描述"));
  fireEvent.click(screen.getByText("学习库"));
  expect(screen.getByLabelText("训练原文")).toHaveValue(pair.original);
  fireEvent.change(screen.getByLabelText("满意成稿"), { target: { value: pair.target } });
  fireEvent.click(screen.getByRole("button", { name: "训练并启用" }));
  await screen.findByText(/样本 #7 已启用/);
  expect(artworkWrite).toHaveBeenCalledWith("description-training", pair, expect.any(String));
  fireEvent.click(screen.getByRole("button", { name: /停\s*用/ }));
  await screen.findByText("已停用");
  expect(artworkWrite).toHaveBeenCalledWith("description-training/7/state",
    { enabled: false, expected_revision: 1 }, expect.any(String));
});

it("作图原入口可调整已有皮肤优先级，失败后保留输入并可重试", async () => {
  const current = { name: "吕布·末日机甲", quality: "史诗", source: "人工", revision: 3, priority: 5 };
  vi.mocked(artworkRead).mockResolvedValue([current]);
  vi.mocked(saveSkin).mockRejectedValueOnce(new Error("保存失败")).mockResolvedValueOnce(undefined);
  render(<SkinValues />);
  fireEvent.click(screen.getByText("皮肤价值库"));
  fireEvent.click(await screen.findByRole("button", { name: /调 *整/ }));
  fireEvent.change(screen.getByLabelText("排序依据"), { target: { value: "复核" } });
  fireEvent.click(screen.getByText("保存优先级"));
  await screen.findByText(/保存失败/);
  expect(screen.getByLabelText("排序依据")).toHaveValue("复核");
  fireEvent.click(screen.getByText("保存优先级"));
  await waitFor(() => expect(screen.getByLabelText("皮肤全名")).toHaveValue(""));
  expect(saveSkin).toHaveBeenLastCalledWith({ ...current, source: "复核" });
});

it("同一作品的作图和描述反馈按游戏分别生效，描述草稿不直接覆盖作品", async () => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:preview";
    static revokeObjectURL = vi.fn();
  });
  vi.mocked(artworkRead).mockImplementation(async path => (path === "/runtime" ? { mode: "CLOUD" } : {
    ...job, kind: "GENERATE", game_id: 3, output_id: 7, instructions: "限定优先",
    result: { style: { columns: 3 }, summary: "展示两款", description: "苹果QQ", evidence: [{ name: "凤求凰" }, { name: "天鹅之梦" }] },
  }) as never);
  render(<MemoryRouter initialEntries={["/workbench/artwork/works/18"]}><ArtworkPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "作图加入训练" }));
  fireEvent.click(screen.getByRole("button", { name: "保存并生效" }));
  await screen.findByText(/作图反馈已保存并生效/);
  expect(aiTrainingApi.create).toHaveBeenCalledWith("artwork", {
    input: "限定优先", output: "展示两款，3 列，展示顺序 凤求凰、天鹅之梦", game_id: 3, feedback: "sample", correction: "",
  }, expect.any(String));
  fireEvent.change(screen.getByLabelText("账号描述"), { target: { value: "安卓QQ" } });
  fireEvent.click(screen.getByRole("button", { name: "描述纠正" }));
  expect(screen.getByLabelText("纠正结果")).toHaveValue("安卓QQ");
  fireEvent.click(screen.getByRole("button", { name: "保存并生效" }));
  await screen.findByText(/描述反馈已保存并生效/);
  expect(aiTrainingApi.create).toHaveBeenLastCalledWith("description", expect.objectContaining({
    output: "苹果QQ", game_id: 3, feedback: "correct", correction: "安卓QQ",
  }), expect.any(String));
  expect(artworkWrite).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "作图教给知识库" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "描述教给知识库" })).toBeEnabled();
});

it("样图详情显示布局，启用与撤回使用最新版本", async () => {
  let revision = 2;
  let review = "withdrawn";
  vi.mocked(artworkRead).mockImplementation(async path => (path === "/runtime" ? { mode: null } :
    { ...job, kind: "LEARN", revision, review, result: { style: { columns: 3, featured: 2, gap: 12, background: "#002244" } } }) as never);
  vi.mocked(artworkWrite).mockImplementation(async () => {
    revision++;
    review = revision === 3 ? "approved" : "withdrawn";
    return job.id;
  });
  render(<MemoryRouter initialEntries={["/workbench/artwork/samples/18"]}><ArtworkPage /></MemoryRouter>);
  fireEvent.click(await screen.findByRole("button", { name: "启用样图" }));
  expect(artworkWrite).toHaveBeenCalledWith("samples/18/state", { enabled: true, expected_revision: 2 }, expect.any(String));
  fireEvent.click(await screen.findByRole("button", { name: "撤回样图" }));
  await screen.findByText(/已撤回/);
  expect(artworkWrite).toHaveBeenCalledWith("samples/18/state", { enabled: false, expected_revision: 3 }, expect.any(String));
});

it("筛选结果缩减后自动回到最后有效页并保留作品状态", async () => {
  vi.mocked(artworkRead).mockImplementation(async path => (path === "/runtime" ? { mode: "CLOUD" } : {
    total: 25, items: path.includes("offset=24") ? [{ ...job, preview_id: null }] : [],
  }));
  render(<MemoryRouter initialEntries={["/workbench/artwork/works?status=FAILED&page=3"]}><ArtworkPage /></MemoryRouter>);
  await waitFor(() => expect(artworkRead).toHaveBeenCalledWith("/jobs?kind=GENERATE&status=FAILED&offset=24", expect.anything()));
  expect(await screen.findByText("共 25 项")).toBeVisible();
  expect(screen.queryByText("清空筛选")).toBeNull();
});
