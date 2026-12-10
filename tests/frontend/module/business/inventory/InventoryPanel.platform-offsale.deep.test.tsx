import { selectDifferentDay } from "@fixtures/selectDifferentDay";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/render";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { useExecutionCache } from "@/business/inventory/InventoryPanel/useExecutionCache";
import { consignmentListings } from "@/business/shared/operations/consignment-logic";
import { OrderPlatformOffsaleModal } from "@/business/shared/operations/offsale-modal";
import * as sharedUi from "@/shared/ui";
import { installmentsApi } from "@/shared/api/installments.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { inventoryLedgerResponse } from "@fixtures/api-responses";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import type { Account } from "@/shared/api/types/accounts";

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

const inStockRow = {
  id: 1, source_order_id: 21, source_order_no: "HS-2026-0001", game_account: "acc-1", platform: "安卓",
  status: "WAITING", inventory_status: "IN_STOCK", inventory_type: "RECOVERY", cost_amount: "100.00", buy_date: "2026-10-01",
  created_by: "admin", created_at: "2026-10-01T09:30:00", account_description: "初始描述",
} as unknown as Account;

const soldRow = {
  id: 2, source_order_no: "HS-2026-0002", game_account: "acc-2", platform: "安卓",
  status: "SOLD", inventory_type: "RECOVERY", cost_amount: "200.00", buy_date: "2026-10-02",
  created_by: "admin", created_at: "2026-10-02T09:30:00",
} as unknown as Account;

const sellDetail = {
  account: soldRow,
  orders: [
    { active_consignments: [],
      order_id: 55,
      status: "COMPLETED",
      events: [{ id: 901, event_type: "SELL", amount: "500.00", portion: "PRINCIPAL", occurred_on: "2026-10-05", is_posted: true }],
    },
  ],
} as unknown as AccountExecutionDetail;

const consignmentRow = {
  ...inStockRow,
  source_order_id: 88,
  inventory_type: "CONSIGNMENT",
} as unknown as Account;

const consignmentDetail = {
  account: consignmentRow,
  orders: [{
    order_id: 88,
    order_no: "DG-88",
    order_type: "DG",
    status: "ACTIVE",
    created_at: "2026-10-29T03:54:00",
    trade_date: "2026-10-29",
    active_consignments: [{ event_id: 801, platform: "千寻", price: null, listed_at: "2026-10-29T03:54:00" }],
    events: [{
      id: 801,
      event_type: "OPERATE",
      operation_type: "CONSIGNMENT",
      operator: "李四",
      form_extra: { consignment_platforms: ["千寻"], listed_at: "2026-10-29T03:54" },
    }],
  }],
} as unknown as AccountExecutionDetail;

it("下架弹窗内容延迟挂载时不访问未连接的表单", async () => {
  const dialog = vi.spyOn(sharedUi, "BusinessActionModal").mockImplementation(() => <div>弹窗加载中</div>);
  const errors = vi.spyOn(console, "error");
  try {
    const view = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} initialListingId="SYSTEM" onClose={() => {}} onSystemOffsale={async () => {}} onChanged={async () => {}} />, { user: "admin" });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(errors.mock.calls.flat().join(" ")).not.toContain("Instance created by `useForm` is not connected");
    dialog.mockRestore();
    view.rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} initialListingId="SYSTEM" onClose={() => {}} onSystemOffsale={async () => {}} onChanged={async () => {}} />);
    expect(await screen.findByLabelText("下架原因")).toBeInTheDocument();
    expect((screen.getByLabelText("下架时间") as HTMLInputElement).value).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(screen.getByRole("combobox", { name: "下架平台" }).closest(".ant-select")).toHaveTextContent("本系统");
    expect(errors.mock.calls.flat().join(" ")).not.toContain("Instance created by `useForm` is not connected");
  } finally {
    dialog.mockRestore();
    errors.mockRestore();
  }
});

function activeStockDetail(account: Account): AccountExecutionDetail {
  return {
    account,
    orders: [{
      order_id: account.source_order_id!, order_no: account.source_order_no!, order_type: "HS",
      trade_date: "2026-10-15", status: "ACTIVE", events: [], active_consignments: [], operator: "admin",
    }],
    finance_summary: { cashflow_income: "0", rebate_income: "0", total_income: "0", total_expense: "100", net_amount: "-100" },
    detail_view: { execution_rows: [], finance_rows: [], operation_rows: [], lifecycle: {}, parties: [], extras: [], order_notes: "" },
  };
}

function renderInventory(user: string, props: ComponentProps<typeof InventoryPanel> = {}) {
  return renderLight(
    <MemoryRouter initialEntries={["/business/inventory"]}><InventoryPanel {...props} /></MemoryRouter>,
    { user },
  );
}

async function openPanel(rows: Account[], user = "admin") {
  vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse(rows.map((row) => ({
      account: row,
      order: {
        id: row.source_order_id ?? row.id,
        order_no: row.source_order_no ?? `HS-${row.id}`,
        order_type: row.inventory_type === "CONSIGNMENT" ? "DG" : "HS",
        trade_date: "2026-10-15",
        account_id: row.id,
        account_status: "WAITING",
        status: "ACTIVE",
      },
    })), {
      type_counts: { RECOVERY: rows.length },
      game_types: ["王者荣耀"],
      stats: { account_count: rows.length, in_transit_cost: "100.00", over_7d_count: 0, over_30d_count: 0 },
    }) as never);
  renderInventory(user);
  if (!window.matchMedia("(max-width: 640px)").matches) await screen.findByRole("table");
}

function mockMobileViewport() {
  const media = window.matchMedia("(max-width: 640px)");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.split(",").some((branch) => branch.trim() === media.media),
  }));
}

function rowOf(id: number): HTMLElement {
  const rows = Array.from(document.querySelectorAll("tbody tr")) as HTMLElement[];
  const row = rows.find((r) => r.textContent?.includes(`acc-${id}`));
  return row as HTMLElement;
}

async function clickOperation(row: HTMLElement, item: string) {
  if (item === "取消") {
    await ui.click(within(row).getByRole("button", { name: "取消" }));
    return;
  }
  await ui.click(within(row).getByRole("button", { name: "运营" }));
  // 菜单项文本可能与行内按钮/弹窗标题重名，必须限定在 role=menu 内点击
  await ui.click(within(await screen.findByRole("menu")).getByText(item));
}

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async () => []);
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  URL.createObjectURL = vi.fn().mockReturnValue("blob:mock");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  seedOptionSets();
  vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
  vi.mocked(installmentsApi.cancel).mockResolvedValue({} as never);
  vi.mocked(ordersApi.postEvent).mockResolvedValue({} as never);
  vi.mocked(ordersApi.inventoryOffsale).mockResolvedValue({ ok: true });
  vi.mocked(ordersApi.executionDetail).mockResolvedValue(sellDetail);
  vi.spyOn(orderCashflowsApi, "listDetails").mockResolvedValue([]);
  vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValue({ blob: new Blob(["csv"]), failedDetailCount: 0 });
  vi.spyOn(message, "success").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "warning").mockImplementation((() => undefined) as never);
  vi.spyOn(message, "info").mockImplementation((() => undefined) as never);
});

describe("InventoryPanel：运营动作 / 退款取消 / 导出", () => {
  it("上架记录显示操作人并可选择对应平台下架", async () => {
    const records = consignmentListings(consignmentDetail.orders);
    renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />, { user: "admin" });
    const row = screen.getByText("千寻", { selector: "td" }).closest("tr")!;
    expect(within(row).getByText("李四")).toBeInTheDocument();
    await ui.click(within(row).getByRole("button", { name: "选择下架" }));
    expect(screen.getByRole("button", { name: "确认下架" })).toBeInTheDocument();
    await ui.type(screen.getByLabelText("下架原因"), "平台停售");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(88, expect.objectContaining({ form_extra: expect.objectContaining({ consignment_event_id: 801 }) }), expect.any(String)));
  });
  it("平台记录刷新时保留已选择的代挂出库模式", async () => {
    const records = consignmentListings(consignmentDetail.orders);
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/本系统（上架于/, { selector: ".ant-select-item-option-content" }));
    expect(screen.getByRole("button", { name: "确认出库" })).toBeInTheDocument();
    rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />);
    expect(screen.getByRole("button", { name: "确认出库" })).toBeInTheDocument();
  });

  it("代挂出库重试复用草稿键和下架时间", async () => {
    const onSystemOffsale = vi.fn().mockRejectedValueOnce(new Error("网络超时")).mockResolvedValueOnce(undefined);
    renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={onSystemOffsale} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/本系统（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "交易结束");
    await ui.click(screen.getByRole("button", { name: "确认出库" }));
    expect(await screen.findByText(/网络超时/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "确认出库" }));
    await waitFor(() => expect(onSystemOffsale).toHaveBeenCalledTimes(2));
    const [first, retry] = onSystemOffsale.mock.calls;
    expect(retry[0]).toEqual(first[0]);
    expect(first[0].idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
  });

  it("已选择的平台记录消失后提交时提示重新选择", async () => {
    const records = consignmentListings(consignmentDetail.orders);
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "交易结束");
    rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={[]} onClose={vi.fn()} onChanged={vi.fn()} onSystemOffsale={vi.fn()} />);
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    expect(await screen.findByText("该上架记录已不存在，请重新选择下架平台")).toBeInTheDocument();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("上一单下架完成后，不清空新订单的下架表单", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.postEvent>>) => void;
    vi.mocked(ordersApi.postEvent).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const records = consignmentListings(consignmentDetail.orders);
    const onClose = vi.fn();
    const onChanged = vi.fn();
    const onSystemOffsale = vi.fn();
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "第一单下架");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(1));
    const second = { ...consignmentRow, id: 2, source_order_id: 99, game_account: "acc-2" } as Account;
    rerender(<OrderPlatformOffsaleModal account={second} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />);
    expect(screen.getByRole("button", { name: "确认下架" })).not.toHaveClass("ant-btn-loading");
    rerender(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />);
    expect(screen.getByRole("button", { name: "确认下架" })).toHaveClass("ant-btn-loading");
    rerender(<OrderPlatformOffsaleModal account={second} records={records} onClose={onClose} onChanged={onChanged} onSystemOffsale={onSystemOffsale} />);
    fireEvent.change(screen.getByLabelText("下架原因"), { target: { value: "第二单草稿" } });
    await act(async () => finish({} as never));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("下架原因")).toHaveValue("第二单草稿");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
  it("非代挂在库账号不展示下架入口", async () => {
    await openPanel([inStockRow]);
    await ui.click(within(rowOf(1)).getByRole("button", { name: "运营" }));
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByText("下架")).toBeNull();
  });

  it("代挂下架平台选项包含本系统并显示入库时间", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");

    expect(await screen.findByText("本系统")).toBeInTheDocument();
  });

  it("代挂选择本系统下架时直接取消代挂订单并退出库存中心", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    vi.mocked(ordersApi.cancel).mockResolvedValue({ status: "CANCELLED" } as never);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");

    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/本系统（上架于 2026-10-01 09:30）/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "代挂结束");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    const unlistedAt = await selectDifferentDay("下架时间");
    const listCalls = vi.mocked(stocksApi.inventoryLedger).mock.calls.length;
    await ui.click(screen.getByRole("button", { name: "确认出库" }));

    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(
      88,
      expect.objectContaining({
        reason: "代挂结束",
        unlisted_at: unlistedAt,
      }),
     expect.stringMatching(/^[0-9a-f]{32}$/)));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(listCalls + 1));
    await waitFor(() => expect(screen.queryByText("acc-1")).not.toBeInTheDocument());
  });

  it("平台下架提交填写的原因", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "平台停售");
    const unlistedAt = await selectDifferentDay("下架时间");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(88, expect.objectContaining({ reason: "平台停售", form_extra: expect.objectContaining({ consignment_event_id: 801, platform_unlisted_at: unlistedAt }) }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });

  it("平台下架后已展开的库存订单详情显示新的下架记录", async () => {
    const updatedDetail = {
      ...consignmentDetail,
      orders: [{
        ...consignmentDetail.orders[0],
        active_consignments: [],
        events: [
          ...consignmentDetail.orders[0].events,
          { id: 802, event_type: "OPERATE", operation_type: "UNLIST", reason: "平台停售", form_extra: { consignment_event_id: 801, consignment_platforms: ["千寻"], platform_unlist_scope: "PLATFORM" } },
        ],
      }],
    } as AccountExecutionDetail;
    let unlisted = false;
    vi.mocked(ordersApi.executionDetail).mockImplementation(async () => unlisted ? updatedDetail : consignmentDetail);
    vi.mocked(ordersApi.postEvent).mockImplementationOnce(async () => { unlisted = true; return {} as never; });
    await openPanel([consignmentRow]);
    fireEvent.click(rowOf(1).querySelector(".ant-table-row-expand-icon") as Element);
    const operationSection = await waitFor(() => {
      const section = document.querySelector<HTMLElement>(".order-detail__section--operation");
      expect(section).toBeTruthy();
      return section!;
    });
    await waitFor(() => expect(within(operationSection).getByText("千寻")).toBeInTheDocument());

    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "平台停售");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));

    await waitFor(() => {
      const section = document.querySelector<HTMLElement>(".order-detail__section--operation");
      expect(section).toBeTruthy();
      expect(within(section!).getByText("千寻 / 下架原因：平台停售")).toBeInTheDocument();
    });
  });

  it("平台下架原因不能只填写空格", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/千寻（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "   ");
    await ui.click(screen.getByRole("button", { name: "确认下架" }));
    expect(await screen.findByText("请填写下架原因")).toBeInTheDocument();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it("代挂没有外部上架记录时仍可出库来源订单", async () => {
    const account = { ...consignmentRow, source_order_id: 88 } as Account;
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      ...consignmentDetail,
      account,
      orders: [{ ...consignmentDetail.orders[0], events: [] }],
    });
    vi.mocked(ordersApi.cancel).mockResolvedValue({ status: "CANCELLED" } as never);
    await openPanel([account]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(/本系统（上架于/, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "代挂结束");
    await ui.click(screen.getByRole("button", { name: "确认出库" }));
    await waitFor(() => expect(ordersApi.inventoryOffsale).toHaveBeenCalledWith(88, expect.objectContaining({ reason: "代挂结束" }), expect.stringMatching(/^[0-9a-f]{32}$/)));
  });


});
