import { MemoryRouter } from "react-router-dom";
import { within, act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiTrainingPanel } from "@/settings/ai_training/AiTrainingPanel";
import { api } from "@/shared/api/client";
import type { TrainingLibrary, TrainingSample } from "@/shared/api/aiTraining.api";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";

vi.mock("@/shared/api/orders-api/list-columns", () => ({ listColumnsApi: { all: async () => [
  { code: "AI_DESCRIPTION_TRAINING", columns: [], view: { page_size: 100 } },
  { code: "AI_ARTWORK_TRAINING", columns: [], view: { page_size: 20 } },
] } }));

const denied = vi.hoisted(() => new Set<string>());
vi.mock("@/shared/state/session", () => ({ useSession: () => ({ can: (permission: string) => !denied.has(permission) }) }));
vi.mock("@/shared/hooks/useGameReferences", () => ({ useGameReferences: () => ({
  data: [{ id: 8, name: "王者荣耀", is_active: true }], loading: false,
}) }));

const item: TrainingSample = {
  id: "123", version: 1, input: "找个王者荣耀的号", output: "苹果区", game_id: 8,
  feedback: "sample", correction: "", status: "approved", accurate: null, updated_at: "2026-12-14T11:00:00", updated_by: "甲",
};
function library(update: Partial<TrainingSample> = {}): TrainingLibrary {
  const row = { ...item, ...update };
  return { items: [row], stats: {
    total: 1, pending: Number(row.status === "pending"), approved: Number(row.status === "approved"),
    withdrawn: Number(row.status === "withdrawn"), adopted: 0, corrected: 0,
    evaluated: Number(row.accurate !== null), accurate: Number(row.accurate === true),
    accuracy: row.accurate === null ? null : Number(row.accurate) * 100, adoption_rate: null, correction_rate: null,
  } };
}
beforeEach(() => { denied.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

it("管理权限和对应业务权限分别生效，切换专项时旧请求不能回写", async () => {
  const get = vi.spyOn(api, "get");
  denied.add("option-set.ai");
  const view = render(<AiTrainingPanel feature="finder" />, { wrapper: MemoryRouter });
  denied.clear();
  denied.add("wechat.read");
  view.rerender(<AiTrainingPanel feature="acquisition" />);
  denied.add("artwork.use");
  view.rerender(<AiTrainingPanel feature="description" />);
  expect(get).not.toHaveBeenCalled();

  denied.clear();
  let resolve!: () => void;
  get.mockReturnValueOnce(new Promise(done => { resolve = () => done({ data: library() }); }))
    .mockImplementation(async path => ({ data: path === "/ai-training/artwork"
      ? library({ input: "优先展示限定皮肤" }) : { total: 0, items: [] } }));
  view.rerender(<AiTrainingPanel feature="finder" />);
  view.rerender(<AiTrainingPanel feature="artwork" />);
  await screen.findByText(/优先展示限定皮肤/);
  await act(async () => resolve());
  expect(screen.queryByText(/找个王者荣耀的号/)).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith("/ai-training/artwork", { bypassCache: true });
});

it("恢复启用、人工判错、修改立即生效、撤回分别携带最新版本，准确率按人工评测显示", async () => {
  vi.spyOn(api, "get").mockResolvedValueOnce({ data: library({ status: "withdrawn" }) })
    .mockResolvedValueOnce({ data: library({ status: "approved", version: 2 }) })
    .mockResolvedValueOnce({ data: library({ status: "approved", accurate: false, version: 3 }) })
    .mockResolvedValueOnce({ data: library({ correction: "未限定区服", version: 4 }) })
    .mockResolvedValueOnce({ data: library({ status: "withdrawn", version: 5 }) });
  const post = vi.spyOn(api, "post").mockResolvedValue({ data: item });
  const put = vi.spyOn(api, "put").mockResolvedValue({ data: item });
  render(<AiTrainingPanel feature="finder" />);
  fireEvent.click(await screen.findByRole("button", { name: "恢复启用" }));
  expect(post).toHaveBeenCalledWith("/ai-training/finder/123/review", { status: "approved", version: 1 });
  await screen.findByText("已启用");
  fireEvent.click(screen.getByRole("button", { name: "标为有误" }));
  expect(post).toHaveBeenLastCalledWith("/ai-training/finder/123/evaluate", { accurate: false, version: 2 });
  await screen.findByText(/准确率 0%/);
  expect(screen.getByText(/暂停引用，请补充/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "编辑样本" }));
  fireEvent.change(screen.getByLabelText("纠正结果"), { target: { value: "未限定区服" } });
  fireEvent.click(screen.getByRole("button", { name: "保存并生效" }));
  expect(put).toHaveBeenCalledWith("/ai-training/finder/123", expect.objectContaining({ version: 3, correction: "未限定区服", game_id: 8 }));
  await screen.findByText(/未限定区服/);
  expect(screen.getByText("已启用")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "撤回样本" }));
  expect(post).toHaveBeenLastCalledWith("/ai-training/finder/123/review", { status: "withdrawn", version: 4 });
  await screen.findByText("已撤回");
});

it("纠正需提供不同的结果，同一草稿防重并复用请求键，修改后使用新键", async () => {
  const post = vi.spyOn(api, "post").mockRejectedValueOnce(new Error("第一次连接中断"))
    .mockRejectedValueOnce(new Error("第二次连接中断")).mockResolvedValue({ data: item });
  render(<AiFeedback feature="description" input="多款限定皮肤" output="限定一款" gameId={8} />);
  fireEvent.click(screen.getByRole("button", { name: "描述纠正" }));
  const submit = screen.getByRole("button", { name: "保存并生效" });
  expect(submit).toBeDisabled();
  const field = screen.getByLabelText("纠正结果");
  fireEvent.change(field, { target: { value: "限定一款" } });
  expect(submit).toBeDisabled();
  fireEvent.change(field, { target: { value: "限定多款" } });
  fireEvent.click(submit);
  fireEvent.click(submit);
  await screen.findByText(/第一次连接中断/);
  expect(post).toHaveBeenCalledTimes(1);
  fireEvent.click(submit);
  await screen.findByText(/第二次连接中断/);
  expect(post.mock.calls[0]).toEqual(post.mock.calls[1]);
  fireEvent.change(field, { target: { value: "限定多款，含凤求凰" } });
  fireEvent.click(submit);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("已保存并生效"));
  expect(post).toHaveBeenLastCalledWith("/ai-training/description", expect.objectContaining({
    game_id: 8, feedback: "correct", correction: "限定多款，含凤求凰", request_id: expect.any(String),
  }));
  expect((post.mock.calls[0][1] as { request_id: string }).request_id)
    .not.toEqual((post.mock.calls[2][1] as { request_id: string }).request_id);
});

it("专项 JSONL 导出使用游戏名，导回需本人确认，重复项显示跳过", async () => {
  vi.spyOn(api, "get").mockResolvedValue({ data: library() });
  const post = vi.spyOn(api, "post").mockResolvedValue({ data: { created: 0, skipped: 1 } });
  const download = vi.spyOn(await import("@/shared/api/download"), "downloadBlob").mockImplementation(() => {});
  render(<AiTrainingPanel feature="finder" />);
  await screen.findByText(item.input);
  fireEvent.click(screen.getByRole("button", { name: "导出找号样本" }));
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  const blob = download.mock.calls[0][0];
  const text = await new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
  const row = JSON.parse(text);
  expect(row.game).toBe("王者荣耀");
  expect(row.id).toBeUndefined();
  fireEvent.change(screen.getByLabelText("找号样本文件"), { target: { files: [{ name: "样本.jsonl", text: async () => text }] } });
  // 解析完成时草稿已显示，异步操作仍可能处于 pending，等按钮可用后再确认。
  const confirm = await screen.findByRole("button", { name: "确认导入" });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await screen.findByText("新增 0 条，跳过 1 条")).toBeVisible();
  expect(post).toHaveBeenCalledWith("/ai-training/finder/import", { items: [row] }, expect.anything());
});

it("获客纠正与评测分别筛选，共用最新样本且保留各页签搜索", async () => {
  const data = library();
  data.items.push({ ...item, id: "2", input: "已纠正内容", feedback: "correct", correction: "新答案" },
    { ...item, id: "3", input: "判错反馈", accurate: false });
  vi.spyOn(api, "get").mockResolvedValue({ data });
  render(<AiTrainingPanel feature="acquisition" />);
  await screen.findByText(item.input);
  fireEvent.change(within(screen.getByRole("tabpanel", { name: "训练样本" })).getByLabelText("搜索专项样本"), { target: { value: "王者" } });
  const open = (name: string) => {
    fireEvent.click(screen.getByRole("tab", { name }));
    return within(screen.getByRole("tabpanel", { name }));
  };
  const corrections = open("纠正记录");
  expect(corrections.getByText("新答案")).toBeVisible();
  expect(corrections.queryByText("判错反馈")).toBeNull();
  const reviewed = open("评测记录");
  expect(reviewed.getByText("判错反馈")).toBeVisible();
  expect(reviewed.queryByText("新答案")).toBeNull();
  const samples = open("训练样本");
  const search = samples.getByLabelText("搜索专项样本");
  expect(search).toHaveValue("王者");
  fireEvent.change(search, { target: { value: "无匹配的关键词" } });
  fireEvent.click(samples.getByRole("button", { name: "清空筛选" }));
  expect(search).toHaveFocus();
  expect(search).toHaveValue("");
  expect(samples.getByText(item.input)).toBeVisible();
});

it("样图与描述学习库在页签内展示并按各自列表偏好请求分页", async () => {
  const get = vi.spyOn(api, "get").mockImplementation(async path => {
    if (path.startsWith("/artwork/assets/8/content")) return { data: new Blob(["test"], { type: "image/png" }) };
    if (path === "/artwork/jobs/18") return { data: { result: { techniques: ["保持人物居中"] } } };
    if (path.startsWith("/artwork/samples")) return { data: { total: 1, items: [
      { id: 18, preview_id: 8, created_at: "2026-12-10T08:00", created_by: "甲", status: "SUCCEEDED", kind: "LEARN" },
    ] } };
    if (path.startsWith("/artwork/description-training")) return { data: { total: 101, items: [
      { id: 19, original: "原始内容", target: path.includes("offset=100") ? "第二页成稿" : "第一版成稿", enabled: true },
    ] } };
    return { data: library() };
  });
  const view = render(<MemoryRouter><AiTrainingPanel feature="artwork" /></MemoryRouter>);
  fireEvent.click(screen.getByRole("tab", { name: "样图学习库" }));
  const techniques = await screen.findByText("布局与裁剪技巧");
  expect(get.mock.calls.some(([path]) => path === "/artwork/assets/8/content")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "查看样图原图 8" }));
  await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toBeVisible());
  expect(get.mock.calls.filter(([path]) => path === "/artwork/assets/8/content")).toHaveLength(1);
  fireEvent.click(document.querySelector(".ant-image-preview-img")!);
  expect(document.querySelector(".ant-image-preview-img")).toBeNull();
  expect(techniques).toHaveClass("h5-detail-trigger");
  expect(techniques.closest("details")).not.toHaveAttribute("open");
  expect(get.mock.calls.some(([path]) => path === "/artwork/jobs/18")).toBe(false);
  fireEvent.click(techniques);
  expect(await screen.findByText("保持人物居中")).toBeVisible();
  fireEvent.click(techniques);
  await waitFor(() => expect(screen.queryByText("保持人物居中")).toBeNull());
  expect(get).toHaveBeenCalledWith("/artwork/samples?status=&offset=0&limit=20", expect.anything());
  view.rerender(<MemoryRouter><AiTrainingPanel feature="description" /></MemoryRouter>);
  fireEvent.click(screen.getByRole("tab", { name: "描述学习库" }));
  await screen.findByText("第一版成稿");
  fireEvent.click(within(screen.getByLabelText("描述学习库分页")).getByTitle("2"));
  await screen.findByText("第二页成稿");
  expect(get).toHaveBeenCalledWith("/artwork/description-training?offset=100&limit=100", expect.anything());
});

it("描述学习库页数减少时使用后台每页条数补取有效页", async () => {
  let total = 101;
  vi.spyOn(api, "get").mockImplementation(async path => {
    if (!path.startsWith("/artwork/description-training")) return { data: library() };
    if (path.includes("offset=100")) {
      total = 2;
      return { data: { total, items: [] } };
    }
    return { data: { total, items: [{ id: 1, original: "原文内容", target: total === 2 ? "更新后成稿" : "旧成稿", enabled: true }] } };
  });
  render(<MemoryRouter><AiTrainingPanel feature="description" /></MemoryRouter>);
  fireEvent.click(screen.getByRole("tab", { name: "描述学习库" }));
  const pager = await screen.findByLabelText("描述学习库分页");
  fireEvent.click(within(pager).getByTitle("2"));
  expect(await screen.findByText("更新后成稿")).toBeVisible();
  expect(screen.getByText("共 2 条")).toBeVisible();
});
