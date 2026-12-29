import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { StudioImportPanel } from "@/settings/imports/StudioImportPanel";
import { studioImportApi } from "@/shared/api/studioImport.api";
vi.mock("@/shared/api/studioImport.api", () => ({ studioImportApi: { preview: vi.fn(), execute: vi.fn(), template: vi.fn() } }));
const row = { row: 2, occurred_on: "2026-12-19", direction: "IN", pool_name: "账户", category: "其他收入", amount: "10.00", note: null };
it("预检错误阻止入账，换文件清空预检，失败重试复用请求键，成功后禁止再次导入", async () => {
  vi.mocked(studioImportApi.preview).mockResolvedValueOnce({ rows: [row], errors: [{ row: 3, message: "金额无效" }] }).mockResolvedValue({ rows: [row], errors: [] });
  vi.mocked(studioImportApi.execute).mockRejectedValueOnce(new Error("网络中断")).mockResolvedValue({ count: 1 });
  renderLight(<StudioImportPanel />, { user: "admin" });
  const confirm = screen.getByRole("button", { name: "确认导入" });
  const select = () => fireEvent.change(screen.getByLabelText("选择工作室运营文件"), { target: { files: [new File(["x"], "studio.xlsx")] } });
  select();
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  await screen.findByText("金额无效");
  expect(confirm).toBeDisabled();
  select();
  expect(screen.queryByText("金额无效")).toBeNull();
  expect(confirm).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm); fireEvent.click(confirm);
  await waitFor(() => expect(studioImportApi.execute).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await screen.findByText("已导入 1 笔工作室运营流水");
  expect(studioImportApi.execute).toHaveBeenCalledTimes(2);
  expect(vi.mocked(studioImportApi.execute).mock.calls[0][1]).toBe(vi.mocked(studioImportApi.execute).mock.calls[1][1]);
  expect(confirm).toBeDisabled();
});

it.each(["PC", "H5"])("%s 重复批次显示原经办及金额，只有本次预检明确确认后才能再入账", async device => {
  if (device === "H5") {
    const original = vi.mocked(window.matchMedia).getMockImplementation()!;
    const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...original(query), matches: query.includes("max-width: 640px"),
    }));
    onTestFinished(() => media.mockRestore());
  }
  const duplicate = { actor: "王经理", imported_at: "2026-12-25T13:26:00", income: "10.00", expense: "0.00", count: 1, confirmation: "batch2" };
  vi.mocked(studioImportApi.preview).mockResolvedValue({ rows: [row], errors: [], duplicate });
  vi.mocked(studioImportApi.execute).mockResolvedValue({ count: 1 });
  renderLight(<StudioImportPanel />, { user: "admin" });
  const file = new File(["x"], "studio.xlsx");
  fireEvent.change(screen.getByLabelText("选择工作室运营文件"), { target: { files: [file] } });
  const preview = screen.getByRole("button", { name: "预检文件" });
  fireEvent.click(preview);
  const warning = await screen.findByText(/相同批次已导入/);
  expect(warning.closest('[role="alert"]')).toHaveTextContent("王经理");
  expect(warning.closest('[role="alert"]')).toHaveTextContent("2026-12-25 13:26");
  expect(warning.closest('[role="alert"]')).toHaveTextContent("10.00");
  const submit = screen.getByRole("button", { name: "确认导入" });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /确认是另一批业务/ }));
  expect(submit).toBeEnabled();
  fireEvent.click(preview);
  await waitFor(() => expect(preview).toBeEnabled());
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /确认是另一批业务/ }));
  fireEvent.click(submit);
  await screen.findByText("已导入 1 笔工作室运营流水");
  expect(studioImportApi.execute).toHaveBeenLastCalledWith(file, expect.any(String), "batch2");
  expect(screen.queryByRole("checkbox", { name: /确认是另一批业务/ })).toBeNull();
  expect(submit).toBeDisabled();
});

it("拖入新文件后旧预检不能恢复导入，错误筛选和金额按当前文件展示", async () => {
  let finish!: (result: { rows: typeof row[]; errors: [] }) => void;
  vi.mocked(studioImportApi.preview).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ rows: [row, { ...row, row: 4, direction: "OUT", amount: "0.35" }], errors: [{ row: 8, message: "缺少科目" }] });
  renderLight(<StudioImportPanel />, { user: "admin" });
  const file = screen.getByLabelText("选择工作室运营文件");
  const drop = (name: string) => fireEvent.drop(file, { dataTransfer: { files: [new File(["x"], name)] } });
  drop("甲.xlsx");
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  drop("乙.xlsx");
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  await screen.findByText("缺少科目");
  finish({ rows: [row], errors: [] });
  fireEvent.click(screen.getByText("只看错误"));
  expect(screen.queryByText("其他收入")).toBeNull();
  expect(screen.getByText(/净额 9.65/)).toBeVisible();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "导出错误明细" })).toBeEnabled();
});
