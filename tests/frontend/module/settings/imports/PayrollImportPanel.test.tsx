import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";

it("历史工资入口独立预检并导入工资明细", async () => {
  const { PayrollImportPanel } = await import("@/settings/imports/PayrollImportPanel");
  const { payrollImportApi } = await import("@/shared/api/payrollImport.api");
  vi.mocked(payrollImportApi.preview).mockResolvedValue({ rows: [{ row: 2, month: "2026-09", recognized_on: "2026-09-16", employee: "yy001 · 何一", project: "1 · 历史工资", amount: "100.00", note: null }], errors: [] });
  vi.mocked(payrollImportApi.execute).mockResolvedValue({ count: 1 });
  renderLight(<PayrollImportPanel />, { user: "admin" });
  fireEvent.change(screen.getByLabelText("选择历史工资文件"), { target: { files: [new File(["x"], "payroll.xlsx")] } });
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled());
  expect(screen.getByRole("columnheader", { name: "核算日期" })).toBeVisible();
  expect(screen.getByText("2026-09-16")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
  await screen.findByText("已导入 1 笔历史工资明细");
  expect(payrollImportApi.execute).toHaveBeenCalledTimes(1);
});
vi.mock("@/shared/api/payrollImport.api", () => ({ payrollImportApi: { preview: vi.fn(), execute: vi.fn(), template: vi.fn() } }));

it("历史工资重复导入展示奖金和扣款并提交确认", async () => {
  const { PayrollImportPanel } = await import("@/settings/imports/PayrollImportPanel");
  const { payrollImportApi } = await import("@/shared/api/payrollImport.api");
  const duplicate = { actor: "经办人", imported_at: "2026-12-25T13:26:00", bonus: "100.25", deduction: "20.00", count: 2, confirmation: "confirm" };
  vi.mocked(payrollImportApi.preview).mockResolvedValue({
    rows: [{ row: 2, month: "2026-09", recognized_on: "2026-09-16", employee: "yy001 · 何一", project: "1 · 历史工资", amount: "100.25", note: null }],
    errors: [], duplicate,
  });
  vi.mocked(payrollImportApi.execute).mockResolvedValue({ count: 2 });
  renderLight(<PayrollImportPanel />, { user: "admin" });
  const file = new File(["x"], "payroll.xlsx");
  fireEvent.change(screen.getByLabelText("选择历史工资文件"), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  const warning = (await screen.findByText(/相同批次已导入/)).closest('[role="alert"]');
  expect(warning).toHaveTextContent(/奖金.*100.25.*扣款.*20.00/);
  const submit = screen.getByRole("button", { name: "确认导入" });
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /确认是另一批业务/ }));
  fireEvent.click(submit);
  await screen.findByText("已导入 2 笔历史工资明细");
  expect(payrollImportApi.execute).toHaveBeenLastCalledWith(file, expect.any(String), "confirm");
});

it("工资核对按项目类型区分奖金和扣款，金额精确到分", async () => {
  const { PayrollImportPanel } = await import("@/settings/imports/PayrollImportPanel");
  const { payrollImportApi } = await import("@/shared/api/payrollImport.api");
  const item = { month: "2026-09", recognized_on: "2026-09-16", employee: "yy001 · 何一", note: null };
  vi.mocked(payrollImportApi.preview).mockResolvedValue({ rows: [
    { ...item, row: 2, project: "绩效", kind: "BONUS", amount: "100.12" },
    { ...item, row: 3, recognized_on: "2026-09-26", project: "调整", kind: "DEDUCTION", amount: "100.15" },
  ], errors: [] });
  renderLight(<PayrollImportPanel />, { user: "admin" });
  fireEvent.change(screen.getByLabelText("选择历史工资文件"), { target: { files: [new File(["x"], "工资.xlsx")] } });
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("奖金 100.12 · 扣款 100.15 · 净额 -0.03")).toBeVisible();
  expect(screen.getByText("2026-09-16")).toBeVisible();
  expect(screen.getByText("2026-09-26")).toBeVisible();
});
