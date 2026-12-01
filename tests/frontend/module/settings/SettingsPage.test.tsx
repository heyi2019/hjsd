import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { poolsApi } from "@/shared/api/pools.api";
import type { Pool } from "@/shared/api/types/finance";
import type { OrderType } from "@/shared/api/types/orders";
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
vi.mock("@/shared/api/stocks.api");;
import * as client from "@/shared/api/client";
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
  login: vi.fn(),
  logout: vi.fn(),
  setDevUser: vi.fn(),
  changePassword: vi.fn(),
  checkBackendHealth: vi.fn(),
}));
import { renderLight } from "@fixtures/render";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsPage } from "@/settings/SettingsPage";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { listResponse, optionSetList } from "@fixtures/api-responses";
import { BUSINESS_DICTIONARY_ENTRIES } from "@/settings/panels/businessDictionaryData";

const orderTypes = [
  { id: 1, code: "HS", name: "回收", is_active: true },
] as unknown as import("@/shared/api/types/orders").OrderType[];

const pools = [
  { id: 1, code: "HJ_CUSTODY", name: "托管池", pool_type: "OTHER", status: "ACTIVE" },
] as unknown as import("@/shared/api/types/finance").Pool[];

function setUpTextareaLayout() {
  // jsdom 不加载 Ant Design 的布局样式，为自动高度计算提供可测量的边框和内边距。
  const style = document.createElement("style");
  style.textContent = "textarea { box-sizing: border-box; padding: 4px 11px; border: 1px solid; }";
  document.head.append(style);
  onTestFinished(() => style.remove());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(orderTypesApi.list).mockResolvedValue(orderTypes);
  vi.mocked(poolsApi.list).mockResolvedValue(pools);
  vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList());
  vi.mocked(gameTypesApi.list).mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
  vi.mocked(client.api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides: {}, revision: "v1" } : [] }) as never);
});

it("订单导入记录展示批次并在撤回后更新状态", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let reverted = false;
  vi.mocked(client.api).get.mockImplementation((path) => {
    if (path === "/order-imports/history") return Promise.resolve({ data: [{
      id: 18, file_name: "历史订单.csv", actor: "admin", imported_at: "2026-07-30T10:00:00",
      created: 2, updated: 0, skipped: 0, inventories_created: 2,
      status: reverted ? "reverted" : "imported", reversible: !reverted, reason: null,
    }] }) as never;
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(client.api).post.mockImplementation((path) => {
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
  expect(vi.mocked(client.api).post).toHaveBeenCalledWith("/order-imports/history/18/revert");
});

it.each([false, true])("撤回后作废旧预检（请求在途：%s）", async (pending) => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let reverted = false;
  let finishPreview!: (value: unknown) => void;
  const preview = { data: { rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "create", errors: [], warnings: [] }],
    available_sections: {}, selected_sections: [], detail_errors: [] } };
  vi.mocked(client.api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") return Promise.resolve({ data: [{ id: 18, file_name: "历史订单.csv", actor: "admin",
      imported_at: "2026-07-30T10:00:00", created: 2, updated: 0, skipped: 0, inventories_created: 2,
      status: reverted ? "reverted" : "imported", reversible: !reverted, reason: null }] }) as never;
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(client.api.post).mockImplementation((path) => {
    if (path === "/order-imports/preview") return (pending ? new Promise((resolve) => { finishPreview = resolve; }) : Promise.resolve(preview)) as never;
    if (path === "/order-imports/history/18/revert") { reverted = true; return Promise.resolve({ data: {} }) as never; }
    return Promise.resolve({ data: {} }) as never;
  });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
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
  vi.mocked(client.api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") return Promise.resolve({ data: [{ id: 18, file_name: "历史订单.csv", actor: "admin",
      imported_at: "2026-07-30T10:00:00", created: 2, updated: 0, skipped: 0, inventories_created: 2,
      status: "imported", reversible: true, reason: null }] }) as never;
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(client.api.post).mockImplementation((path) => {
    if (path === "/order-imports/preview") return Promise.resolve({ data: { rows: [], available_sections: {}, selected_sections: [], detail_errors: [] } }) as never;
    if (path === "/order-imports/history/18/revert") return new Promise((_, reject) => { failRevert = reject; }) as never;
    return Promise.resolve({ data: {} }) as never;
  });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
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
  vi.mocked(client.api.get).mockImplementation((path) => {
    if (path === "/order-imports/history") {
      historyCalls += 1;
      return (historyCalls === 1 ? new Promise((resolve) => { finishOld = resolve; }) : Promise.resolve({ data: [batch] })) as never;
    }
    return Promise.resolve({ data: [] }) as never;
  });
  vi.mocked(client.api.post)
    .mockResolvedValueOnce({ data: { rows: [], available_sections: {}, selected_sections: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { created: 1, updated: 0, skipped: 0, inventories_created: 1, events_created: 0,
      events_matched: 0, cashflows_created: 0, cashflows_matched: 0, cashflows_renumbered: [], rebates_created: 0, rebates_updated: 0 } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "新批次.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(await screen.findByRole("button", { name: "确认导入" }));
  expect(await screen.findByText("新批次.csv")).toBeInTheDocument();
  await act(async () => finishOld({ data: [] }));
  expect(screen.getByText("新批次.csv")).toBeInTheDocument();
});

it("业务字典按账号流转、资金动作和账务动作三层结构渲染", async () => {
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());

  // 三层分组结构渲染（结构断言，不锁具体文案）
  expect(document.querySelectorAll(".business-dictionary__group").length).toBeGreaterThanOrEqual(3);
  // 动作行数量健康，防止整段误删
  expect(document.querySelectorAll(".business-dictionary__action-line").length).toBeGreaterThan(10);
});

it("业务字典编辑说明后保存并更新页面", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  vi.mocked(client.api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides: {}, revision: "v1" } : [] }) as never);
  vi.mocked(client.api.put).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v2" } }) as never);
  const view = renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  const field = await screen.findByDisplayValue("本方承担资金、库存和利润。");
  await ui.clear(field);
  await ui.type(field, "自营业务说明");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("自营业务说明")).toBeInTheDocument();
  expect(client.api.put).toHaveBeenCalledWith("/business-dictionary", expect.objectContaining({ expected_revision: "v1" }));
  const saved = vi.mocked(client.api.put).mock.calls[0][1] as { overrides: Record<string, string> };
  expect(saved.overrides).toEqual({ "business_mode.self": "自营业务说明" });
  view.unmount();
  vi.mocked(client.api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides: saved.overrides, revision: "v2" } : [] }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  expect(await screen.findByText("自营业务说明")).toBeInTheDocument();
});

it("业务字典保存期间锁定说明输入", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  vi.mocked(client.api.put).mockReturnValueOnce(new Promise(() => {}));
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  const field = await screen.findByDisplayValue("本方承担资金、库存和利润。");
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(client.api.put).toHaveBeenCalledTimes(1));
  expect(field).toBeDisabled();
});

it("业务字典保存冲突后重新加载最新版本", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  let updated = false;
  vi.mocked(client.api.get).mockImplementation((path, config) => {
    if (path !== "/business-dictionary") return Promise.resolve({ data: [] }) as never;
    const fresh = updated && (config as { refreshCache?: boolean } | undefined)?.refreshCache;
    return Promise.resolve({ data: fresh
      ? { overrides: { "business_mode.self": "其他用户的新说明" }, revision: "v2" }
      : { overrides: {}, revision: "v1" } }) as never;
  });
  vi.mocked(client.api.put).mockImplementationOnce(() => {
    updated = true;
    return Promise.reject(new Error("版本已变化"));
  }).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v3" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await ui.click(await screen.findByRole("button", { name: "放弃修改并重新加载" }));
  expect(await screen.findByText("其他用户的新说明")).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(client.api.put).toHaveBeenLastCalledWith("/business-dictionary", expect.objectContaining({ expected_revision: "v2" })));
});

it("业务字典读取并保存稳定标识，保留未知配置", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  setUpTextareaLayout();
  const overrides = {
    "business_mode.self": "新版自营说明",
    "account_flow.unlist_platform": "旧版下架说明",
    unknown_future_key: "其他配置",
  };
  vi.mocked(client.api.get).mockImplementation((path) => Promise.resolve({ data: path === "/business-dictionary" ? { overrides, revision: "v1" } : [] }) as never);
  vi.mocked(client.api.put).mockImplementation((_path, data) => Promise.resolve({ data: { ...(data as object), revision: "v2" } }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  expect(await screen.findByText("新版自营说明")).toBeInTheDocument();
  expect(screen.getByText(/旧版下架说明/)).toBeInTheDocument();
  await ui.click(await screen.findByRole("button", { name: "编辑" }));
  await ui.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(client.api.put).toHaveBeenCalledWith("/business-dictionary", {
    overrides: { "business_mode.self": "新版自营说明", "account_flow.unlist_platform": "旧版下架说明", unknown_future_key: "其他配置" },
    expected_revision: "v1",
  }));
});

it("业务字典每个说明均有唯一稳定标识", () => {
  const entries = BUSINESS_DICTIONARY_ENTRIES;
  expect(entries).toHaveLength(60);
  expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);

});

it("业务字典页面展示全部说明", async () => {
  const { container } = renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());
  for (const entry of BUSINESS_DICTIONARY_ENTRIES) {
    expect(container.textContent).toContain(entry.defaultText);
  }
});

it("业务字典在分润规则下方展示取消模型", async () => {
  renderLight(<SettingsPage />, { user: "admin" });

  const profitRule = await screen.findByText("分润规则");
  const cancellationModel = screen.getByText("取消模型");
  expect(profitRule.compareDocumentPosition(cancellationModel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText("回收/提号未售出")).toBeInTheDocument();
  expect(screen.getByText("已售出")).toBeInTheDocument();
});

it("业务字典展示账号入库规则：未售出禁止重复，已售出允许回流复购", async () => {
  renderLight(<SettingsPage />, { user: "admin" });
  await waitFor(() => expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled());

  expect(screen.getByText("入库规则")).toBeInTheDocument();
  expect(screen.getByText(/只要历史账号仍未售出，就禁止重复入库/)).toBeInTheDocument();
  expect(screen.getByText(/历史账号已售出后，重复建单视为账号回流/)).toBeInTheDocument();
  expect(
    screen.getByText("取消模型").compareDocumentPosition(screen.getByText("入库规则")) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("订单导入模板同帧下载只发送一次并可重试", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  let reject!: (error: Error) => void;
  vi.mocked(client.api).get.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }) as never);
  const button = screen.getByRole("button", { name: "下载导入模板" });
  act(() => { button.click(); button.click(); });
  expect(vi.mocked(client.api).get.mock.calls.filter(([path]) => String(path).includes("/order-imports/template"))).toHaveLength(1);
  await act(async () => { reject(new Error("模板下载失败")); });
  await screen.findByText(/模板下载失败/);
  vi.mocked(client.api).get.mockRejectedValueOnce(new Error("再次失败"));
  await ui.click(button);
  expect(vi.mocked(client.api).get.mock.calls.filter(([path]) => String(path).includes("/order-imports/template"))).toHaveLength(2);
});

it("FE-222：订单导入模板下载失败显示错误并恢复按钮", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  let rejectDownload!: (error: Error) => void;
  vi.mocked(client.api).get.mockImplementationOnce(() => new Promise((_, reject) => { rejectDownload = reject; }) as never);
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
  vi.mocked(client.api).post.mockResolvedValueOnce({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "create", errors: [], warnings: [] }],
    available_sections: { events: 1 }, selected_sections: ["events"], detail_errors: [],
  } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: "操作明细" }));
  await ui.click(screen.getByRole("radio", { name: "更新已有订单" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("HS0981")).toBeInTheDocument();
  const [path, form] = vi.mocked(client.api).post.mock.calls[0];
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
  vi.mocked(client.api).post.mockResolvedValueOnce({ data: {
    rows: [{ sheet: "主订单信息", row: 2, order_no: "HS0981", action: "inventory", errors: [], warnings: ["不重复生成流水"] }],
    available_sections: {}, selected_sections: [], detail_errors: [],
  } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  await ui.click(screen.getByRole("radio", { name: "带详情导入" }));
  await ui.click(screen.getByRole("checkbox", { name: "操作明细" }));
  await ui.click(screen.getByRole("radio", { name: "已有订单补库存" }));
  expect(screen.getByRole("radio", { name: "台账展示列" })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: "操作明细" })).not.toBeInTheDocument();
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("补库存")).toBeInTheDocument();
  const calls = vi.mocked(client.api).post.mock.calls;
  const form = calls[calls.length - 1]?.[1] as FormData;
  expect(form.get("existing")).toBe("inventory");
  expect(form.getAll("sections")).toEqual([]);
});

it("订单导入展示预检错误并禁止执行，通过后显示实际写入结果", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  const row = { sheet: "主订单信息", row: 2, order_no: "DG0981", action: "error", errors: ["业务日期无效"], warnings: [] };
  vi.mocked(client.api).post
    .mockResolvedValueOnce({ data: { rows: [row], available_sections: {}, selected_sections: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { rows: [{ ...row, action: "create", errors: [] }], available_sections: {}, selected_sections: [], detail_errors: [] } })
    .mockResolvedValueOnce({ data: { created: 1, updated: 0, skipped: 0, inventories_created: 0, events_created: 0, events_matched: 0, cashflows_created: 0, cashflows_matched: 0, cashflows_renumbered: [], rebates_created: 0, rebates_updated: 0 } });
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
  await ui.upload(screen.getByLabelText("选择订单文件"), new File(["订单号"], "订单.csv", { type: "text/csv" }));
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  expect(await screen.findByText("业务日期无效")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "确认导入" })).toBeDisabled();
  await ui.click(screen.getByRole("button", { name: "预检文件" }));
  await ui.click(await screen.findByRole("button", { name: "确认导入" }));
  expect(await screen.findByText(/新建 1.*更新 0.*跳过 0/)).toBeInTheDocument();
  expect(vi.mocked(client.api).post.mock.calls[2][0]).toBe("/order-imports/execute");
});

it("更改导入选项后，迟到的旧预检结果不能重新启用导入", async () => {
  const ui = userEvent.setup({ pointerEventsCheck: 0 });
  let resolvePreview!: (value: unknown) => void;
  vi.mocked(client.api).post.mockImplementationOnce(() => new Promise((resolve) => { resolvePreview = resolve; }) as never);
  renderLight(<SettingsPage />, { user: "admin" });
  await ui.click(screen.getByRole("tab", { name: "订单导入" }));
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
