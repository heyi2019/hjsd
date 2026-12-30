import { ui, inStockRow, openPanel, rowOf, clickOperation } from "@fixtures/business/inventory/inventoryPanelDeepSetup";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { poolsApi } from "@/shared/api/pools.api";
import { stocksApi } from "@/shared/api/stocks.api";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";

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
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/rebates.api");
vi.mock("@/shared/api/reports.api");
vi.mock("@/shared/api/stocks.api");


describe("InventoryPanel：运营动作 / 退款取消 / 导出", () => {
  it("库存取消零元重新入库不引用前一次买入及其收款账户", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [], order_id: 21, order_type: "HS", status: "ACTIVE", events: [
        { id: 33, event_type: "BUY", amount: "0.00", cancellable_amount: "0.00", is_posted: true },
        { id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", pool_id: 4, is_posted: true },
        { id: 32, event_type: "SELL", amount: "140.00", cancellable_amount: "140.00", is_posted: true },
      ] }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 4, code: "B", name: "历史买入账户", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = within(await screen.findByRole("dialog"));
    expect(ordersApi.executionDetail).toHaveBeenLastCalledWith(21, { fresh: true, imagePreviews: true });
    expect(modal.getByLabelText("退回金额")).toHaveValue("0.00");
    expect(modal.queryByLabelText("收款账户")).toBeNull();
    await ui.type(modal.getByLabelText("取消原因"), "仅取消本次入库");
    await ui.click(modal.getByRole("button", { name: /确认退款/ }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledOnce());
    const [orderId, payload] = vi.mocked(ordersApi.inventoryOffsale).mock.calls[0];
    expect(orderId).toBe(21);
    expect(payload.amount).toBe("0.00");
    expect(payload).not.toHaveProperty("offset_event_id");
    expect(payload).not.toHaveProperty("pool_id");
  });

  it("业务日期倒序时取消入库选最后登记的买入流水", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [], order_id: 21, order_type: "HS", status: "ACTIVE", events: [
        { id: 32, event_type: "BUY", occurred_on: "2026-01-01", amount: "80.00", cancellable_amount: "80.00", portion: "PRINCIPAL", pool_id: 3, is_posted: true },
        { id: 31, event_type: "BUY", occurred_on: "2026-10-01", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", pool_id: 4, is_posted: true },
      ] }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "A", name: "新买入账户", status: "ACTIVE" }, { id: 4, code: "B", name: "历史买入账户", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("80.00");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("新买入账户", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消入库");
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21,
      expect.objectContaining({ amount: "80.00", pool_id: 3, offset_event_id: 32 }), expect.any(String)));
  });

  it("取消弹窗要求退回金额和收款账户，并按填写值冲销", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [],
        order_id: 21,
        order_type: "HS",
        status: "ACTIVE",
        events: [{ id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", pool_id: 3, is_posted: true }],
      }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }, { id: 4, code: "OTHER", name: "其他池", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    const cancelRow = (await screen.findByText("acc-1")).closest("tr") as HTMLElement;
    await clickOperation(cancelRow, "取消");

    const modal = await screen.findByRole("dialog");
    const amount = within(modal).getByLabelText("退回金额");
    // 弹窗默认值直接取后端 cancellable_amount（不再由前端按 amount − 已冲销 算）。
    expect((amount as HTMLInputElement).value).toBe("100.00");

    await ui.clear(amount);
    await ui.type(amount, "80");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("其他池", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "   ");
    expect(within(modal).getByText(/剩余可退回/)).toBeInTheDocument();
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));
    expect(await within(modal).findByText("请填写取消原因")).toBeInTheDocument();
    expect(ordersApi.inventoryOffsale).not.toHaveBeenCalled();
    await ui.clear(within(modal).getByLabelText("取消原因"));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消");
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      21,
      expect.objectContaining({ amount: "80", pool_id: 4, offset_event_id: 31 }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("回收账号全额取消入库后提示退出库存", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: inStockRow,
      orders: [{ active_consignments: [],
        order_id: 21,
        order_type: "HS",
        status: "ACTIVE",
        events: [{ id: 31, event_type: "BUY", amount: "100.00", cancellable_amount: "100.00", portion: "PRINCIPAL", is_posted: true }],
      }],
    } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    await ui.clear(within(modal).getByLabelText("退回金额"));
    await ui.type(within(modal).getByLabelText("退回金额"), "100");
    await ui.click(within(modal).getByLabelText("收款账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText("利润池", { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("取消原因"), "取消入库回归");
    const listCalls = vi.mocked(stocksApi.inventoryLedger).mock.calls.length;
    await ui.click(within(modal).getByRole("button", { name: /确认退款/ }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21, expect.objectContaining({ amount: "100", pool_id: 3 }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("入库已取消，账号已退出库存"));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(listCalls + 1));
    await waitFor(() => expect(screen.queryByRole("row", { name: /acc-1/ })).not.toBeInTheDocument());
  });

  it("库存取消入库重试复用草稿键与下架时间", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ order_id: 21, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }] } as never);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    vi.mocked(ordersApi.inventoryOffsale).mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce({ ok: true });
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog", { name: /取消入库登记/ });
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(1));
    expect(await within(modal).findByText(/网络超时/)).toBeInTheDocument();
    await waitFor(() => expect(within(modal).getByRole("button", { name: "确认退款" })).not.toHaveClass("ant-btn-loading"));
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledTimes(2));
    const [first, retry] = vi.mocked(ordersApi.inventoryOffsale).mock.calls;
    expect(retry).toEqual(first);
    expect(first[2]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("库存取消入库使用退款表单字段并过滤已清空的值", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INVREFUND" ? [
      { id: 901, order_type_code: scope, field_key: "receipt", label: "取消凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ] : []);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: inStockRow, orders: [{ active_consignments: [],
      order_id: 21, order_type: "HS", status: "ACTIVE", events: [],
    }] } as unknown as AccountExecutionDetail);
    vi.mocked(poolsApi.list).mockResolvedValue([]);
    await openPanel([inStockRow]);
    await clickOperation(rowOf(1), "取消");
    const modal = await screen.findByRole("dialog");
    expect(within(modal).getByLabelText("退回金额")).toHaveValue("0.00");
    await ui.type(within(modal).getByLabelText("取消原因"), "取消交易");
    await ui.type(await within(modal).findByLabelText("取消凭据"), "凭据A");
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await ui.click(within(modal).getByRole("button", { name: "确认退款" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21,
      expect.objectContaining({ amount: "0.00", reason: "取消交易", form_extra: { receipt: "凭据A" } }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(21,
      expect.not.objectContaining({ pool_id: expect.anything() }), expect.stringMatching(/^[0-9a-f]{32}$/));
    expect(orderFormFieldsApi.list).toHaveBeenCalledWith("INVREFUND", true);
  });


});
