import * as session from "@/shared/state/session";
import { orderCashflowDetails } from "@fixtures/shared/api/api-responses";
import { selectDifferentDay } from "@fixtures/shared/ui/selectDifferentDay";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { OrderConsignmentModal } from "@/business/shared/operations/consignment/OrderConsignmentModal";
import { OrderPlatformOffsaleModal } from "@/business/shared/operations/offsale/offsale-modal";
import type { Account } from "@/shared/api/types/accounts";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { OPTION_SET_SEED } from "@fixtures/shared/seeds/optionSetsSeed";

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
  it.each([false, true])("寄售上架只需事件过账权限，手机模式 %s", async (mobile) => {
    const media = window.matchMedia("");
    const viewport = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
      ...media, media: query, matches: mobile && query.includes("max-width: 640px"),
    }));
    const useOriginalSession = session.useSession;
    const role = vi.spyOn(session, "useSession").mockImplementation(() => {
      const current = useOriginalSession();
      return { ...current, can: permission => permission === "order.event.post" };
    });
    try {
      vi.mocked(optionSetsApi.list).mockResolvedValue({ items: OPTION_SET_SEED.map((set) => set.code === "INTERMEDIARY_PLATFORM"
        ? { ...set, options: [{ value: "default_platform", label: "默认平台", is_default: true }] } : set) } as never);
      clearOptionSetsCache();
      vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [
        { order_id: 21, order_no: "HS0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] },
      ] } as never);
      renderLight(<OrderConsignmentModal account={accounts[0] as Account} orderId={21} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      const platform = await screen.findByRole("combobox", { name: "寄售平台" });
      await waitFor(() => expect(platform.closest(".ant-select")).toHaveTextContent("默认平台"));
      await ui.click(screen.getByRole("button", { name: "确认上架" }));
      await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(21,
        expect.objectContaining({ event_type: "OPERATE", operation_type: "CONSIGNMENT" }), expect.any(String)));
    } finally {
      role.mockRestore();
      viewport.mockRestore();
    }
  });

  it("待上架账号已售出时保留平台记录且禁止新增上架", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: OPTION_SET_SEED.map((set) => set.code === "INTERMEDIARY_PLATFORM"
      ? { ...set, options: [{ value: "another", label: "可选平台", is_default: true }] } : set) } as never);
    clearOptionSetsCache();
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: { ...accounts[0], status: "SOLD" }, orders: [{
        order_id: 21, order_no: "HS0001", order_type: "HS", status: "COMPLETED",
        events: [{ id: 1, event_type: "OPERATE", operation_type: "CONSIGNMENT", form_extra: { consignment_platforms: ["历史平台"] } }],
        active_consignments: [{ event_id: 1, platform: "历史平台", price: null, listed_at: "2026-10-12T09:10:00" }],
      }],
    } as never);
    renderLight(<OrderConsignmentModal account={accounts[0] as Account} orderId={21} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    expect(await screen.findByText("历史平台")).toBeVisible();
    expect(screen.getByRole("button", { name: "确认上架" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("combobox", { name: "编辑上架平台" })).toBeDisabled();
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });

  it.each([false, true])("寄售平台默认项按已上架状态处理：已上架=%s", async (alreadyListed) => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: OPTION_SET_SEED.map((set) => set.code === "INTERMEDIARY_PLATFORM"
      ? { ...set, options: [{ value: "default_platform", label: "默认平台", is_default: true }] } : set) } as never);
    clearOptionSetsCache();
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [{ order_id: 21, order_no: "HS0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: alreadyListed ? [{ event_id: 1, platform: "default_platform", price: null, listed_at: "2026-10-12T09:10:00" }] : [] }] } as never);
    renderLight(<OrderConsignmentModal account={accounts[0] as Account} orderId={21} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
    if (alreadyListed) {
      expect(await screen.findByText("当前平台均已上架")).toBeVisible();
      expect(screen.queryByRole("combobox", { name: "寄售平台" })).toBeNull();
      expect(screen.getByRole("button", { name: "确认上架" })).toBeDisabled();
      return;
    }
    const platform = await screen.findByRole("combobox", { name: "寄售平台" });
    await waitFor(() => expect(platform).toBeEnabled());
    await waitFor(() => expect(platform.closest(".ant-select")).toHaveTextContent("默认平台"));
  });
  it.each(["上架", "下架"])("%s 的员工名单加载失败后可在弹窗内重试", async (action) => {
    vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("员工加载失败"))
      .mockResolvedValueOnce([{ id: 1, username: "admin", display_name: "管理员", is_active: true }] as never);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({
      account: accounts[0], orders: [{ order_id: 21, order_no: "HS0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    } as never);
    renderLight(action === "上架"
      ? <OrderConsignmentModal account={accounts[0] as Account} orderId={21} onClose={() => undefined} onCreated={() => undefined} />
      : <OrderPlatformOffsaleModal account={accounts[0] as Account} records={[]} onClose={() => undefined} onSystemOffsale={() => undefined} onChanged={() => undefined} />, { user: "admin" });
    expect(await screen.findByText(/员工加载失败/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
  });

  it.each(["上架", "下架"])("%s 切换订单时不把旧员工设为新表单默认操作人", async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    vi.mocked(employeesApi.list).mockReset()
      .mockResolvedValueOnce([{ id: 1, username: "admin", display_name: "旧员工", is_active: true }] as never)
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: accounts[0], orders: [{ order_id: id, order_no: `HS${id}`, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    }) as never);
    const renderAction = (orderId: number) => action === "上架"
      ? <OrderConsignmentModal account={accounts[0] as Account} orderId={orderId} onClose={() => undefined} onCreated={() => undefined} />
      : <OrderPlatformOffsaleModal account={{ ...accounts[0], source_order_id: orderId } as Account} records={[]} onClose={() => undefined} onSystemOffsale={() => undefined} onChanged={() => undefined} />;
    const view = renderLight(renderAction(21), { user: "admin" });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("旧员工"));
    view.rerender(renderAction(22));
    await act(async () => finish([{ id: 9, username: "admin", display_name: "现员工", is_active: true }] as never));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("现员工"));
  });
  it.each(["上架", "下架"])("%s 关闭后重开同一订单不沿用旧员工", async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    vi.mocked(employeesApi.list).mockReset()
      .mockResolvedValueOnce([{ id: 1, username: "admin", display_name: "旧员工", is_active: true }] as never)
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: accounts[0], orders: [{ order_id: id, order_no: `HS${id}`, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    }) as never);
    const renderAction = (open: boolean) => action === "上架"
      ? <OrderConsignmentModal account={open ? accounts[0] as Account : null} orderId={21} onClose={() => undefined} onCreated={() => undefined} />
      : <OrderPlatformOffsaleModal account={open ? accounts[0] as Account : null} records={[]} onClose={() => undefined} onSystemOffsale={() => undefined} onChanged={() => undefined} />;
    const view = renderLight(renderAction(true), { user: "admin" });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("旧员工"));
    view.rerender(renderAction(false));
    view.rerender(renderAction(true));
    await act(async () => finish([{ id: 9, username: "admin", display_name: "现员工", is_active: true }] as never));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("现员工"));
  });
  it("上架提交保留大额寄售价精度", async () => {
    const detail = { account: accounts[0], orders: [{ order_id: 21, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15", status: "ACTIVE", events: [], active_consignments: [] }] };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(detail as never);
    renderLight(<OrderConsignmentModal account={accounts[0] as never} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    const platform = await screen.findByRole("combobox", { name: "寄售平台" });
    await waitFor(() => expect(platform).toBeEnabled());
    await ui.click(platform);
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByRole("textbox", { name: "寄售价格" }), "9999999999999999.99");
    const listedAt = await selectDifferentDay("上架时间");
    await ui.click(screen.getByRole("button", { name: "确认上架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledWith(21, expect.objectContaining({ form_extra: expect.objectContaining({ consignment_price: "9999999999999999.99", listed_at: listedAt }) }), expect.stringMatching(/^[0-9a-f]{32}$/)));
    expect(vi.mocked(ordersApi.postEvent).mock.calls[0][1].note).toBeUndefined();
  });

  it("寄售平台词典加载失败时提示并允许重试", async () => {
    const consoleError = vi.spyOn(console, "error");
    vi.mocked(optionSetsApi.list).mockRejectedValueOnce(new Error("网络失败"));
    const detail = { account: accounts[0], orders: [{ order_id: 21, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15", status: "ACTIVE", events: [], active_consignments: [] }] };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(detail as never);
    renderLight(<OrderConsignmentModal account={accounts[0] as never} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    expect(await screen.findByText("选项词典加载失败，请重新加载")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "确认上架" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("combobox", { name: "寄售平台" })).toBeEnabled();
    expect(screen.queryByText("选项词典加载失败，请重新加载")).toBeNull();
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("[antd: Form.Item]");
    consoleError.mockRestore();
  });

  it("寄售提交成功后无需等详情刷新即可通知页面关闭", async () => {
    const detail = { account: accounts[0], orders: [{ order_id: 21, order_no: "HS0001", order_type: "HS", trade_date: "2026-10-15", status: "ACTIVE", events: [], active_consignments: [] }] };
    vi.mocked(ordersApi.executionDetail).mockResolvedValueOnce(detail as never);
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.postEvent>>) => void;
    vi.mocked(ordersApi.postEvent).mockRejectedValueOnce(new Error("上架网络超时"))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const onCreated = vi.fn();
    renderLight(<OrderConsignmentModal account={accounts[0] as never} onClose={() => undefined} onCreated={onCreated} />, { user: "admin" });
    const platform = await screen.findByRole("combobox", { name: "寄售平台" });
    await waitFor(() => expect(platform).toBeEnabled());
    await ui.click(platform);
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByRole("button", { name: "确认上架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("上架网络超时")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "确认上架" }));
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("上架网络超时")).not.toBeInTheDocument();
    await act(async () => { finish({} as never); });
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
  });

  it("同一账号刷新时保留上架草稿和已加载记录", async () => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[0], orders: [{ order_id: 21, order_no: "HS0001", order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }] } as never);
    const { rerender } = renderLight(<OrderConsignmentModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    const platform = await screen.findByRole("combobox", { name: "寄售平台" });
    await waitFor(() => expect(platform).toBeEnabled());
    await ui.click(platform);
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    fireEvent.change(screen.getByLabelText("寄售价格"), { target: { value: "500" } });
    await act(async () => { rerender(<OrderConsignmentModal account={{ ...accounts[0] } as Account} onClose={vi.fn()} onCreated={vi.fn()} />); });
    expect(screen.getByLabelText("寄售价格")).toHaveValue("500");
    expect(platform.closest(".ant-select")).toHaveTextContent("盼之");
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
  });

  it("上架重复提交只写一次，旧订单完成后不关闭新订单", async () => {
    seedOrderFormFields();
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.postEvent>>) => void;
    vi.mocked(ordersApi.postEvent).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: id === 21 ? accounts[0] : accounts[1],
      orders: [{ order_id: id, order_no: `HS${id}`, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    }) as never);
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const { rerender } = renderLight(<OrderConsignmentModal account={accounts[0] as Account} onClose={onClose} onCreated={onCreated} />, { user: "admin" });
    const platform = await screen.findByRole("combobox", { name: "寄售平台" });
    await waitFor(() => expect(platform).toBeEnabled());
    await ui.click(platform);
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    const form = platform.closest("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("寄售价格")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "寄售平台" })).toBeDisabled();
    fireEvent.submit(form);
    await act(async () => { await Promise.resolve(); });
    expect(ordersApi.postEvent).toHaveBeenCalledTimes(1);
    rerender(<OrderConsignmentModal account={accounts[1] as Account} onClose={onClose} onCreated={onCreated} />);
    await screen.findByText("acc-2");
    expect(screen.getByRole("button", { name: "确认上架" })).not.toHaveClass("ant-btn-loading");
    rerender(<OrderConsignmentModal account={accounts[0] as Account} onClose={onClose} onCreated={onCreated} />);
    await screen.findByText("acc-1");
    expect(screen.getByRole("button", { name: "确认上架" })).toHaveClass("ant-btn-loading");
    rerender(<OrderConsignmentModal account={accounts[1] as Account} onClose={onClose} onCreated={onCreated} />);
    await screen.findByText("acc-2");
    await act(async () => finish({} as never));
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 1, source_order_id: 21 }), 21);
  });

  it("同一账号切换业务订单时旧上架完成不关闭新订单", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.postEvent>>) => void;
    vi.mocked(ordersApi.postEvent).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => ({
      account: accounts[0], orders: [{ order_id: id, order_no: `HS${id}`, order_type: "HS", status: "ACTIVE", events: [], active_consignments: [] }],
    }) as never);
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const account = accounts[0] as Account;
    const { rerender } = renderLight(<OrderConsignmentModal account={account} orderId={21} onClose={onClose} onCreated={onCreated} />, { user: "admin" });
    const platform = await screen.findByRole("combobox", { name: "寄售平台" });
    await waitFor(() => expect(platform).toBeEnabled());
    await ui.click(platform);
    await ui.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
    fireEvent.submit(platform.closest("form")!);
    await waitFor(() => expect(ordersApi.postEvent).toHaveBeenCalledTimes(1));
    rerender(<OrderConsignmentModal account={account} orderId={22} onClose={onClose} onCreated={onCreated} />);
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledWith(22, { fresh: true, imagePreviews: true }));
    await act(async () => finish({} as never));
    expect(onClose).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: account.id }), 21);
  });

});
