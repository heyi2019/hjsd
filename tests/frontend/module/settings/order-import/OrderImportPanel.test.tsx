/** ORDERIMPORT-07 订单导入预检、执行与撤回。 */
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { pageResponse } from "@fixtures/shared/api/api-responses";
import { renderLight } from "@fixtures/shared/render";
import { SettingsPage } from "@/settings/SettingsPage";
import { OrderImportPanel } from "@/settings/order-import/OrderImportPanel";
import { useOrderImport } from "@/settings/order-import/useOrderImport";
import * as downloads from "@/shared/api/download";
import { api } from "@/shared/api/client";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import type { ListScopeConfig } from "@/shared/api/types/forms";

// 历史记录的网络重试用例按顺序模拟 api.get，列配置使用独立的接口替身。
vi.mock("@/shared/api/pools.api", () => ({ poolsApi: { list: async () => [
  { id: 7, name: "主表账户", status: "ACTIVE", is_default: true },
  { id: 8, name: "其他账户", status: "ACTIVE" },
] } }));
vi.mock("@/shared/api/orders-api/list-columns", () => ({ listColumnsApi: { all: async () => [] } }));

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { get: vi.fn(), post: vi.fn() },
}));

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({ data: pageResponse([]) });
});

it("手机配置中心的导入模板设置默认收起，手动展开后可再次收起", async () => {
  const base = window.matchMedia("");
  const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({ ...base, media: query, matches: query.includes("max-width: 640px") }));
  try {
    renderLight(<OrderImportPanel templateOnly />, { user: "admin" });
    const trigger = screen.getByText("导入模板设置");
    const details = trigger.closest("details");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(trigger);
    expect(details).toHaveAttribute("open");
    for (const label of ["收入时间", "支出时间", "买号返点时间", "卖号返点时间"]) {
      expect(screen.getByLabelText(`${label}来源列`)).toBeInTheDocument();
    }
    expect(screen.queryByLabelText("业务模式来源列")).toBeNull();
    expect(screen.queryByLabelText("游戏账号/产品默认值")).toBeNull();
    fireEvent.click(trigger);
    expect(details).not.toHaveAttribute("open");
  } finally { media.mockRestore(); }
});

it("导入模板在本地保存前拒绝保留列名、首尾空白和隐藏字符", async () => {
  renderLight(<OrderImportPanel templateOnly />, { user: "admin" });
  fireEvent.change(screen.getByLabelText("导入模板名称"), { target: { value: "无效列测试" } });
  const source = screen.getByLabelText("业务类型来源列");
  for (const value of ["参考示例（只读）", "__import_options_1__", " 外部类型", "外部\u200b类型"]) {
    fireEvent.change(source, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "保存模板" }));
    expect(screen.getByRole("alert")).toHaveTextContent(value.startsWith("参考") ? "标准列冲突" : "列名或默认值无效");
  }
});

it("配置中心保存导入模板后已打开的订单导入页立即可用", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const business = renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByText("导入模板设置"));
  const settings = renderLight(<OrderImportPanel templateOnly />, { user: "admin" });
  const editor = within(settings.container);
  await ui.type(editor.getByLabelText("入库时间来源列"), "原入库日");
  await ui.type(editor.getByLabelText("导入模板名称"), "跨页模板");
  await ui.click(editor.getByRole("button", { name: "保存模板" }));
  const page = within(business.container);
  await ui.click(page.getByRole("combobox", { name: "选择导入模板" }));
  await ui.click(await screen.findByText("跨页模板", { selector: ".ant-select-item-option-content" }));
  expect(page.getByLabelText("入库时间来源列")).toHaveValue("原入库日");
});

it("导入模板保存并复用主表映射，修改映射后预检失效", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const post = vi.mocked(api.post).mockResolvedValueOnce({ data: { rows: [], detail_errors: [] } });
  const first = renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByText("导入模板设置"));
  await ui.type(screen.getByLabelText("入库时间来源列"), "采购日期");
  await ui.type(screen.getByLabelText("收入时间来源列"), "实际收款时间");
  await ui.type(screen.getByLabelText("业务类型默认值"), "回收");
  await ui.type(screen.getByLabelText("导入模板名称"), "采购表");
  await ui.click(screen.getByRole("button", { name: "保存模板" }));
  first.unmount();
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByText("导入模板设置"));
  await ui.click(screen.getByRole("combobox", { name: "选择导入模板" }));
  await ui.click(await screen.findByText("采购表", { selector: ".ant-select-item-option-content" }));
  expect(screen.getByLabelText("入库时间来源列")).toHaveValue("采购日期");
  expect(screen.getByLabelText("收入时间来源列")).toHaveValue("实际收款时间");
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["采购日期"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  const body = post.mock.calls.find(call => call[0] === "/order-imports/preview")?.[1] as FormData;
  expect(body.get("pool_id")).toBe("7");
  expect(JSON.parse(String(body.get("mapping")))).toEqual({ aliases: { 入库时间: "采购日期", 收入时间: "实际收款时间" }, defaults: { 业务类型: "回收" } });
  const confirm = screen.getByRole("button", { name: "确认导入" });
  expect(confirm).toBeEnabled();
  await ui.clear(screen.getByLabelText("入库时间来源列"));
  expect(confirm).toBeDisabled();
  post.mockResolvedValueOnce({ data: { rows: [], detail_errors: [] } });
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(confirm).toBeEnabled();
  await ui.click(screen.getByRole("combobox", { name: "主表资金账户" }));
  await ui.click(await screen.findByText("其他账户", { selector: ".ant-select-item-option-content" }));
  expect(confirm).toBeDisabled();
  post.mockResolvedValueOnce({ data: { rows: [], detail_errors: [] } });
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect((post.mock.lastCall?.[1] as FormData).get("pool_id")).toBe("8");
});

it("导入页面卸载后旧历史刷新不再请求", async () => {
  const { result, unmount } = renderHook(() => useOrderImport());
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  const reload = result.current.refreshHistory;
  const before = vi.mocked(api.get).mock.calls.length;
  unmount();
  await act(async () => { await reload(); });
  expect(api.get).toHaveBeenCalledTimes(before);
});

it("导入记录结构异常时提示并可重试", async () => {
  vi.mocked(api.get).mockResolvedValueOnce({ data: {} }).mockResolvedValueOnce({ data: pageResponse([]) });
  const { result } = renderHook(() => useOrderImport());
  await waitFor(() => expect(result.current.historyError).toBe("导入记录数据不完整，请重新加载"));
  expect(result.current.historyUnavailable).toBe(true);
  await act(async () => { await result.current.refreshHistory(); });
  expect(result.current.historyUnavailable).toBe(false);
  expect(result.current.historyError).toBe("");
});

it("电脑导入文件选择器显示中文和已选文件名", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<OrderImportPanel />, { user: "admin" });
  expect(screen.getByText("选择文件")).toBeVisible();
  expect(screen.getByText("尚未选择")).toBeVisible();
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  expect(screen.getByText("订单.csv")).toBeVisible();
});

it("导入记录加载失败后可原地重试并恢复批次", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.get)
    .mockRejectedValueOnce(new Error("记录加载失败"))
    .mockResolvedValueOnce({ data: pageResponse([{ id: 18, file_name: "恢复的批次.csv", actor: "admin", imported_at: "2026-07-30T10:00:00", created: 1, updated: 0, skipped: 0, status: "imported", reversible: true }]) });
  renderLight(<OrderImportPanel />, { user: "admin" });
  const retry = await screen.findByRole("button", { name: "重新加载" });
  expect(screen.queryByText("导入记录不可用，请重新加载")).toBeNull();
  await ui.click(retry);
  expect(await screen.findByText("恢复的批次.csv")).toBeInTheDocument();
  expect(screen.queryByText("记录加载失败")).not.toBeInTheDocument();
});

function setImportActions(fixed: "right" | null, visible: boolean, pageSize?: number) {
  const config: ListScopeConfig = {
    view: { widths: {}, marks: {}, keywords: [], page_size: pageSize },
    code: "ORDER_IMPORT_HISTORY", label: "订单导入·历史记录", desktop_only: true,
    columns: [
      ...["imported_at", "file_name", "actor", "result", "status"].map((key, index) => ({
        key, label: key, locked: false, is_visible: true, sort_order: index * 10,
      })),
      { key: "actions", label: "操作", locked: false, is_visible: visible, sort_order: 50, fixed },
    ],
  };
  act(() => updateListColumnScope(config));
}

it("桌面导入记录即时应用操作列固定、取消固定与隐藏配置", async () => {
  vi.mocked(api.get).mockResolvedValue({ data: pageResponse([{
    id: 18, file_name: "配置测试.csv", imported_at: "2026-07-30T10:00:00",
    created: 2, updated: 0, skipped: 0, status: "imported", reversible: true,
  }]) });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await screen.findByText("配置测试.csv");
  const action = () => screen.getByRole("button", { name: "撤回" }).closest("td");
  setImportActions("right", true);
  expect(action()).toHaveClass("ant-table-cell-fix-right");
  setImportActions(null, true);
  expect(action()).not.toHaveClass("ant-table-cell-fix-right");
  setImportActions(null, false);
  expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  expect(screen.getByText("配置测试.csv")).toBeVisible();
  setImportActions("right", true);
  expect(action()).toHaveClass("ant-table-cell-fix-right");
});

it("桌面导入历史按后台每页条数展示，清除偏好后恢复十条", async () => {
  const data = Array.from({ length: 21 }, (_, index) => ({
    id: index + 1, file_name: "批次-" + (index + 1) + ".csv", imported_at: "2026-07-30T10:00:00",
    created: 1, updated: 0, skipped: 0, status: "imported", reversible: false,
  }));
  vi.mocked(api.get).mockImplementation(async (_path, config) => {
    const { offset, limit } = config?.params as { offset: number; limit: number };
    return { data: pageResponse(data.slice(offset, offset + limit), { total: data.length, limit, offset }) } as never;
  });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await screen.findByText("批次-1.csv");
  setImportActions("right", true, 20);
  expect(await screen.findByText("批次-20.csv")).toBeVisible();
  expect(screen.queryByText("批次-21.csv")).toBeNull();
  fireEvent.click(screen.getByTitle("2"));
  expect(await screen.findByText("批次-21.csv")).toBeVisible();
  expect(api.get).toHaveBeenLastCalledWith("/order-imports/history", expect.objectContaining({ params: { limit: 20, offset: 20 } }));
  setImportActions("right", true);
  await waitFor(() => expect(screen.queryByText("批次-11.csv")).toBeNull());
  expect(await screen.findByText("批次-10.csv")).toBeVisible();
  expect(api.get).toHaveBeenLastCalledWith("/order-imports/history", expect.objectContaining({ params: { limit: 10, offset: 0 } }));
});

it("导入历史保留手动页大小，导入新批次后刷新第一页且忽略旧页响应", async () => {
  let resolvePrevious!: (value: unknown) => void;
  const batch = { id: 27, file_name: "新批次.csv", status: "imported", reversible: true };
  vi.mocked(api.get)
    .mockResolvedValueOnce({ data: pageResponse([], { total: 0 }) })
    .mockResolvedValueOnce({ data: pageResponse([{ ...batch, id: 18 }], { limit: 20, total: 26 }) })
    .mockImplementationOnce(() => new Promise((resolve) => { resolvePrevious = resolve; }) as never)
    .mockResolvedValueOnce({ data: pageResponse([batch], { limit: 20, total: 27 }) });
  const { result, rerender } = renderHook((pageSize) => useOrderImport(true, false, pageSize), { initialProps: 10 });
  await waitFor(() => expect(result.current.historyLoading).toBe(false));
  act(() => result.current.changeHistoryPage(1, 20));
  await waitFor(() => expect(result.current.historyTotal).toBe(26));
  act(() => result.current.changeHistoryPage(2, 20));
  rerender(50);
  expect(result.current.historyPageSize).toBe(20);
  expect(result.current.historyPage).toBe(2);
  vi.mocked(api.post)
    .mockResolvedValueOnce({ data: { rows: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { batch_id: 27, created: 1 } });
  act(() => result.current.changeFile(new File(["订单号"], "新批次.csv")));
  await act(async () => { await result.current.check(); });
  await act(async () => { await result.current.execute(); });
  await waitFor(() => expect(result.current.history[0]?.id).toBe(27));
  await act(async () => resolvePrevious({ data: pageResponse([{ ...batch, id: 3 }], { limit: 20, offset: 20, total: 26 }) }));
  expect(result.current.historyPage).toBe(1);
  expect(result.current.historyTotal).toBe(27);
  expect(result.current.history[0]?.id).toBe(27);
});

it("手机导入记录可展开查看操作人，并在摘要中发起撤回", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setImportActions(null, false);
  const media = window.matchMedia("screen");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...media, media: query, matches: query.includes("(max-width: 640px)"),
  }));
  vi.mocked(api.get).mockResolvedValue({ data: pageResponse([{
    id: 18, file_name: "历史订单.csv", actor_display_name: "登记员工",
    imported_at: "2026-07-30T10:00:00", created: 2, updated: 0, skipped: 0,
    status: "imported", reversible: true,
  }]) });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await screen.findByText("历史订单.csv");
  const revert = screen.getByRole("button", { name: "撤回" });
  expect(revert).toBeVisible();
  expect(revert.closest(".h5-record__controls")).toBe(screen.getByRole("button", { name: "更多字段" }).parentElement);
  await ui.click(screen.getByRole("button", { name: "更多字段" }));
  expect(screen.getByText("登记员工")).toBeVisible();
  await ui.click(revert);
  expect(await screen.findByRole("button", { name: "确认撤回" })).toBeVisible();
  setImportActions("right", true);
});

it("订单导入记录展示批次并在撤回后更新状态", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let reverted = false;
  vi.mocked(api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") return Promise.resolve({ data: pageResponse([{
      id: 18, file_name: "历史订单.csv", actor: "admin", imported_at: "2026-07-30T10:00:00",
      created: 2, updated: 0, skipped: 0, inventories_created: 2,
      status: reverted ? "reverted" : "imported", reversible: !reverted, reason: null,
    }]) }) as never;
    return Promise.resolve({ data: { overrides: {}, revision: "v1" } }) as never;
  });
  vi.mocked(api.post).mockImplementation((path) => {
    if (path === "/order-imports/history/18/revert") {
      reverted = true;
      return Promise.resolve({ data: {} }) as never;
    }
    return Promise.resolve({ data: {} }) as never;
  });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  expect(await screen.findByText("历史订单.csv")).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "撤回" }));
  await ui.click(await screen.findByRole("button", { name: "确认撤回" }));
  expect(await screen.findByText("已撤回")).toBeInTheDocument();
  expect(vi.mocked(api.post)).toHaveBeenCalledWith("/order-imports/history/18/revert");
});

it("撤回成功后记录刷新失败不继续展示旧状态，重试可恢复", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const batch = { id: 18, file_name: "历史订单.csv", actor: "admin", imported_at: "2026-07-30T10:00:00", created: 2, updated: 0, skipped: 0 };
  vi.mocked(api.get)
    .mockResolvedValueOnce({ data: pageResponse([{ ...batch, status: "imported", reversible: true }]) })
    .mockRejectedValueOnce(new Error("记录刷新失败"))
    .mockResolvedValueOnce({ data: pageResponse([{ ...batch, status: "reverted", reversible: false }]) });
  vi.mocked(api.post).mockResolvedValueOnce({ data: {} });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "撤回" }));
  await ui.click(await screen.findByRole("button", { name: "确认撤回" }));
  const retry = await screen.findByRole("button", { name: "重新加载" });
  expect(screen.queryByText("导入记录不可用，请重新加载")).toBeNull();
  expect(screen.queryByText("历史订单.csv")).not.toBeInTheDocument();
  await ui.click(retry);
  expect(await screen.findByText("已撤回")).toBeInTheDocument();
});

it.each([false, true])("撤回后作废旧预检（请求在途：%s）", async (pending) => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let reverted = false;
  let finishPreview!: (value: unknown) => void;
  const preview = { data: { rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "create", errors: [], warnings: [] }],
    available_sections: {}, selected_sections: [], detail_errors: [] } };
  vi.mocked(api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") return Promise.resolve({ data: pageResponse([{ id: 18, file_name: "历史订单.csv", actor: "admin",
      imported_at: "2026-07-30T10:00:00", created: 2, updated: 0, skipped: 0, inventories_created: 2,
      status: reverted ? "reverted" : "imported", reversible: !reverted, reason: null }]) }) as never;
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(api.post).mockImplementation((path) => {
    if (path === "/order-imports/preview") return (pending ? new Promise((resolve) => { finishPreview = resolve; }) : Promise.resolve(preview)) as never;
    if (path === "/order-imports/history/18/revert") { reverted = true; return Promise.resolve({ data: {} }) as never; }
    return Promise.resolve({ data: {} }) as never;
  });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await screen.findByText("历史订单.csv");
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  if (!pending) expect(await screen.findByText("HS0981")).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "撤回" }));
  await ui.click(await screen.findByRole("button", { name: "确认撤回" }));
  await screen.findByText("已撤回");
  if (pending) await act(async () => finishPreview(preview));
  expect(screen.queryByText("HS0981")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
});

it("撤回进行中禁用预检和导入，失败后恢复原预检", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let failRevert!: (error: Error) => void;
  vi.mocked(api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") return Promise.resolve({ data: pageResponse([{ id: 18, file_name: "历史订单.csv", actor: "admin",
      imported_at: "2026-07-30T10:00:00", created: 2, updated: 0, skipped: 0, inventories_created: 2,
      status: "imported", reversible: true, reason: null }]) }) as never;
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(api.post).mockImplementation((path) => {
    if (path === "/order-imports/preview") return Promise.resolve({ data: { rows: [], available_sections: {}, selected_sections: [], detail_errors: [] } }) as never;
    if (path === "/order-imports/history/18/revert") return new Promise((_, reject) => { failRevert = reject; }) as never;
    return Promise.resolve({ data: {} }) as never;
  });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await screen.findByText("历史订单.csv");
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled());
  await ui.click(screen.getByRole("button", { name: "撤回" }));
  await ui.click(await screen.findByRole("button", { name: "确认撤回" }));
  expect(screen.getByRole("button", { name: "预检文件" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
  await act(async () => failRevert(new Error("撤回失败")));
  await screen.findByText("撤回失败");
  expect(screen.getByRole("button", { name: "预检文件" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();
});

it("导入成功后迟到的旧历史请求不能覆盖新批次", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let finishOld!: (value: unknown) => void;
  const batch = { id: 21, file_name: "新批次.csv", actor: "admin", imported_at: "2026-07-30T10:00:00",
    created: 1, updated: 0, skipped: 0, inventories_created: 1, status: "imported", reversible: true, reason: null };
  let historyCalls = 0;
  vi.mocked(api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") {
      historyCalls += 1;
      return (historyCalls === 1 ? new Promise((resolve) => { finishOld = resolve; }) : Promise.resolve({ data: pageResponse([batch]) })) as never;
    }
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(api.post)
    .mockResolvedValueOnce({ data: { rows: [], available_sections: {}, selected_sections: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { created: 1, updated: 0, skipped: 0, inventories_created: 1, events_created: 0,
      events_matched: 0, cashflows_created: 0, cashflows_matched: 0, cashflows_renumbered: [], rebates_created: 0, rebates_updated: 0 } });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "新批次.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(await screen.findByRole("button", { name: "确认导入" }));
  expect(await screen.findByRole("cell", { name: "新批次.csv" })).toBeInTheDocument();
  await act(async () => finishOld({ data: pageResponse([]) }));
  expect(screen.getByRole("cell", { name: "新批次.csv" })).toBeInTheDocument();
});

it("同一文件连续预检只发一次请求，完成后允许重新预检", async () => {
  const { result } = renderHook(() => useOrderImport());
  act(() => result.current.changeFile(new File(["订单号"], "订单.csv")));
  const post = vi.mocked(api.post).mockClear().mockResolvedValue({ data: { rows: [], detail_errors: [] } });
  await act(async () => { await Promise.all([result.current.check(), result.current.check()]); });
  expect(post).toHaveBeenCalledTimes(1);
  await act(async () => result.current.check());
  expect(post).toHaveBeenCalledTimes(2);
});

it("切换明细选项后只下载新选项生成的模板", async () => {
  const download = vi.spyOn(downloads, "downloadBlob").mockImplementation(() => undefined);
  try {
    const { result } = renderHook(() => useOrderImport());
    act(() => result.current.changeMode("details"));
    act(() => result.current.changeSections(["events"]));
    let finish!: () => void;
    vi.mocked(api.get).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ data: new Blob(["events"]) } as never);
    }) as never);
    let first!: Promise<void>;
    act(() => { first = result.current.download(); });
    act(() => result.current.changeSections(["cashflows"]));
    const file = new Blob(["cashflows"]);
    vi.mocked(api.get).mockResolvedValueOnce({ data: file });
    await act(async () => result.current.download());
    await act(async () => { finish(); await first; });
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][0]).toBe(file);
  } finally {
    download.mockRestore();
  }
});

it("订单导入模板同帧下载只发送一次并可重试", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<OrderImportPanel />, { user: "admin" });
  let reject!: (error: Error) => void;
  vi.mocked(api.get).mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }) as never);
  const button = screen.getByRole("button", { name: "下载导入模板" });
  act(() => { button.click(); button.click(); });
  expect(vi.mocked(api.get).mock.calls.filter(([path]) => String(path).includes("/order-imports/template"))).toHaveLength(1);
  await act(async () => { reject(new Error("模板下载失败")); });
  await screen.findByText(/模板下载失败/);
  vi.mocked(api.get).mockRejectedValueOnce(new Error("再次失败"));
  await ui.click(button);
  expect(vi.mocked(api.get).mock.calls.filter(([path]) => String(path).includes("/order-imports/template"))).toHaveLength(2);
});

it("FE-222：订单导入模板下载失败显示错误并恢复按钮", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<OrderImportPanel />, { user: "admin" });
  let rejectDownload!: (error: Error) => void;
  vi.mocked(api.get).mockImplementationOnce(() => new Promise((_, reject) => { rejectDownload = reject; }) as never);
  const button = screen.getByRole("button", { name: "下载导入模板" });

  await ui.click(button);
  expect(button).toHaveClass("ant-btn-loading");
  await act(async () => { rejectDownload(new Error("模板下载失败")); });
  expect(await screen.findByRole("alert")).toHaveTextContent("模板下载失败");
  expect(button).not.toHaveClass("ant-btn-loading");
  expect(button).toBeEnabled();
});

it("订单导入预检与所选文件和选项绑定，改变选项后必须重新预检", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.post).mockResolvedValueOnce({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "create", errors: [], warnings: [] }],
    available_sections: { events: 1 }, selected_sections: ["events"], detail_errors: [],
  } });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: "操作明细" }));
  await ui.click(screen.getByRole("radio", { name: "更新已有订单" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("HS0981")).toBeInTheDocument();
  const [path, form] = vi.mocked(api.post).mock.calls[0];
  expect(path).toBe("/order-imports/preview");
  expect((form as FormData).get("existing")).toBe("update");
  expect((form as FormData).getAll("sections")).toEqual(["events"]);
  expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();
  await ui.click(screen.getByRole("radio", { name: "跳过已有订单" }));
  expect(screen.queryByText("HS0981")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
});

it("已有订单可单独预检补库存，且不会附带明细导入", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(api.post).mockResolvedValueOnce({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "inventory", errors: [], warnings: ["不重复生成流水"] }],
    available_sections: {}, selected_sections: [], detail_errors: [],
  } });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: "操作明细" }));
  await ui.click(screen.getByRole("radio", { name: "已有订单补库存" }));
  expect(screen.getByRole("radio", { name: "订单关键信息" })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: "操作明细" })).not.toBeInTheDocument();
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("补库存")).toBeInTheDocument();
  const calls = vi.mocked(api.post).mock.calls;
  const form = calls[calls.length - 1]?.[1] as FormData;
  expect(form.get("existing")).toBe("inventory");
  expect(form.getAll("sections")).toEqual([]);
});

it("订单导入展示预检错误并禁止执行，通过后显示实际写入结果", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const row = { sheet: "主订单信息", row: 2, order_no: "DG0981", action: "error", errors: ["业务日期无效"], warnings: [] };
  vi.mocked(api.post)
    .mockResolvedValueOnce({ data: { rows: [row], available_sections: {}, selected_sections: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { numbering_token: "preview-numbers", rows: [{ ...row, action: "create", stock_no: "KU_00031", errors: [] }], available_sections: {}, selected_sections: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { created: 1, updated: 0, skipped: 0, inventories_created: 0, events_created: 0, events_matched: 0, cashflows_created: 0, cashflows_matched: 0, cashflows_renumbered: [], rebates_created: 0, rebates_updated: 0 } });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("业务日期无效")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("KU_00031")).toBeVisible();
  await ui.click(await screen.findByRole("button", { name: "确认导入" }));
  expect(await screen.findByText(/新建 1.*更新 0.*跳过 0/)).toBeInTheDocument();
  expect(vi.mocked(api.post).mock.calls[2][0]).toBe("/order-imports/execute");
  expect((vi.mocked(api.post).mock.calls[2][1] as FormData).get("numbering_token")).toBe("preview-numbers");
});

it("更改导入选项后，迟到的旧预检结果不能重新启用导入", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let resolvePreview!: (value: unknown) => void;
  vi.mocked(api.post).mockImplementationOnce(() => new Promise((resolve) => { resolvePreview = resolve; }) as never);
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(screen.getByRole("radio", { name: "更新已有订单" }));
  await act(async () => resolvePreview({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "create", errors: [], warnings: [] }],
    available_sections: {}, selected_sections: [], detail_errors: [],
  } }));
  expect(screen.queryByText("HS0981")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
});

it("预排编号变化后保留文件，重新预检并使用新编号确认一次", async () => {
  const file = new File(["业务类型,回收价\n回收,100"], "入库.csv");
  const preview = (number: string) => ({ data: {
    numbering_token: number, rows: [{ sheet: "主订单信息", row: 2, order_no: number, action: "create", errors: [], warnings: [] }],
    available_sections: {}, selected_sections: [], detail_errors: [],
  } });
  const post = vi.mocked(api.post).mockClear()
    .mockResolvedValueOnce(preview("HS0001"))
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 422, data: { message: "编号已变化，请重新预检" } } })
    .mockResolvedValueOnce(preview("HS0002"))
    .mockResolvedValueOnce({ data: { created: 1 } });
  const { result } = renderHook(() => useOrderImport());
  act(() => result.current.changeFile(file));
  await act(() => result.current.check());
  await act(() => result.current.execute());
  expect(result.current.file).toBe(file);
  expect(result.current.blocked).toBe(true);
  expect(result.current.preview).toBeNull();
  await act(() => result.current.check());
  await act(async () => { await Promise.all([result.current.execute(), result.current.execute()]); });
  expect(post).toHaveBeenCalledTimes(4);
  expect((post.mock.calls[3][1] as FormData).get("numbering_token")).toBe("HS0002");
  expect(result.current.result?.created).toBe(1);
});

it("预览中补填回收价后自动预检，确认使用已修改的订单", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const preview = (price: string) => ({ data: {
    choices: { 业务类型: ["回收", "代挂"] }, numbering_token: price ? "checked" : undefined,
    rows: [{ sheet: "主订单信息", row: 2, edit_index: 0, values: { 业务类型: "回收", 回收价: price },
      order_no: price ? "HS0001" : "", action: price ? "create" : "error",
      errors: price ? [] : ["请填写回收价"], warnings: [] }],
    available_sections: {}, selected_sections: [], detail_errors: [],
  } });
  const post = vi.mocked(api.post).mockClear()
    .mockResolvedValueOnce(preview(""))
    .mockResolvedValueOnce(preview("100"))
    .mockResolvedValueOnce({ data: { created: 1, updated: 0, skipped: 0, cashflows_renumbered: [] } });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["业务类型,回收价\n回收,"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  expect(screen.getByRole("combobox", { name: "业务类型" })).toBeEnabled();
  await ui.type(screen.getByLabelText("回收价"), "100");
  await ui.click(screen.getByRole("button", { name: "保存并重新预检" }));
  expect(await screen.findByText("HS0001")).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "确认导入" }));
  expect(await screen.findByText(/新建 1.*更新 0.*跳过 0/)).toBeVisible();
  for (const call of post.mock.calls.slice(1)) {
    expect(JSON.parse(String((call[1] as FormData).get("edits")))).toEqual({ 0: { 回收价: "100" } });
  }
  expect((post.mock.calls[2][1] as FormData).get("numbering_token")).toBe("checked");
});

it("订单编辑重检失败时保留草稿，取消后不能提交旧预览，重试成功仅使用新编号", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const preview = (price: string, number: string) => ({ data: {
    numbering_token: number, rows: [{ sheet: "主订单信息", row: 2, edit_index: 0, values: { 回收价: price },
      order_no: number, action: "create", errors: [], warnings: [] }],
    available_sections: {}, selected_sections: [], detail_errors: [],
  } });
  let fail!: () => void;
  const post = vi.mocked(api.post).mockClear()
    .mockResolvedValueOnce(preview("100", "HS0001"))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error("重新预检失败")); }) as never)
    .mockRejectedValueOnce(new Error("重新预检失败"))
    .mockResolvedValueOnce(preview("300", "HS0002"))
    .mockResolvedValueOnce({ data: { created: 1, updated: 0, skipped: 0, cashflows_renumbered: [] } });
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["回收价\n100"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  const edit = await screen.findByRole("button", { name: "编辑" });
  const confirm = screen.getByRole("button", { name: "确认导入" });
  expect(confirm).toBeEnabled();
  await ui.click(edit);
  const first = within(await screen.findByRole("dialog"));
  fireEvent.change(first.getByLabelText("回收价"), { target: { value: "200" } });
  const save = first.getByRole("button", { name: "保存并重新预检" });
  await ui.dblClick(save);
  expect(post).toHaveBeenCalledTimes(2);
  expect(first.getByLabelText("回收价")).toBeDisabled();
  expect(first.getByRole("button", { name: "取消" })).toBeDisabled();
  await act(async () => fail());
  expect(await first.findByText("重新预检失败")).toBeVisible();
  expect(first.getByLabelText("回收价")).toHaveValue("200");
  await ui.click(first.getByRole("button", { name: "取消" }));
  await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
  expect(confirm).toBeDisabled();
  await ui.click(edit);
  const retry = within(await screen.findByRole("dialog"));
  expect(retry.queryByText("重新预检失败")).toBeNull();
  expect(retry.getByLabelText("回收价")).toHaveValue("100");
  fireEvent.change(retry.getByLabelText("回收价"), { target: { value: "300" } });
  await ui.click(retry.getByRole("button", { name: "保存并重新预检" }));
  expect(await retry.findByText("重新预检失败")).toBeVisible();
  await ui.click(retry.getByRole("button", { name: "保存并重新预检" }));
  expect(await screen.findByText("HS0002")).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  await ui.click(confirm);
  expect(post.mock.calls[4][0]).toBe("/order-imports/execute");
  const payload = post.mock.calls[4][1] as FormData;
  expect(payload.get("numbering_token")).toBe("HS0002");
  expect(JSON.parse(String(payload.get("edits")))).toEqual({ 0: { 回收价: "300" } });
});

it("编辑重检时换文件，迟到的结果不能恢复旧行或把草稿带入新文件", async () => {
  const { result } = renderHook(() => useOrderImport(false));
  const preview = (number: string) => ({ data: { rows: [], detail_errors: [], numbering_token: number } });
  let finish!: () => void;
  const post = vi.mocked(api.post).mockClear()
    .mockResolvedValueOnce(preview("HS0001"))
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(preview("HS0002")); }) as never)
    .mockResolvedValueOnce(preview("HS0003"));
  act(() => result.current.changeFile(new File(["回收价\n100"], "旧.csv")));
  await act(() => result.current.check());
  let pending!: Promise<string | undefined>;
  act(() => { pending = result.current.applyEdit(0, { 回收价: "200" }); });
  act(() => result.current.changeFile(new File(["回收价\n300"], "新.csv")));
  await act(() => result.current.check());
  await act(async () => { finish(); await pending; });
  expect(result.current.preview?.numbering_token).toBe("HS0003");
  expect(result.current.previousPreview).toBeNull();
  expect((post.mock.calls[2][1] as FormData).has("edits")).toBe(false);
});

it("详情预览按主表行显示关联订单，保存备注后重新预检", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const preview = (note: string) => ({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "DG0001", action: "create", errors: [], warnings: [] }],
    choices: { 主表行号: ["2"] }, available_sections: { details: 1 }, selected_sections: ["details"], detail_errors: [],
    editable_details: [{ sheet: "详情信息", row: 4, edit_index: 0, values: { 主表行号: "2", 订单备注: note } }],
  } });
  const post = vi.mocked(api.post).mockClear().mockResolvedValueOnce(preview("原备注")).mockResolvedValueOnce(preview("已确认"));
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: "订单详情" }));
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单"], "订单.xlsx"));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("主表第 2 行 · DG0001")).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "编辑详情" }));
  const note = screen.getByLabelText("订单备注");
  await ui.clear(note);
  await ui.type(note, "已确认");
  await ui.click(screen.getByRole("button", { name: "保存并重新预检" }));
  expect(await screen.findByText("已确认")).toBeVisible();
  expect(JSON.parse(String((post.mock.calls[1][1] as FormData).get("edits")))).toEqual({ "details:0": { 订单备注: "已确认" } });
});

it("操作明细可修正动作日期并保留原事件号和金额", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const preview = (date: string) => ({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "DG0001", action: "update", errors: [], warnings: [] }],
    choices: { 操作人: ["admin"] }, available_sections: { events: 1 }, selected_sections: ["events"],
    detail_errors: date ? [] : [{ sheet: "操作明细", row: 2, message: "动作时间无效" }],
    editable_events: [{ sheet: "操作明细", row: 2, edit_index: 0, order_no: "DG0001", event_no: "DG0001-EV-OPERATE-01",
      action: "运营", amount: "0", values: { 动作时间: date, 操作人: "admin" } }],
  } });
  const post = vi.mocked(api.post).mockClear().mockResolvedValueOnce(preview("")).mockResolvedValueOnce(preview("2026-10-18"));
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: "操作明细" }));
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单"], "订单.xlsx"));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(await screen.findByRole("button", { name: "编辑操作明细" }));
  expect(screen.queryByLabelText("金额")).toBeNull();
  await ui.type(screen.getByLabelText("动作时间"), "2026-10-18");
  await ui.click(screen.getByRole("button", { name: "保存并重新预检" }));
  expect(await screen.findByText("2026-10-18")).toBeVisible();
  expect(screen.getByText("DG0001-EV-OPERATE-01")).toBeVisible();
  expect(JSON.parse(String((post.mock.calls[1][1] as FormData).get("edits")))).toEqual({ "events:0": { 动作时间: "2026-10-18" } });
});

it.each([
  ["cashflows", "资金明细", "时间", "SR00975"],
  ["rebates", "返点明细", "收到日期", "DG0975-RB01"],
])("%s 预览修正日期时保留单号、金额和账户", async (section, title, field, number) => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const preview = (date: string) => ({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "DG0975", action: "create", errors: [], warnings: [] }],
    available_sections: { [section]: 1 }, selected_sections: [section], detail_errors: [],
    [`editable_${section}`]: [{ sheet: title, row: 3, edit_index: 1, order_no: "DG0975", number, kind: "收入",
      amount: "25.75", pool_code: "POOL01", values: { [field]: date, 备注: "" } }],
  } });
  const post = vi.mocked(api.post).mockClear().mockResolvedValueOnce(preview("")).mockResolvedValueOnce(preview("2026-10-18"));
  renderLight(<OrderImportPanel />, { user: "admin" });
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: title }));
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单"], "订单.xlsx"));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(await screen.findByRole("button", { name: `编辑${title}` }));
  expect(screen.queryByLabelText("金额")).toBeNull();
  expect(screen.queryByLabelText("资金账户编码")).toBeNull();
  await ui.type(screen.getByLabelText(field), "2026-10-18");
  await ui.click(screen.getByRole("button", { name: "保存并重新预检" }));
  expect(await screen.findByText("2026-10-18")).toBeVisible();
  expect(screen.getByText(number)).toBeVisible();
  expect(JSON.parse(String((post.mock.calls[1][1] as FormData).get("edits")))).toEqual({ [`${section}:1`]: { [field]: "2026-10-18" } });
});

it("已保存的游戏字段映射改用ERP游戏类型名称并保留配置", () => {
  const { result } = renderHook(() => useOrderImport(false));
  act(() => result.current.applyPreset({ mode: "ledger", sections: [], existing: "skip",
    mapping: { aliases: { "游戏/产品类型": "原游戏" }, defaults: { "游戏/产品类型": "王者荣耀" } } }));
  expect(result.current.mapping).toEqual({ aliases: { "游戏类型": "原游戏" }, defaults: { "游戏类型": "王者荣耀" } });
});

it.each([false, true])("预览摘要完整展示游戏、时间和各自操作人（手机=%s）", async (mobile) => {
  const base = window.matchMedia("");
  const media = vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    ...base, media: query, matches: mobile && query.includes("max-width: 640px"),
  }));
  try {
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(api.post).mockResolvedValueOnce({ data: { detail_errors: [], rows: [{
      sheet: "主订单信息", row: 3, edit_index: 0, order_no: "HS0001", stock_no: "KU_00001",
      action: "create", errors: [], warnings: [], values: {
        "业务类型": "回收", "游戏类型": "王者荣耀", "游戏账号/产品": "00123456",
        "回收价": "100", "入库时间": "2026-10-01 00:00", "入库操作人": "入库经办",
        "售出金额": "150", "售卖时间": "2026-10-03 00:00", "售卖操作人": "售出经办",
        "收入": "10", "收入时间": "2026-10-04 00:00", "收入操作人": "收入经办",
        "支出": "2", "支出时间": "2026-10-05 00:00", "支出操作人": "支出经办",
        "买号返点": "3", "买号返点时间": "2026-10-06 00:00", "买号返点操作人": "买返经办",
        "卖号返点": "5", "卖号返点时间": "2026-10-07 00:00", "卖号返点操作人": "卖返经办",
      },
    }] } });
    renderLight(<OrderImportPanel />, { user: "admin" });
    await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单"], "订单.xlsx"));
    await ui.click(screen.getByRole("button", { name: "预检文件" }));
    const summary = await screen.findByText(/游戏类型 王者荣耀/);
    for (const expected of ["游戏账号/产品 00123456", "入库时间 2026-10-01 00:00", "入库操作人 入库经办",
      "售卖操作人 售出经办", "收入操作人 收入经办", "支出操作人 支出经办", "买号返点操作人 买返经办", "卖号返点操作人 卖返经办"]) {
      expect(summary).toHaveTextContent(expected);
    }
    expect(screen.getByText("主订单信息 第 3 行")).toBeVisible();
    expect(screen.getByRole("button", { name: "确认导入" })).toBeEnabled();
  } finally { media.mockRestore(); }
});
