import { fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { PartyOrderNumber } from "@/customers/shared/detail/PartyOrderNumber";
import { ordersApi } from "@/shared/api/orders-api/orders";

vi.mock("@/shared/api/orders-api/orders", () => ({
  ordersApi: { executionDetail: vi.fn(() => new Promise(() => {})), ledgerRow: vi.fn(() => new Promise(() => {})) },
}));
vi.mock("@/shared/hooks/useEmployeeOptions", () => ({
  useEmployeeOptions: () => ({ employees: [], loading: false }),
}));

it.each([true, false])("档案订单只在来源提供交易日期时显示摘要，含日期 %s", async dated => {
  const order = { order_id: 42, order_no: "HS0042", trade_date: dated ? "2026-11-03" : undefined };
  renderLight(<PartyOrderNumber order={order} refresh={vi.fn()} refreshList={vi.fn()} />, { user: "admin" });
  fireEvent.click(screen.getByRole("button", { name: "HS0042" }));
  await screen.findByRole("dialog", { name: "订单详情" });
  expect(ordersApi.executionDetail).toHaveBeenCalledExactlyOnceWith(42, { fresh: true, imagePreviews: true });
  const summary = screen.queryByRole("group", { name: "订单摘要" });
  if (!dated) {
    expect(summary).toBeNull();
    return;
  }
  expect(summary).toHaveAttribute("aria-busy", "true");
  expect(summary).toHaveTextContent("HS0042");
  expect(summary).toHaveTextContent("交易日期2026-11-03");
  expect(summary).toHaveTextContent("档案摘要");
  expect(summary).not.toHaveTextContent("核算日期");
});
