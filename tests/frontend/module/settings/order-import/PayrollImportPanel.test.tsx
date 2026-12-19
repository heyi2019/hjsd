import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";

it("历史工资入口独立预检并导入工资明细", async () => {
  const { PayrollImportPanel } = await import("@/settings/order-import/PayrollImportPanel");
  const { payrollImportApi } = await import("@/shared/api/payrollImport.api");
  vi.mocked(payrollImportApi.preview).mockResolvedValue({ rows: [{ row: 2, month: "2026-09-16", employee: "yy001 · 何一", project: "1 · 历史工资", amount: "100.00", note: null }], errors: [] });
  vi.mocked(payrollImportApi.execute).mockResolvedValue({ count: 1 });
  renderLight(<PayrollImportPanel />, { user: "admin" });
  fireEvent.change(screen.getByLabelText("选择历史工资文件"), { target: { files: [new File(["x"], "payroll.xlsx")] } });
  fireEvent.click(screen.getByRole("button", { name: "预检文件" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "确认导入" }));
  await screen.findByText("已导入 1 笔历史工资明细");
  expect(payrollImportApi.execute).toHaveBeenCalledTimes(1);
});
vi.mock("@/shared/api/payrollImport.api", () => ({ payrollImportApi: { preview: vi.fn(), execute: vi.fn(), template: vi.fn() } }));
