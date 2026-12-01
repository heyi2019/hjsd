import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import { OrderTypesPanel } from "@/settings/panels/OrderTypesPanel";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/installments.api");
vi.mock("@/shared/api/misc.api");
vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/profitAllocation.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");;

const rows = [
  { id: 1, code: "HS", name: "回收", is_active: true, description: null, sort_order: 1 },
  { id: 2, code: "DG", name: "代挂", is_active: false, sort_order: 2 },
];

beforeEach(() => {
  seedOrderFormFields();
  vi.mocked(orderTypesApi.list).mockResolvedValue(rows);
});

describe("OrderTypesPanel.deep", () => {
  it("管理员可查看已有业务类型，但不能新建类型", async () => {
    renderLight(<OrderTypesPanel />, { user: "admin" });
    expect(await screen.findByText("HS")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /新建类型/ })).not.toBeInTheDocument();
  });
});
