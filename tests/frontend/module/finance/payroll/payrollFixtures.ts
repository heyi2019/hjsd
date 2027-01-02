import { vi } from "vitest";

vi.mock("@/shared/api/attachments.api", () => ({
  attachmentsApi: { proofs: async (type: string, number: string) =>
    type === "cashflow" && number === "ZC001" ? [{ id: 81, file_name: "凭证.mp4" }] : [] },
}));

import type { PayrollRow } from "@/shared/api/payroll.api";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/deposits.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/reconciliations.api");
vi.mock("@/shared/api/transfers.api");
vi.mock("@/shared/api/studioExpenses.api");
vi.mock("@/shared/api/payroll.api");
vi.mock("@/shared/api/orders-api/order-form-fields", () => ({
  orderFormFieldsApi: {
    list: async (scope: string) => scope === "FUNDPAYROLL" ? [{
      id: 901, order_type_code: scope, field_key: "proof_images", label: "发放凭证",
      field_type: "TEXT", is_custom: false, is_active: true, required: false, section: "FINANCE",
    }] : [],
    listSectionLabels: async () => ({}),
  },
}));

export function payrollSummary(row?: PayrollRow) {
  return {
    payable: row?.payable ?? "0.00", paid: row?.paid ?? "0.00", remaining: row?.remaining ?? "0.00",
    payday: null, payment_due: false, is_historical: false,
  };
}
