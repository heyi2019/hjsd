import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/render";
import { accounts, setupInventoryWrite } from "@fixtures/inventoryWriteSetup";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { RecoverySaleModal, PickupSaleModal, ConsignmentSaleModal } from "@/business/shared/sale/SaleModal";
import { collectFullPayment, collectInstallmentPayment } from "@/business/shared/sale/receiver";
import * as format from "@/shared/lib/format";
import { OrderConsignmentModal } from "@/business/shared/operations/OrderConsignmentModal";
import { OrderDetailDeliverySection } from "@/business/shared/order_detail/OrderDetailDeliverySection";
import { OrderDetailProfileSection } from "@/business/shared/order_detail/OrderDetailProfileSection";
import { appMessage } from "@/shared/ui/appFeedback";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";

import type { Account } from "@/shared/api/types/accounts";
import { customersApi } from "@/shared/api/customers.api";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { stocksApi } from "@/shared/api/stocks.api";
import { resolveMock } from "@fixtures/mock-api";
import { allFormFields, seedOrderFormFields } from "@fixtures/orderFormFieldsSeed";
import { inventoryLedgerResponse } from "@fixtures/api-responses";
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

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => { ui = setupInventoryWrite(); });

describe("InventoryConsignmentModal 已上架记录平台展示（L234）", () => {
  const consignAccount = {
    id: 1,
    source_order_id: 22,
    source_order_no: "DG-2026-0003",
    game_account: "acc-3",
    game_type: "手游",
    status: "IN_STOCK",
  } as unknown as Account;

  function renderConsignment() {
    return renderLight(
      <OrderConsignmentModal account={consignAccount} onClose={vi.fn()} onCreated={vi.fn()} />,
      { user: "admin" },
    );
  }

  it("上架记录读取失败后可在弹窗内重试", async () => {
    vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("上架记录读取失败"));
    vi.mocked(ordersApi.executionDetail).mockResolvedValueOnce({
      account: { id: 1, status: "WAITING" },
      orders: [{ order_id: 22, status: "ACTIVE", events: [], active_consignments: [] }],
    } as never);
    renderConsignment();
    expect(await screen.findByText(/上架记录读取失败/)).toBeInTheDocument();
    expect(screen.getByText("上架记录不可用，请重新加载")).toBeVisible();
    expect(screen.queryByText("暂无上架记录")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "寄售平台" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "确认上架" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText(/上架记录读取失败/)).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "寄售平台" })).toBeEnabled();
    expect(screen.getByText("暂无上架记录")).toBeVisible();
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2);
    expect(ordersApi.executionDetail).toHaveBeenLastCalledWith(22, { fresh: true });
  });

  it("后端未返回上架状态时提示重试，不能当作空记录继续上架", async () => {
    vi.mocked(ordersApi.executionDetail).mockRejectedValueOnce(new Error("上架状态不可用，请重新加载"));
    renderConsignment();
    expect(await screen.findByText(/上架状态不可用/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "寄售平台" })).toBeDisabled();
  });

  it("原订单寄售事件的已上架记录展示平台名", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [
        {
          order_id: 22,
          order_type: "HS",
          status: "ACTIVE",
          trade_date: "2026-10-12",
          created_at: "2026-10-12T09:10:00",
          active_consignments: [{ event_id: 901, platform: "盼之", price: null, listed_at: "2026-10-12T09:10:00" }],
          events: [{
            id: 901,
            event_type: "OPERATE",
            operation_type: "CONSIGNMENT",
            form_extra: { consignment_platforms: ["盼之"], listed_at: "2026-10-12T09:10:00" },
          }],
        },
      ],
    } as never);

    renderConsignment();

    expect(await screen.findByText("盼之")).toBeInTheDocument();
  });

  it("上架记录逐行编辑价格，保存时保留事件原值并刷新记录", async () => {
    const event = { id: 901, amount: "0.00", note: "寄售上架：盼之", occurred_at: "2026-10-12T09:10:00", operator: "管理员", operator_user_ids: [1], form_extra: { operation_type: "CONSIGNMENT", consignment_platforms: ["盼之"], consignment_price: "100.00", listed_at: "2026-10-12T09:10:00" } };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1, status: "IN_STOCK" }, orders: [{ order_id: 22, order_no: "DG-2026-0003", status: "ACTIVE", active_consignments: [{ event_id: 901, platform: "盼之", price: "100.00", listed_at: event.occurred_at }], events: [event] }] } as never);
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    renderConsignment();
    const row = (await screen.findByText("盼之")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    const price = within(row).getByLabelText("编辑寄售价格");
    await ui.clear(price);
    await ui.type(price, "150");
    await ui.click(within(row).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(22, expect.objectContaining({
      events: [expect.objectContaining({ id: 901, expected_amount: "0.00", amount: "0.00", expected: expect.objectContaining({ form_extra: event.form_extra }), form_extra: expect.objectContaining({ consignment_price: "150" }) })],
    })));
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2));
  });

  it("取消上架记录编辑保留上方登记草稿且不写入", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1, status: "IN_STOCK" }, orders: [{ order_id: 22, order_no: "DG-2026-0003", status: "ACTIVE", active_consignments: [{ event_id: 901, platform: "盼之", price: "100.00", listed_at: "2026-10-12T09:10:00" }], events: [{ id: 901, amount: "0.00", operator: "管理员", form_extra: { operation_type: "CONSIGNMENT", consignment_platforms: ["盼之"] } }] }] } as never);
    renderConsignment();
    const row = (await screen.findByText("盼之")).closest("tr")!;
    await ui.type(screen.getByLabelText("寄售价格"), "345");
    await ui.click(within(row).getByRole("button", { name: "编辑" }));
    await ui.clear(within(row).getByLabelText("编辑寄售价格"));
    await ui.click(within(row).getByRole("button", { name: "取消" }));
    expect(screen.getByLabelText("寄售价格")).toHaveValue("345");
    expect(within(row).getByText("100.00")).toBeVisible();
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
  });

  it("已上架记录显示对应操作人，并可下架选中的平台", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [{
        order_id: 22, order_no: "DG-2026-0003", status: "ACTIVE",
        active_consignments: [
          { event_id: 901, platform: "盼之", price: "100", listed_at: "2026-10-12T09:10:00" },
          { event_id: 902, platform: "千寻", price: "200", listed_at: "2026-10-13T09:10:00" },
        ],
        events: [{ id: 901, operator: "张三" }, { id: 902, operator: "李四" }],
      }],
    } as never);
    vi.mocked(ordersApi.postEvent).mockResolvedValue({} as never);
    renderConsignment();
    const row = (await screen.findByText("千寻")).closest("tr")!;
    expect(within(row).getByText("李四")).toBeInTheDocument();
    await ui.click(within(row).getByRole("button", { name: "下架" }));
    const modal = await screen.findByRole("dialog", { name: "下架" });
    expect(within(modal).getByRole("combobox", { name: "下架平台" }).closest(".ant-select")).toHaveTextContent("千寻");
    await ui.type(within(modal).getByLabelText("下架原因"), "平台停售");
    await ui.click(within(modal).getByRole("button", { name: "确认下架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(22, expect.objectContaining({
      operation_type: "UNLIST", reason: "平台停售",
      form_extra: expect.objectContaining({ consignment_event_id: 902, consignment_platforms: ["千寻"], platform_unlist_scope: "PLATFORM" }),
    }), expect.any(String)));
    expect(vi.mocked(ordersApi.postEvent).mock.calls[0][1].note).toBeUndefined();
  });

  it("从上架记录取消下架后保留未提交的寄售价格", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [{ order_id: 22, order_no: "DG-2026-0003", status: "ACTIVE",
        active_consignments: [{ event_id: 901, platform: "盼之", price: null, listed_at: "2026-10-12T09:10:00" }],
        events: [{ id: 901, operator: "张三" }],
      }],
    } as never);
    renderConsignment();
    await ui.type(await screen.findByLabelText("寄售价格"), "50");
    const row = (await screen.findByText("盼之")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "下架" }));
    const modal = await screen.findByRole("dialog", { name: "下架" });
    await ui.click(within(modal).getByRole("button", { name: "Close" }));
    expect(await screen.findByLabelText("寄售价格")).toHaveValue("50");
  });

  it("切换账号后旧平台下架完成不会覆盖新账号的上架记录", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.postEvent>>) => void;
    vi.mocked(ordersApi.postEvent).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: { id: id === 22 ? 1 : 2, status: "IN_STOCK" },
      orders: [{ order_id: id, order_no: `DG${id}`, status: "ACTIVE",
        active_consignments: [{ event_id: id === 22 ? 901 : 902, platform: id === 22 ? "盼之" : "千寻", price: null, listed_at: "2026-10-12T09:10:00" }],
        events: [{ id: id === 22 ? 901 : 902, operator: "张三" }],
      }],
    }) as never);
    const view = renderLight(<OrderConsignmentModal account={consignAccount} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    const row = (await screen.findByText("盼之")).closest("tr")!;
    await ui.click(within(row).getByRole("button", { name: "下架" }));
    const modal = await screen.findByRole("dialog", { name: "下架" });
    await ui.type(within(modal).getByLabelText("下架原因"), "平台停售");
    await ui.click(within(modal).getByRole("button", { name: "确认下架" }));
    view.rerender(<OrderConsignmentModal account={{ ...consignAccount, id: 2, source_order_id: 23 }} onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(await screen.findByText("千寻")).toBeInTheDocument();
    await act(async () => { finish({} as never); });
    expect(screen.getByText("千寻")).toBeInTheDocument();
    expect(screen.queryByText("盼之")).not.toBeInTheDocument();
    expect(vi.mocked(ordersApi.executionDetail).mock.calls.filter(([id]) => id === 22)).toHaveLength(1);
  });

  it("已上架平台不再出现在新增上架选项", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1, status: "WAITING" }, orders: [{
      order_id: 22, status: "ACTIVE", active_consignments: [{ event_id: 901, platform: "盼之", price: null, listed_at: "2026-10-12T09:10:00" }], events: [{ id: 901, event_type: "OPERATE", operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["盼之"] } }],
    }] } as never);
    renderConsignment();
    await screen.findByText("盼之");
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "寄售平台" }).closest(".ant-select-selector")!);
    expect(await screen.findByText("千寻", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    expect(screen.queryByText("盼之", { selector: ".ant-select-item-option-content" })).toBeNull();
  });

  it("平台下架后可重新选择上架", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 1, status: "WAITING" }, orders: [{
      order_id: 22, status: "ACTIVE", events: [
        { id: 901, event_type: "OPERATE", operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["盼之"] } },
        { id: 902, event_type: "OPERATE", operation_type: "UNLIST", form_extra: { consignment_event_id: 901, consignment_platforms: ["盼之"], platform_unlist_scope: "PLATFORM" } },
      ],
      active_consignments: [],
    }] } as never);
    renderConsignment();
    await screen.findByText("暂无上架记录");
    fireEvent.mouseDown(screen.getByRole("combobox", { name: "寄售平台" }).closest(".ant-select-selector")!);
    expect(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  });

  it("寄售平台从原订单寄售事件读取", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [
        {
          order_id: 22,
          order_type: "HS",
          status: "ACTIVE",
          trade_date: "2026-10-12",
          created_at: "2026-10-12T09:10:00",
          active_consignments: [{ event_id: 902, platform: "寄售平台A", price: null, listed_at: "2026-10-12T09:10:00" }],
          events: [{
            id: 902,
            event_type: "OPERATE",
            operation_type: "CONSIGNMENT",
            form_extra: { consignment_platforms: ["寄售平台A"], listed_at: "2026-10-12T09:10:00" },
          }],
        },
      ],
    } as never);

    renderConsignment();

    expect(await screen.findByText("寄售平台A")).toBeInTheDocument();
  });

  it("已上架记录限制为弹窗内滚动，不继续撑高寄售弹窗", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [{
        order_id: 22,
        order_no: "DG-2026-0003",
        order_type: "DG",
        status: "ACTIVE",
        trade_date: "2026-10-12",
        created_at: "2026-10-12T09:10:00",
        active_consignments: Array.from({ length: 12 }, (_, index) => ({ event_id: 920 + index, platform: `寄售平台${index + 1}`, price: null, listed_at: `2026-10-${String(index + 1).padStart(2, "0")}T09:10:00` })),
        events: Array.from({ length: 12 }, (_, index) => ({
          id: 920 + index,
          event_type: "OPERATE",
          operation_type: "CONSIGNMENT",
          form_extra: { consignment_platforms: [`寄售平台${index + 1}`], listed_at: `2026-10-${String(index + 1).padStart(2, "0")}T09:10:00` },
        })),
      }],
    } as never);

    renderConsignment();

    await screen.findByText("寄售平台12");
    const recordsBody = document.querySelector<HTMLElement>(".inventory-consignment-records-table .ant-table-body");
    expect(recordsBody).toHaveStyle({ maxHeight: "180px", overflowY: "scroll" });
  });

  it("没有足够明细时不预留固定滚动高度", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [{
        order_id: 22,
        order_no: "DG-2026-0003",
        order_type: "DG",
        status: "ACTIVE",
        trade_date: "2026-10-12",
        created_at: "2026-10-12T09:10:00",
        active_consignments: [],
        events: [],
      }],
    } as never);

    renderConsignment();

    await screen.findByText("暂无上架记录");
    expect(document.querySelector(".inventory-consignment-records-table .ant-table-body")).toBeNull();
  });

  it("没有上架明细时使用共享紧凑空态", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "IN_STOCK" },
      orders: [{
        order_id: 22,
        order_no: "DG-2026-0003",
        order_type: "DG",
        status: "ACTIVE",
        trade_date: "2026-10-12",
        created_at: "2026-10-12T09:10:00",
        active_consignments: [],
        events: [],
      }],
    } as never);

    renderConsignment();

    await screen.findByText("暂无上架记录");
    expect(document.querySelector(".inventory-consignment-records-table .ant-table-body")).toBeNull();
    expect(document.querySelector(".inventory-consignment-records-table .ui-datatable__empty")).toBeTruthy();
  });

  it("账号处于 VOID 时，已上架记录为空且无旧平台残留", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { id: 1, status: "VOID" },
      orders: [
        {
          order_id: 22,
          order_type: "DG",
          status: "ACTIVE",
          trade_date: "2026-10-12",
          created_at: "2026-10-12T09:10:00",
          counterparties: [{ id: 11, display_name: "寄售平台A", role: "PLATFORM" }],
        },
      ],
    } as never);

    renderConsignment();

    expect(await screen.findByRole("region", { name: "已上架记录" })).toBeInTheDocument();
    // VOID 账号按源码逻辑清空列表；不得渲染平台名
    await waitFor(() => expect(screen.queryByText("寄售平台A")).not.toBeInTheDocument());
  });
});
