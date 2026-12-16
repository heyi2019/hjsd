import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { OrderTypesPanel } from "@/settings/config_center/business_categories/order_types/OrderTypesPanel";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { api } from "@/shared/api/client";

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
  it.each([true, false])("启停请求通过查询参数传递 %s", async (active) => {
    const actual = await vi.importActual<typeof import("@/shared/api/orders-api/order-types")>("@/shared/api/orders-api/order-types");
    const patch = vi.spyOn(api, "patch").mockResolvedValueOnce({ data: { is_active: active } });
    await expect(actual.orderTypesApi.setActive(1, active)).resolves.toEqual({ is_active: active });
    expect(patch).toHaveBeenCalledWith("/order-types/1/active", undefined, { params: { is_active: active } });
    patch.mockRestore();
  });

  it("管理员可查看已有业务类型，但不能新建类型", async () => {
    renderLight(<OrderTypesPanel />, { user: "admin" });
    expect(await screen.findByRole("cell", { name: "回收" })).toBeInTheDocument();
    expect(screen.queryByText("HS")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /新建类型/ })).not.toBeInTheDocument();
  });
});
