import { ui, inStockRow, sellDetail, consignmentRow, consignmentDetail, renderInventory, openPanel, mockH5Viewport, rowOf, clickOperation } from "@fixtures/business/inventory/inventoryPanelDeepSetup";
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { OrderConsignmentModal } from "@/business/shared/operations/consignment/OrderConsignmentModal";
import * as session from "@/shared/state/session";
import * as download from "@/shared/api/download";
import { today } from "@/shared/lib/format";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { useExecutionCache } from "@/business/inventory/InventoryPanel/detail/useExecutionCache";
import { consignmentListings } from "@/business/shared/operations/consignment/consignment-logic";
import { OrderPlatformOffsaleModal } from "@/business/shared/operations/offsale/offsale-modal";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { stocksApi } from "@/shared/api/stocks.api";
import { inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";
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


describe("InventoryPanel：运营动作 / 退款取消 / 导出", () => {
  it("桌面库存主键按下只准备详情代码，取消不查订单", async ({ onTestFinished }) => {
    await openPanel([inStockRow]);
    const row = rowOf(1);
    const modules = await import("@/business/shared/order_detail/LedgerOrderDetail");
    const warm = vi.spyOn(modules, "preloadLedgerDetail");
    onTestFinished(() => warm.mockRestore());
    const press = (target: Element, button: number) => fireEvent(target,
      Object.assign(new MouseEvent("pointerdown", { bubbles: true, button }), { isPrimary: true }));
    press(row, 2);
    press(within(row).getByRole("button", { name: "运营" }), 0);
    expect(warm).not.toHaveBeenCalled();
    press(row, 0);
    fireEvent.pointerCancel(row);
    expect(warm).toHaveBeenCalledTimes(1);
    expect(ordersApi.executionDetail).not.toHaveBeenCalled();
  });

  it("桌面筛选无库存时可清空查询恢复列表", async () => {
    const normal = inventoryLedgerResponse([{ account: inStockRow, order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", account_id: 1, status: "ACTIVE" } }]);
    vi.mocked(stocksApi.inventoryLedger).mockImplementation(async (params) => params.keyword ? inventoryLedgerResponse([]) as never : normal as never);
    renderInventory("admin");
    const search = await screen.findByRole("searchbox", { name: "搜索库存账号" });
    await ui.type(search, "无匹配账号");
    expect(await screen.findByText("没有符合条件的库存，请调整筛选条件")).toBeVisible();
    await ui.click(screen.getByRole("button", { name: "清空查询条件" }));
    await waitFor(() => expect(search).toHaveValue(""));
  });
  it("电脑库存统计可筛选在途成本", async () => {
    await openPanel([inStockRow]);
    await ui.click(await screen.findByRole("button", { name: /超7天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.getByText("当前筛选结果 · 超过 7 天")).toBeVisible();
    await ui.click(await screen.findByRole("button", { name: /超30天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 30 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.queryByRole("button", { name: /在库账号/ })).toBeNull();
    await ui.click(await screen.findByRole("button", { name: /超7天库存账号/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    await ui.click(await screen.findByRole("button", { name: /在途成本/ }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.objectContaining({ age_gt_days: 7, nonzero_transit_cost: true, offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
    expect(screen.getByRole("button", { name: "清除在途成本筛选" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "在途成本明细" })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "清除在途成本筛选" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenLastCalledWith(expect.not.objectContaining({ nonzero_transit_cost: true }), expect.objectContaining({ signal: expect.any(AbortSignal) })));

  });
  it("账号离开库存后重新读取订单详情时不使用售出前缓存", async () => {
    const { result } = renderHook(() => useExecutionCache({
      setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: vi.fn(),
    }));
    await act(async () => { await result.current.loadOrderExecution(21, 1); });
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(1);
    act(() => result.current.removeFromInventory(sellDetail.account.id));
    await act(async () => { await result.current.loadOrderExecution(21, 1); });
    expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2);
  });
  it("移除库存账号时清除该账号关联订单的展开状态", () => {
    const removed = { current: new Set<number>() };
    const { result } = renderHook(() => useExecutionCache({
      setRows: vi.fn(), setError: vi.fn(), markLocallyRemoved: (id) => { removed.current.add(id); },
    }));
    act(() => result.current.expandTo(["21:1", "23:1", "22:2", "21:11"]));
    act(() => result.current.removeFromInventory(1));
    expect(result.current.expandedOrderIds).toEqual(["22:2", "21:11"]);
    expect(removed.current.has(1)).toBe(true);
  });
  it("一次粘贴库存账号立即查首页，逐字修改保留防抖", async () => {
    await openPanel([inStockRow]);
    const search = screen.getByRole("searchbox", { name: "搜索库存账号" });
    vi.mocked(stocksApi.inventoryLedger).mockClear().mockReturnValueOnce(new Promise(() => {}));
    vi.useFakeTimers();
    try {
      await act(async () => { fireEvent.change(search, { target: { value: "acc-1" } }); });
      expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "acc-1", offset: 0 }), expect.anything());
      fireEvent.click(screen.getByRole("button", { name: "搜索库存账号" }));
      expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
      fireEvent.change(search, { target: { value: "acc-12" } });
      expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("连续输入库存搜索词只查询最终内容", async () => {
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedger).mockClear();
    expect(screen.getByRole("button", { name: "搜索库存账号" })).toBeEnabled();
    const search = screen.getByRole("searchbox", { name: "搜索库存账号" });
    fireEvent.change(search, { target: { value: "a" } });
    fireEvent.change(search, { target: { value: "ac" } });
    fireEvent.change(search, { target: { value: "acc" } });
    expect(stocksApi.inventoryLedger).not.toHaveBeenCalled();
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1));
    expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "acc", offset: 0 }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    vi.mocked(stocksApi.inventoryLedger).mockClear();
    await ui.click(screen.getByRole("button", { name: "搜索库存账号" }));
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "acc" }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
  });

  it("输入搜索词后等待期间忽略旧库存结果", async () => {
    let finishOld!: (value: Awaited<ReturnType<typeof stocksApi.inventoryLedger>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof stocksApi.inventoryLedger>>>((resolve) => { finishOld = resolve; });
    vi.mocked(stocksApi.inventoryLedger).mockReturnValueOnce(oldRequest).mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索库存账号" }), { target: { value: "新条件" } });
    await act(async () => finishOld(inventoryLedgerResponse([{
      account: inStockRow,
      order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", account_id: 1, status: "ACTIVE" },
    }]) as never));
    expect(screen.queryByText("acc-1")).not.toBeInTheDocument();
    await waitFor(() => expect(stocksApi.inventoryLedger).toHaveBeenCalledWith(expect.objectContaining({ keyword: "新条件" }), expect.objectContaining({ signal: expect.any(AbortSignal) })));
  });

  it.each([
    { option: /千寻（上架于/, button: "确认下架" },
    { option: /^本系统出库$/, button: "确认出库" },
  ])("同一账号刷新后 $button 完成仍正常关闭", async ({ option, button }) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.postEvent).mockReturnValueOnce(pending as never);
    const onSystemOffsale = vi.fn().mockReturnValue(pending);
    const onClose = vi.fn();
    const records = consignmentListings(consignmentDetail.orders);
    const { rerender } = renderLight(<OrderPlatformOffsaleModal account={consignmentRow} records={records} onClose={onClose} onChanged={vi.fn()} onSystemOffsale={onSystemOffsale} />, { user: "admin" });
    await ui.click(screen.getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "交易结束");
    await ui.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(button === "确认下架" ? ordersApi.postEvent : onSystemOffsale).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("下架原因")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "下架平台" })).toBeDisabled();
    rerender(<OrderPlatformOffsaleModal account={{ ...consignmentRow }} records={records} onClose={onClose} onChanged={vi.fn()} onSystemOffsale={onSystemOffsale} />);
    await act(async () => finish());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("桌面库存表格上方直接展示后端账号统计", async () => {
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([{
        account: inStockRow,
        order: { id: 21, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-15", account_id: 1, account_status: "WAITING", status: "ACTIVE" },
      }], {
        total: 2,
        facet_total: 2,
        type_counts: { RECOVERY: 2 },
        game_types: ["王者荣耀"],
        stats: { account_count: 1, in_transit_cost: "-12.34", over_7d_count: 0, over_30d_count: 0 },
      }) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-1");
    const stats = screen.getByText("在库账号").closest(".ui-stat-row")!;
    expect(stats).toBeVisible();
    expect(stats.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const card = screen.getByText("在库账号").closest(".ui-stat");
    expect(screen.getByText("在途成本").closest(".ui-stat")).toHaveTextContent("-12.34");
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText("1")).toBeInTheDocument();
  });

  it("库存列表使用订单保存的游戏名称", async () => {
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([{
      account: { ...inStockRow, game_type: "HISTORIC_GAME" },
      order: { id: 21, order_no: "HS0001", order_type: "HS", account_id: 1, status: "ACTIVE", account_game_type: "HISTORIC_GAME", account_game_type_label: "历史游戏名称" },
    }]) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    expect(await screen.findByText("历史游戏名称")).toBeVisible();
  });

  it("库存中心可按已停用的入库负责人筛选", async () => {
    vi.mocked(employeesApi.list).mockResolvedValue([{ id: 2, username: "former", display_name: "历史员工", is_active: false }]);
    await openPanel([inStockRow]);

    const filter = screen.getByRole("combobox", { name: "入库负责人筛选" });
    await ui.click(filter);
    await ui.click(screen.getByText("历史员工", { selector: ".ant-select-item-option-content" }));

    await waitFor(() => expect(vi.mocked(stocksApi.inventoryLedger)).toHaveBeenLastCalledWith(
      expect.objectContaining({ inventory_operator_ids: [2] }), expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
  });

  it("库存类型数量标明搜索和日期不影响分类数", async () => {
    await openPanel([inStockRow]);
    await ui.hover(screen.getByLabelText("库存类型数量说明"));
    expect(await screen.findByText(/分类数量不受关键词和日期筛选影响/)).toBeVisible();
  });

  it("库存超期深链按库龄筛选", async () => {
    mockH5Viewport();
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValue(inventoryLedgerResponse([]) as never);
    renderInventory("employee", { initialAgeGtDays: 30 });

    await waitFor(() => expect(vi.mocked(stocksApi.inventoryLedger)).toHaveBeenCalledWith(
      expect.objectContaining({ age_gt_days: 30 }), expect.objectContaining({ signal: expect.any(AbortSignal) }),
    ));
    const toggle = screen.getByRole("button", { name: "筛选 · 1" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("combobox", { name: "库存库龄筛选" })).toBeNull();
    await ui.click(toggle);
    await ui.click(screen.getByRole("combobox", { name: "库存库龄筛选" }));
    await ui.click(await screen.findByText("全部库龄", { selector: ".ant-select-item-option-content" }));
    await waitFor(() => expect(vi.mocked(stocksApi.inventoryLedger).mock.lastCall?.[0]).not.toHaveProperty("age_gt_days"));
    await ui.click(screen.getByRole("button", { name: "筛选" }));
    expect(screen.queryByRole("combobox", { name: "库存库龄筛选" })).toBeNull();
  });

  it("轻量库存行打开作图时先读取完整账号并保留已有图片", async () => {
    const fullAccount = { ...inStockRow, account_images: ["data:image/png;base64,cHJvZmlsZQ=="] };
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: fullAccount, orders: [] } as unknown as AccountExecutionDetail);
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    await openPanel([{ ...inStockRow, account_images: null }]);
    await clickOperation(rowOf(1), "描述");
    const description = await screen.findByRole("dialog", { name: /^描述/ });
    expect(within(description).getByLabelText("账号描述")).toBeVisible();
    await ui.click(within(description).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(description).not.toBeVisible());
    await clickOperation(rowOf(1), "作图");
    const modal = await screen.findByRole("dialog");
    expect(await within(modal).findByRole("img", { name: "作图1" })).toHaveAttribute("src", "data:image/png;base64,cHJvZmlsZQ==");
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(21, { fresh: true });
    fireEvent.click(within(modal).getByAltText("作图1"));
    await waitFor(() => expect(document.querySelector(".ant-image-preview-img")).toHaveAttribute("src", fullAccount.account_images[0]));
    fireEvent.click(document.querySelector(".ant-image-preview-img")!);
    expect(document.querySelector(".ant-image-preview-img")).toBeNull();
    await ui.click(within(modal).getByRole("button", { name: "编辑" }));
    expect(within(modal).getByRole("button", { name: "保存图片" })).toBeDisabled();
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "平台下架", option: /千寻（上架于/, button: "确认下架" },
    { mode: "代挂出库", option: /^本系统出库$/, button: "确认出库" },
  ])("$mode 显示其他板块字段并过滤清空的值", async ({ button, option }) => {
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({ FINANCE: "下架补充资料" });
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INVOID" ? [
      { id: 901, order_type_code: scope, field_key: "receipt", label: "下架凭据", field_type: "TEXT",
        required: true, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "FINANCE" },
      { id: 902, order_type_code: scope, field_key: "optional_number", label: "可选数字", field_type: "NUMBER",
        required: false, is_active: true, sort_order: 2, locked: false, is_custom: true, section: "BUSINESS" },
    ] : []);
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    expect(ordersApi.executionDetail).toHaveBeenLastCalledWith(consignmentRow.source_order_id, { fresh: true, imagePreviews: true });
    await ui.click(within(modal).getByRole("combobox", { name: "下架平台" }));
    await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    await ui.type(within(modal).getByLabelText("下架原因"), "交易结束");
    await ui.type(await within(modal).findByLabelText("下架凭据"), "凭据A");
    expect(modal.closest(".business-form-layout-2x5")).not.toBeNull();
    expect(await within(modal).findByText("下架补充资料")).toBeInTheDocument();
    const optional = within(modal).getByLabelText("可选数字");
    await ui.type(optional, "17");
    await ui.clear(optional);
    await ui.click(within(modal).getByRole("button", { name: button }));
    const request = button === "确认下架" ? ordersApi.postEvent : ordersApi.inventoryOffsale;
    await waitFor(() => expect(request).toHaveBeenCalled());
    const payload = vi.mocked(request).mock.calls[0][1] as { form_extra?: Record<string, unknown> };
    expect(payload.form_extra).toEqual(expect.objectContaining({ receipt: "凭据A" }));
    expect(payload.form_extra).not.toHaveProperty("optional_number");
  });

  it.each([
    { label: "平台下架", option: /千寻（上架于/, button: "确认下架", request: ordersApi.postEvent },
    { label: "代挂出库", option: /^本系统出库$/, button: "确认出库", request: ordersApi.inventoryOffsale },
  ])("$label 提交期间防止重复操作", async ({ option, button, request }) => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    let finish!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finish = resolve; });
    if (button === "确认下架") vi.mocked(ordersApi.postEvent).mockReturnValue(pending);
    else vi.mocked(ordersApi.inventoryOffsale).mockReturnValue(pending);
    await openPanel([consignmentRow]);
    await clickOperation(rowOf(1), "下架");
    const modal = await screen.findByRole("dialog");
    await ui.click(modal.querySelector(".ant-select-selector") as HTMLElement);
    await ui.click(await screen.findByText(option, { selector: ".ant-select-item-option-content" }));
    await ui.type(screen.getByLabelText("下架原因"), "结束上架");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "操作人" }).closest(".ant-select")).toHaveTextContent("管理员"));
    const form = screen.getByLabelText("下架原因").closest("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    fireEvent.submit(form);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: button })).toHaveClass("ant-btn-loading");
    await act(async () => { finish({} as never); await pending; });
  });

  it("导出：读取明细并提示失败条数", async () => {
    const secondInStockRow = { ...inStockRow, id: 4, game_account: "acc-4" } as unknown as Account;
    await openPanel([inStockRow, secondInStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({
      blob: new Blob(["csv"]),
      failedDetailCount: 1,
    });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: "导出完整明细" }));
    await waitFor(() => expect(stocksApi.inventoryLedgerExport).toHaveBeenCalledWith(expect.objectContaining({ mode: "full" })));
    await waitFor(() => expect(message.warning).toHaveBeenCalledWith("1 条明细读取失败，已导出其余可用字段"));
  });

  it("导出完整性未知时提示用户核对", async () => {
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({ blob: new Blob(["csv"]), failedDetailCount: null });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: "导出完整明细" }));
    await waitFor(() => expect(message.warning).toHaveBeenCalledWith("导出已完成，明细完整性无法确认，请核对文件"));
  });

  it("手机只读用户查看上架记录时隐藏操作字段", async () => {
    mockH5Viewport();
    const useSession = session.useSession;
    vi.spyOn(session, "useSession").mockImplementation(() => {
      const current = useSession();
      return { ...current, can: permission => permission !== "order.update" && current.can(permission) };
    });
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(consignmentDetail);
    renderLight(<OrderConsignmentModal account={consignmentRow} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    const records = within(await screen.findByLabelText("已上架记录"));
    expect(await records.findByText("千寻")).toBeVisible();
    expect(records.queryByText("操作", { exact: true })).toBeNull();
    expect(records.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it.each([
    ["导出页面可见列", "visible", "可见列", "csv"],
    ["导出完整明细", "full", "完整明细", "csv"],
    ["导出库存与逐行明细（工作簿）", "full", "逐行明细", "xlsx"],
  ])("导出成功后给出完成反馈及对应文件名：%s", async (label, mode, content, format) => {
    const save = vi.spyOn(download, "downloadBlob").mockImplementation(() => undefined);
    await openPanel([inStockRow]);
    vi.mocked(stocksApi.inventoryLedgerExport).mockResolvedValueOnce({ blob: new Blob(["csv"]), failedDetailCount: 0 });
    await ui.click(screen.getByRole("button", { name: /导出/ }));
    await ui.click(await screen.findByRole("menuitem", { name: label }));
    await waitFor(() => expect(stocksApi.inventoryLedgerExport).toHaveBeenCalledWith(expect.objectContaining({ mode, format })));
    expect(save).toHaveBeenCalledWith(expect.any(Blob), `库存中心-${content}-${today()}.${format}`);
    await waitFor(() => expect(message.success).toHaveBeenCalledWith("库存数据已导出"));
  });

});
