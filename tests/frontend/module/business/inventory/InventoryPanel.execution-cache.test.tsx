import { orderCashflowDetails } from "@fixtures/shared/api/api-responses";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { useExecutionCache } from "@/business/inventory/InventoryPanel/detail/useExecutionCache";
import type { InventoryOrderRow } from "@/business/inventory/InventoryPanel/types";
import type { Account } from "@/shared/api/types/accounts";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { ordersApi } from "@/shared/api/orders-api/orders";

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
  it("库存详情预览后编辑会重新取得原图", async () => {
    const original = "data:image/png;base64,original";
    const thumbnail = "data:image/jpeg;base64,thumbnail";
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (_id, options) => ({
      account: { ...accounts[0], account_images: [options?.imagePreviews ? thumbnail : original] },
      image_previews: Boolean(options?.imagePreviews), orders: [],
    }) as never);
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [, setError] = useState<{ message: string; code?: string } | null>(null);
      const [draft, setDraft] = useState("");
      const removed = useRef(new Set<number>());
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: (id) => { removed.current.add(id); } });
      return <><button onClick={() => void cache.loadOrderExecution(21, 1)}>展开</button>
        <button onClick={() => void cache.loadEditorExecution(accounts[0] as Account, 21).then((detail) => setDraft(detail?.account.account_images?.[0] ?? ""))}>编辑</button>
        <span>{`预览:${cache.orderExecutionDetails[21]?.account.account_images?.[0] ?? "无"}`}</span><span>{`草稿:${draft}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "展开" }));
    await screen.findByText(`预览:${thumbnail}`);
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText(`草稿:${original}`);
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(21, { fresh: true });
  });
  it("库存详情预览加载时点击编辑，取得完整详情且旧预览不覆盖", async () => {
    let finishPreview!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    vi.mocked(ordersApi.executionDetail).mockReset()
      .mockReturnValueOnce(new Promise((resolve) => { finishPreview = resolve; }))
      .mockResolvedValueOnce({ account: { ...accounts[0], account_images: ["original"] }, image_previews: false, orders: [] } as never);
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [, setError] = useState<{ message: string; code?: string } | null>(null);
      const [draft, setDraft] = useState("");
      const removed = useRef(new Set<number>());
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: (id) => { removed.current.add(id); } });
      return <><button onClick={() => void cache.loadOrderExecution(21, 1)}>展开</button>
        <button onClick={() => void cache.loadEditorExecution(accounts[0] as Account, 21).then((detail) => setDraft(detail?.account.account_images?.[0] ?? ""))}>编辑</button>
        <span>{`草稿:${draft}`}</span><span>{`缓存:${cache.orderExecutionDetails[21]?.account.account_images?.[0] ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "展开" }));
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    expect(await screen.findByText("草稿:original")).toBeInTheDocument();
    await act(async () => finishPreview({ account: { ...accounts[0], account_images: ["thumbnail"] }, image_previews: true, orders: [] } as never));
    expect(screen.getByText("缓存:original")).toBeInTheDocument();
  });

  it.each(["success", "failure"])("库存详情强制刷新后忽略更早请求的%s结果", async (oldResult) => {
    let resolveOld!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    let rejectOld!: (error: Error) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const detail = (description: string) => ({ account: { ...accounts[0], account_description: description }, orders: [] }) as never;
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(detail("最新详情"));
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [error, setError] = useState<{ message: string; code?: string } | null>(null);
      const removed = useRef(new Set<number>());
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: (id) => { removed.current.add(id); } });
      return <><button onClick={() => void cache.loadOrderExecution(21, 1)}>读取</button>
        <button onClick={() => void cache.loadOrderExecution(21, 1, true)}>刷新</button>
        <span>{cache.orderExecutionDetails[21]?.account.account_description}</span>
        <span>{cache.executionDetails[1]?.account.account_description}</span>
        <span>{error?.message ?? "无错误"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "读取" }));
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(screen.getAllByText("最新详情")).toHaveLength(2));
    await act(async () => { if (oldResult === "failure") rejectOld(new Error("过时请求失败")); else resolveOld(detail("过时详情")); });
    expect(screen.getAllByText("最新详情")).toHaveLength(2);
    expect(screen.queryByText("过时详情")).not.toBeInTheDocument();
    expect(screen.getByText("无错误")).toBeInTheDocument();
  });
  it("库存详情刷新失败后，不会被挂起的旧请求阻止重新加载", async () => {
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new Error("新请求失败"));
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [error, setError] = useState<{ message: string; code?: string } | null>(null);
      const removed = useRef(new Set<number>());
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: (id) => { removed.current.add(id); } });
      return <><button onClick={() => void cache.loadExecution(accounts[0] as Account)}>读取</button>
        <button onClick={() => void cache.loadOrderExecution(21, 1, true)}>刷新</button>
        <span>{cache.executionLoading[1] ? "账号加载中" : "账号未加载"}</span>
        <span>{error?.message}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "读取" }));
    expect(screen.getByText("账号加载中")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText(/新请求失败/);
    expect(screen.getByText("账号未加载")).toBeInTheDocument();
  });
  it("库存详情缓存失效后，未完成的旧请求不能恢复旧快照", async () => {
    let resolveOld!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [, setError] = useState<{ message: string; code?: string } | null>(null);
      const removed = useRef(new Set<number>());
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: (id) => { removed.current.add(id); } });
      return <><button onClick={() => void cache.loadOrderExecution(21, 1)}>读取</button>
        <button onClick={() => cache.dropExecutionCache(1)}>清除</button>
        <span>{cache.executionDetails[1]?.account.account_description ?? "无缓存"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "读取" }));
    await ui.click(screen.getByRole("button", { name: "清除" }));
    await act(async () => resolveOld({ account: { ...accounts[0], account_description: "过时详情" }, orders: [] } as never));
    expect(screen.getByText("无缓存")).toBeInTheDocument();
  });
  it.each(["订单详情", "编辑详情"])("%s 返回其他账号时不写入缓存", async (mode) => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[1], orders: [] } as never);
    function Probe() {
      const [, setRows] = useState<InventoryOrderRow[]>([]);
      const [error, setError] = useState<{ message: string; code?: string } | null>(null);
      const cache = useExecutionCache({ setRows, setError, markLocallyRemoved: vi.fn() });
      return <><button onClick={() => void (mode === "订单详情"
        ? cache.loadOrderExecution(21, 1)
        : cache.loadEditorExecution(accounts[0] as Account, 21))}>读取</button>
        <span>{error?.message}</span>
        <span>{`缓存:${Object.keys(cache.executionDetails).length}/${Object.keys(cache.orderExecutionDetails).length}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "读取" }));
    expect(await screen.findByText("账号详情与当前库存不一致，请刷新后重试")).toBeVisible();
    expect(screen.getByText("缓存:0/0")).toBeInTheDocument();
  });
  it("库存移除后挂起的订单详情不阻止重新读取", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    vi.mocked(ordersApi.executionDetail)
      .mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }))
      .mockResolvedValueOnce({ account: { ...accounts[0], account_description: "新详情" }, orders: [] } as never);
    function Probe() {
      const cache = useExecutionCache({ setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: vi.fn() });
      return <><button onClick={() => void cache.loadOrderExecution(21, 1)}>读取</button>
        <button onClick={() => cache.removeFromInventory(1)}>移除</button>
        <span>{cache.orderExecutionDetails[21]?.account.account_description ?? "无详情"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "读取" }));
    await ui.click(screen.getByRole("button", { name: "移除" }));
    await ui.click(screen.getByRole("button", { name: "读取" }));
    await screen.findByText("新详情");
    await act(async () => finishOld({ account: { ...accounts[0], account_description: "旧详情" }, orders: [] } as never));
    expect(screen.getByText("新详情")).toBeInTheDocument();
  });
});

it("库存保留展开详情并回收早期收起记录和加载标记", async () => {
  function Probe() {
    const cache = useExecutionCache({ setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: vi.fn() });
    return <><button onClick={() => cache.expandTo(["1:1"])}>保持第一单展开</button>
      <button onClick={() => void Promise.all(Array.from({ length: 40 }, (_, i) => cache.loadOrderExecution(i + 1, i + 1)))}>读取详情</button>
      <span>{Object.keys(cache.orderExecutionDetails).length} 份订单详情</span>
      <span>{cache.orderExecutionDetails[1] ? "第一单保留" : "第一单缺失"}</span>
      <span>{Object.keys(cache.orderExecutionLoading).length} 条加载标记</span></>;
  }
  vi.mocked(ordersApi.executionDetail).mockImplementation(async id => ({ account: { id }, orders: [], image_previews: true } as never));
  renderLight(<Probe />);
  await ui.click(screen.getByText("保持第一单展开"));
  await ui.click(screen.getByText("读取详情"));
  expect(await screen.findByText("32 份订单详情")).toBeInTheDocument();
  expect(screen.getByText("第一单保留")).toBeInTheDocument();
  expect(screen.getByText("0 条加载标记")).toBeInTheDocument();
});

it("库存订单换绑后不复用原账号详情或编辑草稿", async () => {
  const first = { ...accounts[0], id: 1, source_order_id: 21 } as Account;
  const next = { ...first, id: 2 };
  const detail = await ordersApi.executionDetail(21);
  vi.mocked(ordersApi.executionDetail)
    .mockResolvedValueOnce({ ...detail, account: first })
    .mockResolvedValueOnce({ ...detail, account: next });
  const { result } = renderHook(() => useExecutionCache({
    setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: vi.fn(),
  }));
  await act(async () => { await result.current.loadOrderExecution(21, 1); });
  await act(async () => { await result.current.loadOrderExecution(21, 2); });
  expect(result.current.orderExecutionDetails[21]?.account.id).toBe(2);
  await act(async () => {
    expect((await result.current.loadEditorExecution(next, 21))?.account.id).toBe(2);
  });
  expect(result.current.executionDetails[2]?.account.id).toBe(2);
});
