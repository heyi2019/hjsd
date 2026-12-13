import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiTrainingPanel } from "@/settings/ai_training/AiTrainingPanel";
import { api } from "@/shared/api/client";
import type { TrainingLibrary, TrainingSample } from "@/shared/api/aiTraining.api";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";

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
  denied.add("option-set.manage");
  const view = render(<AiTrainingPanel feature="finder" />);
  denied.clear();
  denied.add("wechat.read");
  view.rerender(<AiTrainingPanel feature="acquisition" />);
  denied.add("artwork.use");
  view.rerender(<AiTrainingPanel feature="description" />);
  expect(get).not.toHaveBeenCalled();

  denied.clear();
  let resolve!: () => void;
  get.mockReturnValueOnce(new Promise(done => { resolve = () => done({ data: library() }); }))
    .mockResolvedValueOnce({ data: library({ input: "优先展示限定皮肤" }) });
  view.rerender(<AiTrainingPanel feature="finder" />);
  view.rerender(<AiTrainingPanel feature="artwork" />);
  await screen.findByText(/优先展示限定皮肤/);
  await act(async () => resolve());
  expect(screen.queryByText(/找个王者荣耀的号/)).not.toBeInTheDocument();
  expect(get).toHaveBeenLastCalledWith("/ai-training/artwork", { bypassCache: true });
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
  const confirm = await screen.findByRole("button", { name: "确认导入" });
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await screen.findByText("新增 0 条，跳过 1 条")).toBeVisible();
  expect(post).toHaveBeenCalledWith("/ai-training/finder/import", { items: [row] }, expect.anything());
});
