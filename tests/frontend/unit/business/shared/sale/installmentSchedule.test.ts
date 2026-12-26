import { expect, it } from "vitest";
import { resizeInstallmentSchedule, serializeInstallmentSchedule } from "@/business/shared/sale/installmentSchedule";

it("售出分期缩短再延长时只保留有效期次并重新编号", () => {
  const rows = resizeInstallmentSchedule([{ due_on: "11-01" }, { due_on: "11-05" }], 1);
  const extended = resizeInstallmentSchedule(rows, 2, () => ({ due_on: "12-01" }));
  expect(serializeInstallmentSchedule(extended, String)).toEqual([
    { period_no: 1, due_on: "11-01" }, { period_no: 2, due_on: "12-01" },
  ]);
});
