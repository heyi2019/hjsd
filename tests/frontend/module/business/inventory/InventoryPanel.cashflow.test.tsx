import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState, type Key } from "react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, loadStandaloneActionExecution, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { orderCashflowDetails, inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { useExecutionCache } from "@/business/inventory/InventoryPanel/detail/useExecutionCache";
import { useInventoryActions } from "@/business/inventory/InventoryPanel/actions/useInventoryActions";
import type { InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { Account } from "@/shared/api/types/accounts";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { poolsApi } from "@/shared/api/pools.api";
import { stocksApi } from "@/shared/api/stocks.api";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/orderCashflows.api");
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

beforeEach(() => {
  ui = setupInventoryWrite();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([{ id: 1, flow_no: "CF0001", kind: "MANUAL", rebate_id: null, note: "手续费", direction: "OUT", amount: "100.00", created_at: "2026-10-15T10:20:00", operator_user_ids: [1], operator: "admin" }], { count_out: 1, total_out: "100.00" }));
});

describe("InventoryPanel：写入与长路径", () => {
  it("库存资金收支实时核验订单不下载原图，随后编辑仍读取原图", async () => {
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (_id, options) => ({
      account: { ...accounts[0], account_images: options?.imagePreviews ? [] : ["original"] },
      image_previews: Boolean(options?.imagePreviews),
      orders: [{ order_id: 21, order_no: "HS0001", active_consignments: [], events: [] }],
    }) as never);
    function Probe() {
      const [image, setImage] = useState("");
      const cache = useExecutionCache({ setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: vi.fn() });
      const actions = useInventoryActions({
        ...cache, load: async () => undefined, setError: vi.fn(),
        editorOpenEditor: async () => true, editorCancelInlineEdit: vi.fn(),
        editorCancelPendingOpen: vi.fn(), editorIsSaving: () => false,
        editorSaveInline: async () => undefined, inlineEditId: null,
      });
      const account = accounts[0] as Account;
      return <><button onClick={() => void actions.openCashflow(account)}>资金收支</button>
        <button onClick={() => void cache.loadEditorExecution(account, 21).then(detail => setImage(detail?.account.account_images?.[0] ?? ""))}>编辑</button>
        <span>{actions.cashflowTarget?.orderNo}</span><span>{image}</span>
        <Form form={actions.voidForm} /></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "资金收支" }));
    await screen.findByText("HS0001");
    expect(vi.mocked(ordersApi.executionDetail).mock.calls).toEqual([[21, { imagePreviews: true, fresh: true }]]);
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("original");
    expect(ordersApi.executionDetail).toHaveBeenLastCalledWith(21, { fresh: true });
  });

  it("切换库存资金收支后，较早的请求不能打开其他订单", async () => {
    let finishFirst!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { finishFirst = resolve; });
    const secondAccount = { ...accounts[1], status: "WAITING" };
    const detail = (account: typeof accounts[number], orderId: number, orderNo: string) => ({
      account, orders: [{ active_consignments: [], order_id: orderId, order_no: orderNo, events: [], cashflows: [] }],
    }) as never;
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([
      { account: accounts[0], order: { id: 21, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15", account_id: 1, account_status: "WAITING", status: "ACTIVE" } },
      { account: secondAccount, order: { id: 22, order_no: "TH0002", order_type: "TH", trade_date: "2026-10-15", account_id: 2, account_status: "WAITING", status: "ACTIVE" } },
    ]) as never);
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 21 ? first : Promise.resolve(detail(secondAccount, 22, "TH0002")));
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "资金收支" }));
    await ui.click(within(screen.getByText("acc-2").closest("tr")!).getByRole("button", { name: "资金收支" }));
    const second = await screen.findByRole("dialog", { name: /资金收支 · TH0002/ });
    fireEvent.change(within(second).getByLabelText("金额"), { target: { value: "200" } });
    await act(async () => finishFirst(detail(accounts[0], 21, "HS0001")));
    expect(screen.queryByRole("dialog", { name: /资金收支 · HS0001/ })).toBeNull();
    expect(within(second).getByLabelText("金额")).toHaveValue("200");
  });

  it("关闭库存资金收支后，较早的请求不能重新打开弹窗", async () => {
    let finishFirst!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { finishFirst = resolve; });
    const detail = (account: typeof accounts[number], id: number, orderNo: string) => ({
      account, orders: [{ active_consignments: [], order_id: id, order_no: orderNo, events: [], cashflows: [] }],
    }) as never;
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 21 ? first : Promise.resolve(detail(accounts[1], 22, "TH0002")));
    function Probe() {
      const [, setExpanded] = useState<Key[]>([]);
      const [, setError] = useState<{ message: string; code?: string } | null>(null);
      const actions = useInventoryActions({
        load: async () => undefined, setError,
        loadActionExecution: loadStandaloneActionExecution,
        loadOrderExecution: async () => null, loadEditorExecution: async () => null,
        removeFromInventory: () => undefined, expandTo: setExpanded,
        editorOpenEditor: async () => true,
        editorCancelInlineEdit: () => undefined, editorCancelPendingOpen: () => undefined,
        editorIsSaving: () => false, editorSaveInline: async () => undefined, inlineEditId: null,
      });
      return <><button onClick={() => void actions.openCashflow(accounts[0] as Account)}>打开甲</button>
        <button onClick={() => void actions.openCashflow(accounts[1] as Account)}>打开乙</button>
        <button onClick={actions.closeCashflow}>关闭</button>
        <span>{actions.cashflowTarget?.orderNo ?? "未打开"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "打开乙" }));
    await screen.findByText("TH0002");
    await ui.click(screen.getByRole("button", { name: "打开甲" }));
    await ui.click(screen.getByRole("button", { name: "关闭" }));
    await act(async () => finishFirst(detail(accounts[0], 21, "HS0001")));
    expect(screen.getByText("未打开")).toBeInTheDocument();
  });

  it("库存资金收支弹窗展示本入口明细和操作人", async () => {
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");

    await ui.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "资金收支" }));

    const modal = await screen.findByRole("dialog", { name: /资金收支 · HS0001/ });
    const summary = within(modal).getByLabelText("账号操作摘要");
    expect(summary).toHaveTextContent("HS0001");
    expect(summary).toHaveTextContent("acc-1");
    expect(summary).toHaveTextContent("成本");
    expect(summary).toHaveTextContent("100.00");
    expect(within(modal).getByText("资金收支明细")).toBeInTheDocument();
    expect(await within(modal).findByText("手续费")).toBeInTheDocument();
    expect(orderCashflowsApi.listDetails).toHaveBeenCalledWith(21, "manual");
    expect(within(modal).getByRole("table", { name: "资金明细表" })).toHaveTextContent("支出");
    expect(within(modal).getByRole("table", { name: "资金明细表" })).toHaveTextContent("100.00");
    expect(within(modal).getByRole("table", { name: "资金明细表" })).toHaveTextContent("admin");
    expect(within(modal).getByLabelText("操作人")).toBeInTheDocument();
  });

  it.each(["订单详情", "资金账户", "过时请求失败"])("库存资金收支等待%s期间详情被刷新，仍使用最新订单", async (pending) => {
    let finishDetail!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    let rejectDetail!: (error: Error) => void;
    let finishPools!: (value: Awaited<ReturnType<typeof poolsApi.list>>) => void;
    const delayedDetail = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve, reject) => { finishDetail = resolve; rejectDetail = reject; });
    const delayedPools = new Promise<Awaited<ReturnType<typeof poolsApi.list>>>((resolve) => { finishPools = resolve; });
    const detail = (amount: string) => ({ account: accounts[0], orders: [{ active_consignments: [],
      order_id: 21, order_no: `HS-${amount}`, events: [],
      cashflows: [{ flow_no: "CF0001", occurred_on: "2026-10-15", direction: "OUT", amount }],
    }] }) as never;
    if (pending !== "资金账户") vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(delayedDetail).mockResolvedValue(detail("250.00"));
    else {
      vi.mocked(ordersApi.executionDetail).mockResolvedValueOnce(detail("100.00")).mockResolvedValue(detail("250.00"));
      vi.mocked(poolsApi.list).mockReturnValueOnce(delayedPools);
    }
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [error, setError] = useState<{ message: string; code?: string } | null>(null);
      const removed = useRef(new Set<number>());
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: (id) => { removed.current.add(id); } });
      const actions = useInventoryActions({
        ...cache, load: async () => undefined, setError,
        editorOpenEditor: async () => true, editorCancelInlineEdit: () => undefined,
        editorCancelPendingOpen: () => undefined, editorIsSaving: () => false,
        editorSaveInline: async () => undefined, inlineEditId: null,
      });
      return <><button onClick={() => void actions.openCashflow(accounts[0] as Account)}>资金收支</button>
        <button onClick={() => cache.refreshExecution(accounts[0] as Account)}>刷新</button>
        <span data-testid="opened-order">{actions.cashflowTarget?.orderNo ?? "未打开"}</span>
        <span data-testid="cached-amount">{cache.executionDetails[1]?.orders[0]?.cashflows?.[0]?.amount ?? "无缓存"}</span>
        <span data-testid="action-error">{error?.message ?? "无错误"}</span>
        <Form form={actions.voidForm} /></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "资金收支" }));
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(21, { imagePreviews: true, fresh: true }));
    await waitFor(() => expect(screen.getByTestId("cached-amount")).toHaveTextContent("250.00"));
    await act(async () => {
      if (pending === "订单详情") finishDetail(detail("100.00"));
      else if (pending === "资金账户") finishPools([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
      else rejectDetail(new Error("过时请求失败"));
    });
    await waitFor(() => expect(screen.getByTestId("opened-order")).toHaveTextContent("HS-250.00"));
    expect(screen.getByTestId("cached-amount")).toHaveTextContent("250.00");
    expect(screen.getByTestId("action-error")).toHaveTextContent("无错误");
  });

});
