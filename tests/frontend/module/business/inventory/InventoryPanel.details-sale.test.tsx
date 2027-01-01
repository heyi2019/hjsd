import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import dayjs from "dayjs";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { InventoryPanel } from "@/business/inventory/InventoryPanel";
import { RecoverySaleModal, PickupSaleModal, ConsignmentSaleModal } from "@/business/shared/sale/SaleModal";
import { collectFullPayment, collectInstallmentPayment, installmentSaleError, saleSchedule } from "@/business/shared/sale/receiver";
import * as format from "@/shared/lib/format";
import { OrderDetailProfileSection } from "@/business/shared/order_detail/profile/OrderDetailProfileSection";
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
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { stocksApi } from "@/shared/api/stocks.api";
import { resolveMock } from "@fixtures/shared/api/mock-api";
import { allFormFields, seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { inventoryLedgerResponse } from "@fixtures/shared/api/api-responses";
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/attachments.api", () => ({
  attachmentsApi: { recognizeAmount: async () => ({ text: "", amounts: [] }) },
}));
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

async function enterSaleAmount() {
  await ui.click(await screen.findByLabelText("售出金额"));
  await ui.paste("350");
}

async function chooseBuyer(user: ReturnType<typeof userEvent.setup>, optionName: string | RegExp = "C0007 · 买家A") {
  resolveMock(vi.mocked(customersApi.get), { id: 7, display_name: "买家A", source: "微博" });
  await user.click(screen.getByLabelText("客户"));
  await user.click(await screen.findByRole("option", { name: optionName }));
  await waitFor(() => expect(customersApi.get).toHaveBeenCalledWith(7));
}

async function createBuyer(user: ReturnType<typeof userEvent.setup>, name: string) {
  vi.mocked(customersApi.options).mockResolvedValue([]);
  await user.type(screen.getByLabelText("客户"), name);
  await user.click(await screen.findByRole("button", { name: `新建客户：${name}` }));
  await user.click(screen.getByLabelText("客户来源"));
  await user.click(await screen.findByRole("option", { name: "微博" }));
}

// 原 InventoryConsignmentModal.test.tsx：只读 executionDetail，「已上架记录」的平台名来源（L234）

it.each(["modern", "unavailable", "rejected", "failed"] as const)("账号复制在 %s 环境下正确反馈", async (mode) => {
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const execDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
  const writeText = vi.fn().mockImplementation(() => mode === "rejected" ? Promise.reject(new Error("denied")) : Promise.resolve());
  const copy = vi.fn(() => {
    expect((document.activeElement as HTMLTextAreaElement).value).toBe("测试账号");
    return mode !== "failed";
  });
  const success = vi.spyOn(appMessage, "success").mockImplementation(() => undefined as never);
  const error = vi.spyOn(appMessage, "error").mockImplementation(() => undefined as never);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: mode === "modern" || mode === "rejected" ? { writeText } : undefined });
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  try {
    renderLight(<OrderDetailProfileSection meta={{ sourceOrderNo: "HS-2026-0001" } as never}
      detail={{ orders: [{ order_no: "HS-2026-0001", order_type: "HS" }] } as never}
      account={{ ...accounts[0], game_account: "测试账号" } as Account} />);
    fireEvent.click(await screen.findByRole("button", { name: "复制游戏账号 / 产品" }));
    if (mode === "failed") {
      await waitFor(() => expect(error).toHaveBeenCalledWith("复制游戏账号 / 产品失败，请长按内容手动复制"));
      expect(success).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(success).toHaveBeenCalledWith("游戏账号 / 产品已复制"));
      expect(copy).toHaveBeenCalledTimes(mode === "modern" ? 0 : 1);
      if (mode === "modern" || mode === "rejected") expect(writeText).toHaveBeenCalledWith("测试账号");
    }
    expect(document.querySelector("textarea[readonly]")).toBeNull();
  } finally {
    if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    else delete (navigator as { clipboard?: Clipboard }).clipboard;
    if (execDescriptor) Object.defineProperty(document, "execCommand", execDescriptor);
    else delete (document as { execCommand?: typeof document.execCommand }).execCommand;
    success.mockRestore();
    error.mockRestore();
  }
});


it("订单账号信息按草稿顺序展示业务操作人并标识未知员工", async () => {
  renderLight(<OrderDetailProfileSection meta={{ sourceOrderNo: "HS-2026-0001" } as never}
    detail={{ orders: [{ order_id: 21, order_no: "HS-2026-0001", order_type: "HS" }] } as never}
    account={accounts[0] as Account}
    employees={[{ id: 1, username: "admin", display_name: "管理员", is_active: true }, { id: 2, username: "bob", display_name: "小红", is_active: true }]}
    orderDrafts={{ 21: { order_id: 21, occurred_at: "", note: "", form_extra: { business_responsible_ids: [2, 999, 1] } } }} />);
  expect(await screen.findByText("小红、未知员工、管理员")).toBeInTheDocument();
});

it("订单详情编辑账号自定义字段时保留配置的类型", async () => {
  vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
    ...allFormFields(),
    { id: 9001, order_type_code: "HS", field_key: "rank", label: "等级", field_type: "NUMBER", options: [], required: false, is_active: true, sort_order: 90, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
    { id: 9002, order_type_code: "HS", field_key: "verified", label: "已核验", field_type: "BOOLEAN", options: [], required: false, is_active: true, sort_order: 91, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
    { id: 9003, order_type_code: "HS", field_key: "labels", label: "标签", field_type: "MULTI_SELECT", options: [{ value: "A", label: "甲" }, { value: "B", label: "乙" }], required: false, is_active: true, sort_order: 92, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
    { id: 9004, order_type_code: "HS", field_key: "region", label: "地区", field_type: "SELECT", options: [{ value: "N", label: "北区" }, { value: "S", label: "南区" }], required: false, is_active: true, sort_order: 93, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
    { id: 9005, order_type_code: "HS", field_key: "joined_on", label: "登记日期", field_type: "DATE", options: [], required: false, is_active: true, sort_order: 94, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
  ] as never);
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  function Harness() {
    const [account, setAccount] = useState({ ...accounts[0], extra_values: { rank: 3, verified: true, labels: ["A"], region: "N", joined_on: "2026-11-01" } } as Account);
    return <><OrderDetailProfileSection meta={{ sourceOrderNo: "HS-2026-0001" } as never}
      detail={{ orders: [{ order_no: "HS-2026-0001", order_type: "HS" }] } as never}
      account={account} editing onProfileChange={(changes) => setAccount((current) => ({ ...current, ...changes }))} />
      <output data-testid="profile-extra">{JSON.stringify(account.extra_values)}</output></>;
  }
  renderLight(<Harness />);
  const rank = await screen.findByRole("spinbutton", { name: "编辑等级" });
  await ui.clear(rank);
  await ui.type(rank, "12");
  fireEvent.blur(rank);
  await ui.click(screen.getByRole("switch", { name: "编辑已核验" }));
  await ui.click(screen.getByRole("combobox", { name: "编辑标签" }));
  await ui.click(await screen.findByText("乙", { selector: ".ant-select-item-option-content" }));
  await ui.click(screen.getByRole("combobox", { name: "编辑地区" }));
  await ui.click(await screen.findByText("南区", { selector: ".ant-select-item-option-content" }));
  expect(screen.getByLabelText("编辑登记日期")).toHaveValue("2026-11-01");
  await waitFor(() => expect(JSON.parse(screen.getByTestId("profile-extra").textContent || "{}"))
    .toEqual({ rank: 12, verified: false, labels: ["A", "B"], region: "S", joined_on: "2026-11-01" }));
});

it("订单详情显示账号自定义选项和已删除字段的历史值", async () => {
  const creationFields = [
    ...allFormFields(),
    { id: 9001, order_type_code: "HS", field_key: "region", label: "地区", field_type: "SELECT", options: [{ value: "N", label: "北区" }], required: false, is_active: true, sort_order: 90, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
    { id: 9002, order_type_code: "HS", field_key: "labels", label: "标签", field_type: "MULTI_SELECT", options: [{ value: "A", label: "甲" }, { value: "B", label: "乙" }], required: false, is_active: true, sort_order: 91, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
    { id: 9003, order_type_code: "HS", field_key: "old_note", label: "旧备注", field_type: "TEXT", options: [], required: false, is_active: false, sort_order: 92, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
  ];
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "INVEDIT" ? [{
    id: 9004, order_type_code: "INVEDIT", field_key: "inventory_grade", label: "库存评级", field_type: "SELECT",
    options: [{ value: "TOP", label: "特级" }], required: false, is_active: true, sort_order: 1, locked: false, is_custom: true, section: "EXTRA",
  }] : creationFields);
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  const props = {
    meta: { sourceOrderNo: "HS-2026-0001" } as never,
    detail: { orders: [{ order_no: "HS-2026-0001", order_type: "HS" }] } as never,
    account: { ...accounts[0], extra_values: { region: "N", labels: ["A", "B"], old_note: "停用历史", removed_note: "删除历史", inventory_grade: "TOP" } } as Account,
  };
  const view = renderLight(<OrderDetailProfileSection {...props} />);
  expect(await screen.findByText("北区")).toBeInTheDocument();
  expect(screen.getByText("甲、乙")).toBeInTheDocument();
  expect(screen.getByText("旧备注（已停用）")).toBeInTheDocument();
  expect(screen.getByText("停用历史")).toBeInTheDocument();
  expect(screen.getByText("removed_note（已删除）")).toBeInTheDocument();
  expect(screen.getByText("删除历史")).toBeInTheDocument();
  expect(screen.getByText("库存评级")).toBeInTheDocument();
  expect(screen.getByText("特级")).toBeInTheDocument();
  view.rerender(<OrderDetailProfileSection {...props} editing />);
  expect(screen.queryByRole("textbox", { name: "编辑旧备注" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "编辑removed_note" })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "编辑库存评级" })).toBeNull();
  expect(screen.getByText("停用历史")).toBeInTheDocument();
  expect(screen.getByText("删除历史")).toBeInTheDocument();
});

// —— 原 OrderDetailDeliverySection.test.tsx ——
// 订单详情「交付明细」区块：只读 props + 字段定义，无页面级挂载。


// —— 原 InventoryPanel.sale.test.tsx ——
// 售出、写入和详情编辑共享同一页面依赖与初始化，合并后避免重复启动重型库存页面。
it("同目标同操作跨组件防重，不同操作互不阻塞并在失败后释放", async () => {
  let reject!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, fail) => { reject = fail; });
  const first = renderHook(() => useKeyedAsyncAction("test-sale", "order-1"));
  const second = renderHook(() => useKeyedAsyncAction("test-sale", "order-1"));
  const other = renderHook(() => useKeyedAsyncAction("test-rebate", "order-1"));
  let result!: Promise<void | undefined>;
  act(() => { result = first.result.current.run(() => pending); });
  expect(first.result.current.pending).toBe(true);
  expect(second.result.current.pending).toBe(true);
  expect(other.result.current.pending).toBe(false);
  const duplicate = vi.fn(async () => undefined);
  await act(async () => { await second.result.current.run(duplicate); });
  expect(duplicate).not.toHaveBeenCalled();
  const independent = vi.fn(async () => undefined);
  await act(async () => { await other.result.current.run(independent); });
  expect(independent).toHaveBeenCalledTimes(1);
  first.unmount();
  const reopened = renderHook(() => useKeyedAsyncAction("test-sale", "order-1"));
  expect(reopened.result.current.pending).toBe(true);
  await act(async () => { reject(new Error("写入失败")); await result.catch(() => undefined); });
  expect(second.result.current.pending).toBe(false);
  expect(reopened.result.current.pending).toBe(false);
});

describe("库存售出流程", () => {
beforeEach(() => {
  seedOrderFormFields();
});

it("售出时带出默认资金账户", async () => {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async scope => scope === "SALEREC" ? [{
    id: 9100, order_type_code: scope, field_key: "sale_customer_link", label: "关联买家",
    field_type: "TEXT", is_custom: false, required: true, is_active: true, locked: false, sort_order: 1, section: "EXTRA",
  }] as never : []);
  vi.mocked(poolsApi.list).mockResolvedValue([{ id: 8, code: "DEFAULT", name: "默认账户", status: "ACTIVE", is_default: true }]);
  renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await waitFor(() => expect(screen.getByLabelText("资金账户").closest(".ant-select")).toHaveTextContent("默认账户"));
  expect(await screen.findByText(/售出前须关联买家.*回库再售时请重新选择本次买家/)).toBeVisible();
});

it.each(["资金账户", "人员"])("售出%s加载失败可重试且保留已填金额", async (resource) => {
  if (resource === "资金账户") vi.mocked(poolsApi.list).mockRejectedValueOnce(new Error("资金账户加载失败"));
  else vi.mocked(employeesApi.list).mockRejectedValueOnce(new Error("人员加载失败"));
  renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  expect(await screen.findByText(`${resource}加载失败`)).toBeInTheDocument();
  await ui.type(screen.getByLabelText("售出金额"), "350");
  await ui.click(screen.getByRole("button", { name: "重新加载" }));
  await waitFor(() => expect(screen.queryByText(`${resource}加载失败`)).not.toBeInTheDocument());
  expect(screen.getByLabelText("售出金额")).toHaveValue("350");
  await ui.click(screen.getByLabelText("资金账户"));
  expect(await screen.findByText(/利润池/, { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
});

it("售出重试期间切换账号，旧重试结果不会覆盖新账号的资金账户", async () => {
  let finishRetry!: (value: Awaited<ReturnType<typeof poolsApi.list>>) => void;
  vi.mocked(poolsApi.list).mockReset()
    .mockRejectedValueOnce(new Error("账户加载失败"))
    .mockReturnValueOnce(new Promise((resolve) => { finishRetry = resolve; }))
    .mockResolvedValueOnce([{ id: 3, code: "NEW", name: "新账户", status: "ACTIVE" }] as never);
  const view = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await screen.findByText("账户加载失败");
  await ui.click(screen.getByRole("button", { name: "重新加载" }));
  view.rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={vi.fn()} onCreated={vi.fn()} />);
  await screen.findByText("acc-2");
  await act(async () => finishRetry([{ id: 4, code: "OLD", name: "旧账户", status: "ACTIVE" }] as never));
  await ui.click(screen.getByLabelText("资金账户"));
  expect(await screen.findByText("新账户", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
  expect(screen.queryByText("旧账户", { selector: ".ant-select-item-option-content" })).not.toBeInTheDocument();
});

it.each(["全款", "分期"])("%s售出跨日重试沿用草稿日期", async (kind) => {
  const todaySpy = vi.spyOn(format, "today").mockReturnValue("2026-12-01");
  vi.mocked(ordersApi.stockSale).mockResolvedValue({} as never);
  vi.mocked(installmentsApi.stockSale).mockResolvedValue({} as never);
  const input = { sourceOrderId: 21, values: { amount: "100", pool_id: 3 }, isConsignment: false, idempotencyKey: "draft-key", draftDate: "2026-11-30" };
  if (kind === "全款") {
    await collectFullPayment(input);
    expect(ordersApi.stockSale).toHaveBeenCalledWith(21, expect.objectContaining({ occurred_on: "2026-11-30" }), "draft-key");
  } else {
    await collectInstallmentPayment(input, saleSchedule(input.values, input.draftDate));
    expect(installmentsApi.stockSale).toHaveBeenCalledWith(expect.objectContaining({ paid_on: "2026-11-30", first_due_on: "2026-11-30" }), "draft-key");
  }
  todaySpy.mockRestore();
});

it("同一账号对象刷新不影响进行中的售出收尾", async () => {
  let finish!: (value: Awaited<ReturnType<typeof ordersApi.stockSale>>) => void;
  vi.mocked(ordersApi.stockSale).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={onClose} onCreated={vi.fn()} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledTimes(1));
  rerender(<RecoverySaleModal account={{ ...accounts[0] } as Account} onClose={onClose} onCreated={vi.fn()} />);
  await act(async () => finish({} as never));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("售出进行中关闭并重新打开同一账号仍防止重复提交", async () => {
  let finish!: (value: Awaited<ReturnType<typeof ordersApi.stockSale>>) => void;
  const pending = new Promise<Awaited<ReturnType<typeof ordersApi.stockSale>>>((resolve) => { finish = resolve; });
  vi.mocked(ordersApi.stockSale).mockReturnValueOnce(pending);
  const first = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledTimes(1));
  first.unmount();
  renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  expect(await screen.findByRole("button", { name: /确认售出/ })).toHaveClass("ant-btn-loading");
  await act(async () => { finish({} as never); await pending; });
  await waitFor(() => expect(screen.getByRole("button", { name: /确认售出/ })).not.toHaveClass("ant-btn-loading"));
});

it("上一单售出完成后，不清空或关闭新订单的表单", async () => {
  const success = vi.spyOn(appMessage, "success");
  let finish!: (value: Awaited<ReturnType<typeof ordersApi.stockSale>>) => void;
  vi.mocked(ordersApi.stockSale).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={onClose} onCreated={onCreated} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledTimes(1));
  rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={onClose} onCreated={onCreated} />);
  await waitFor(() => expect(screen.getByText("acc-2")).toBeInTheDocument());
  expect(screen.getByRole("button", { name: /确认售出/ })).not.toHaveClass("ant-btn-loading");
  rerender(<RecoverySaleModal account={accounts[0] as Account} onClose={onClose} onCreated={onCreated} />);
  await screen.findByText("acc-1");
  expect(screen.getByRole("button", { name: /确认售出/ })).toHaveClass("ant-btn-loading");
  rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={onClose} onCreated={onCreated} />);
  await screen.findByText("acc-2");
  fireEvent.change(screen.getByLabelText("售出金额"), { target: { value: "200" } });
  await act(async () => finish({} as never));
  expect(success).toHaveBeenCalledWith("HS-2026-0001：账号已售出");
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText("售出金额")).toHaveValue("200");
  expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 1, source_order_id: 21 }));
});

it("上一单分期售出完成后提示原订单并保留新表单", async () => {
  const success = vi.spyOn(appMessage, "success");
  let finish!: (value: Awaited<ReturnType<typeof installmentsApi.stockSale>>) => void;
  vi.mocked(installmentsApi.stockSale).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const onClose = vi.fn();
  const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={onClose} onCreated={vi.fn()} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByText("分期付款"));
  await ui.clear(screen.getByLabelText("首付金额"));
  await ui.type(screen.getByLabelText("首付金额"), "50");
  await ui.clear(screen.getByLabelText("分期期数"));
  await ui.type(screen.getByLabelText("分期期数"), "3");
  await ui.clear(screen.getByLabelText("每期金额"));
  await ui.type(screen.getByLabelText("每期金额"), "150");
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(installmentsApi.stockSale).toHaveBeenCalledTimes(1));
  rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={onClose} onCreated={vi.fn()} />);
  await screen.findByText("acc-2");
  fireEvent.change(screen.getByLabelText("售出金额"), { target: { value: "200" } });
  await act(async () => finish({} as never));
  expect(success).toHaveBeenCalledWith("HS-2026-0001：分期售出已创建，账号已进入分期中");
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByLabelText("售出金额")).toHaveValue("200");
});

it("切换账号后旧资金账户加载失败不污染新表单", async () => {
  let rejectOld!: (reason: Error) => void;
  vi.mocked(poolsApi.list).mockReset()
    .mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject; }))
    .mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
  const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(1));
  rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={vi.fn()} onCreated={vi.fn()} />);
  await screen.findByText("acc-2");
  await act(async () => rejectOld(new Error("旧账户加载失败")));
  expect(screen.queryByText("旧账户加载失败")).not.toBeInTheDocument();
  await waitFor(() => expect(poolsApi.list).toHaveBeenCalledTimes(2));
  await ui.click(screen.getByLabelText("资金账户"));
  expect(await screen.findByText(/利润池/)).toBeInTheDocument();
});

it("切换账号后旧售出人员重查失败不污染新表单", async () => {
  const messageError = vi.spyOn(appMessage, "error").mockImplementation((() => undefined) as never);
  const fields = allFormFields();
  const template = fields.find((field) => field.order_type_code === "SALEREC")!;
  fields.push(...["operator_user_ids", "delivery_responsible_ids"].map((field_key, index) => ({
    ...template, id: 900 + index, field_key, field_type: "MULTI_SELECT", required: false, options: [],
  })));
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => fields.filter((field) => field.order_type_code === scope));
  let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
  vi.mocked(employeesApi.list).mockReset().mockResolvedValueOnce([]).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValue([]);
  const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(2));
  rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={vi.fn()} onCreated={vi.fn()} />);
  await screen.findByText("acc-2");
  await act(async () => finish([]));
  expect(screen.queryByText("售出操作人必填")).not.toBeInTheDocument();
  expect(messageError).toHaveBeenCalledWith("HS-2026-0001：售出操作人必填");
  expect(ordersApi.stockSale).not.toHaveBeenCalled();
});

it.each(["切换账号", "关闭弹窗"])("售出补查操作人期间%s不会提交旧订单", async (action) => {
  const fields = allFormFields();
  const template = fields.find((field) => field.order_type_code === "SALEREC")!;
  fields.push(...["operator_user_ids", "delivery_responsible_ids"].map((field_key, index) => ({
    ...template, id: 900 + index, field_key, field_type: "MULTI_SELECT", required: false, options: [],
  })));
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => fields.filter((field) => field.order_type_code === scope));
  let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
  vi.mocked(employeesApi.list).mockReset().mockResolvedValueOnce([])
    .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValue([]);
  const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(2));
  rerender(<RecoverySaleModal account={action === "切换账号" ? accounts[1] as Account : null} onClose={vi.fn()} onCreated={vi.fn()} />);
  await act(async () => finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]));
  expect(ordersApi.stockSale).not.toHaveBeenCalled();
});

it("售出等待操作人时字典刷新不改变已提交的其他平台", async () => {
  const fields = allFormFields();
  const template = fields.find((field) => field.order_type_code === "SALEREC")!;
  fields.push(...["operator_user_ids", "delivery_responsible_ids"].map((field_key, index) => ({ ...template, id: 900 + index, field_key, field_type: "MULTI_SELECT", required: false, options: [] })));
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => fields.filter((field) => field.order_type_code === scope));
  let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
  vi.mocked(employeesApi.list).mockReset().mockResolvedValueOnce([]).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
  await enterSaleAmount();
  await ui.click(screen.getByLabelText("资金账户"));
  await ui.click(await screen.findByText(/利润池/));
  await ui.click(screen.getByLabelText("交易平台"));
  await ui.click(await screen.findByText("其他", { selector: ".ant-select-item-option-content" }));
  await ui.type(await screen.findByLabelText("其他平台"), "星河平台");
  await createBuyer(ui, "买家A");
  await ui.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(2));
  let finishOptions!: (value: Awaited<ReturnType<typeof optionSetsApi.list>>) => void;
  const pendingOptions = new Promise<Awaited<ReturnType<typeof optionSetsApi.list>>>((resolve) => { finishOptions = resolve; });
  vi.mocked(optionSetsApi.list).mockReturnValue(pendingOptions);
  act(() => clearOptionSetsCache());
  await act(async () => finish([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]));
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledWith(21, expect.objectContaining({ customer_input: expect.objectContaining({ source: "微博" }), delivery_form_extra: expect.objectContaining({ intermediary_platform_other: "星河平台" }) }), expect.any(String)));
  await act(async () => { finishOptions({ items: [] }); await pendingOptions; });
});

it.each([RecoverySaleModal, PickupSaleModal, ConsignmentSaleModal])("切换售出账号后使用当前员工作为默认操作人", async (SaleModal) => {
  let finish!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
  vi.mocked(employeesApi.list).mockReset()
    .mockResolvedValueOnce([{ id: 1, username: "admin", display_name: "旧员工", is_active: true }] as never)
    .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const view = renderLight(<SaleModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  await waitFor(() => expect(screen.getByLabelText("售出操作人").closest(".ant-select")).toHaveTextContent("旧员工"));
  view.rerender(<SaleModal account={accounts[1]} onClose={() => undefined} onCreated={() => undefined} />);
  await act(async () => finish([{ id: 9, username: "admin", display_name: "现员工", is_active: true }] as never));
  await waitFor(() => expect(screen.getByLabelText("售出操作人").closest(".ant-select")).toHaveTextContent("现员工"));
});

it.each([RecoverySaleModal, PickupSaleModal, ConsignmentSaleModal])("已选售出操作人时无需等待人员重查，提交期间防止重复操作", async (SaleModal) => {
  vi.mocked(employeesApi.list).mockResolvedValueOnce([{ id: 2, username: "bob", display_name: "小红", is_active: true }]);
  const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<SaleModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  const amountLabel = SaleModal === ConsignmentSaleModal ? "利润" : "售出金额";
  await saleUi.type(await screen.findByLabelText(amountLabel), "350");
  await saleUi.click(screen.getByLabelText("资金账户"));
  await saleUi.click(await screen.findByText(/利润池/));
  await waitFor(() => expect(employeesApi.list).toHaveBeenCalledTimes(1));
  await saleUi.click(screen.getByLabelText("售出操作人"));
  await saleUi.click(await screen.findByText("小红", { selector: ".ant-select-item-option-content" }));
  await saleUi.click(screen.getByLabelText("交付操作人"));
  const employeeOptions = screen.getAllByText("小红", { selector: ".ant-select-item-option-content" });
  await saleUi.click(employeeOptions[employeeOptions.length - 1]);
  const listCallsBeforeSubmit = vi.mocked(employeesApi.list).mock.calls.length;
  vi.mocked(employeesApi.list).mockReturnValue(new Promise(() => {}));
  let finishSale!: (value: never) => void;
  const pendingSale = new Promise<never>((resolve) => { finishSale = resolve; });
  vi.mocked(ordersApi.stockSale).mockReturnValue(pendingSale);
  const form = screen.getByLabelText(amountLabel).closest("form")!;
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /确认售出/ })); });
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText(amountLabel)).toBeDisabled();
  expect(screen.getByLabelText("资金账户")).toBeDisabled();
  expect(screen.getByLabelText("交易平台")).toBeDisabled();
  await act(async () => { fireEvent.submit(form); });
  expect(employeesApi.list).toHaveBeenCalledTimes(listCallsBeforeSubmit);
  expect(screen.getByRole("button", { name: /确认售出/ })).toHaveClass("ant-btn-loading");
  expect(ordersApi.stockSale).toHaveBeenCalledTimes(1);
  await act(async () => { finishSale({} as never); await pendingSale; });
});

it("不填写客户时仍可售出", async () => {
  const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<RecoverySaleModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  await saleUi.type(await screen.findByLabelText("售出金额"), "350");
  await saleUi.click(screen.getByLabelText("交易平台"));
  await saleUi.click(await screen.findByText("盼之", { selector: ".ant-select-item-option-content" }));
  await saleUi.click(screen.getByLabelText("资金账户"));
  await saleUi.click(await screen.findByText(/利润池/));
  await saleUi.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledWith(21, expect.objectContaining({
    amount: "350", delivery_form_extra: expect.objectContaining({ intermediary_platform: "盼之", intermediary_platform_other: null }),
  }), expect.any(String)));
  expect(customersApi.create).not.toHaveBeenCalled();
});

it("填写客户时无需预先加载完整客户名单", async () => {
  const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<RecoverySaleModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
  await screen.findByText("买家信息");
  await chooseBuyer(saleUi);
  await saleUi.type(screen.getByLabelText("售出金额"), "350");
  await saleUi.click(screen.getByLabelText("资金账户"));
  await saleUi.click(await screen.findByText(/利润池/));
  await saleUi.click(screen.getByRole("button", { name: /确认售出/ }));
  await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledWith(21, expect.objectContaining({ customer_input: expect.objectContaining({ display_name: "买家A", role: "BUYER" }) }), expect.any(String)));
  expect(customersApi.page).not.toHaveBeenCalled();
});

it("没有客户建档权限的员工售出时不能新建客户", async () => {
  renderLight(<RecoverySaleModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "employee" });
  await ui.type(await screen.findByLabelText("客户"), "新买家");
  expect(screen.queryByRole("button", { name: "新建客户：新买家" })).not.toBeInTheDocument();
});

it("售出时把新买家关联到来源单而非新建订单", async () => {
  const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
  resolveMock(vi.mocked(customersApi.page), { items: [], total: 0, limit: 500, offset: 0 });
  resolveMock(vi.mocked(customersApi.create), {
    customer: { id: 8, customer_no: "C0008", display_name: "新买家", status: "ACTIVE" },
    duplicate_candidates: [],
  });
  renderLight(<RecoverySaleModal account={accounts[0]} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });

  expect(await screen.findByText("买家信息")).toBeInTheDocument();
  expect(screen.getByText("资金明细")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /增加支出/ })).not.toBeInTheDocument();
  await createBuyer(saleUi, "新买家");
  await saleUi.type(screen.getByLabelText("售出金额"), "350");
  await saleUi.click(screen.getByLabelText("资金账户"));
  await saleUi.click(await screen.findByText(/利润池/));
  fireEvent.click(screen.getByRole("button", { name: /确认售出/ }));

  await waitFor(() => expect(vi.mocked(ordersApi.stockSale)).toHaveBeenCalledWith(21, expect.objectContaining({
    customer_input: expect.objectContaining({ display_name: "新买家", role: "BUYER" }),
    amount: "350", pool_id: 3, operator_user_ids: [1],
  }), expect.any(String)));
  expect(vi.mocked(ordersApi.create)).not.toHaveBeenCalled();
  expect(vi.mocked(customersApi.create)).not.toHaveBeenCalled();
  expect(vi.mocked(ordersApi.postEvent)).not.toHaveBeenCalled();
});

it("库存售出：成功后立即从库存列表移除账号，即使列表重拉暂时返回旧快照", async () => {
  const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<InventoryPanel />, { user: "admin" });

  expect(await screen.findByText("acc-1")).toBeInTheDocument();
  await saleUi.click(within(screen.getByText("acc-1").closest("tr")!).getByRole("button", { name: "售出" }));
  await chooseBuyer(saleUi);
  await saleUi.type(screen.getByLabelText("售出金额"), "350");
  await saleUi.click(screen.getByLabelText("资金账户"));
  await saleUi.click(await screen.findByText(/利润池/));
  await saleUi.click(screen.getByRole("button", { name: /确认售出/ }));

  await waitFor(() => expect(vi.mocked(ordersApi.stockSale)).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByText("acc-1")).not.toBeInTheDocument());
});

describe("库存售出三表单分支", () => {
  it("代挂账号售出：全款收佣金入账、售出金额仅记录、不提供分期并挂寄售方", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
      ...allFormFields().filter((field) => field.order_type_code === scope),
      ...(scope === "SALEDG" ? [{ id: 9001, order_type_code: scope, field_key: "sale_receipt", label: "售出凭据", field_type: "TEXT", options: [], required: true, is_active: true, sort_order: 99, locked: false, is_custom: true, section: "FINANCE", note: null },
        { id: 9002, order_type_code: scope, field_key: "optional_number", label: "售出附加数字", field_type: "NUMBER", required: false, is_active: true, sort_order: 100, locked: false, is_custom: true, section: "BUSINESS" }] : []),
    ] as never);
    const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValueOnce(inventoryLedgerResponse([{
      account: { ...accounts[0], id: 5, source_order_id: 21, game_account: "acc-5", inventory_type: "CONSIGNMENT" },
      order: { id: 21, order_no: "DG-2026-0001", order_type: "DG", trade_date: "2026-10-01", account_id: 5, account_status: "WAITING", status: "ACTIVE" },
    }], { type_counts: { CONSIGNMENT: 1 }, stats: { account_count: 1, in_transit_cost: "50.00", over_7d_count: 0, over_30d_count: 0 } }) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-5");
    fireEvent.click(screen.getByRole("button", { name: /售出/ }));
    expect(await screen.findByText("售出代挂账号")).toBeInTheDocument();
    expect(screen.getByLabelText("利润")).toBeInTheDocument();
    expect(screen.getByLabelText("售出金额（仅记录）")).toBeInTheDocument();
    expect(screen.queryByText("付款方式")).toBeNull();
    expect(screen.queryByText("分期付款")).toBeNull();
    await chooseBuyer(saleUi);
    await saleUi.type(screen.getByPlaceholderText("请输入利润（代挂佣金）"), "200");
    await saleUi.type(screen.getByPlaceholderText("代挂无买入价，此处仅作记录，不计入利润"), "1000");
    await saleUi.type(await screen.findByLabelText("售出凭据"), "全款凭据");
    await saleUi.type(screen.getByLabelText("售出附加数字"), "17");
    await saleUi.clear(screen.getByLabelText("售出附加数字"));
    await saleUi.click(screen.getByLabelText("资金账户"));
    await saleUi.click(await screen.findByText(/利润池/));
    await saleUi.click(screen.getByRole("button", { name: /确认售出/ }));
    await waitFor(() => expect(vi.mocked(ordersApi.stockSale)).toHaveBeenCalled());
    expect(vi.mocked(ordersApi.create)).not.toHaveBeenCalled();
    expect(vi.mocked(ordersApi.stockSale)).toHaveBeenCalledWith(21, expect.objectContaining({
      amount: "200", pool_id: 3, sale_amount: "1000", form_extra: { sale_receipt: "全款凭据" }, customer_input: expect.objectContaining({ display_name: "买家A", role: "CONSIGNOR" }),
    }), expect.any(String));
  });

  it("代挂售出复用买号交付信息块，交付操作人提交落库到来源单", async () => {
    const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValueOnce(inventoryLedgerResponse([{
      account: { ...accounts[0], id: 5, source_order_id: 21, game_account: "acc-5", inventory_type: "CONSIGNMENT" },
      order: { id: 21, order_no: "DG-2026-0001", order_type: "DG", trade_date: "2026-10-01", account_id: 5, account_status: "WAITING", status: "ACTIVE" },
    }], { type_counts: { CONSIGNMENT: 1 }, stats: { account_count: 1, in_transit_cost: "50.00", over_7d_count: 0, over_30d_count: 0 } }) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("acc-5");
    fireEvent.click(screen.getByRole("button", { name: /售出/ }));
    expect(await screen.findByText("售出代挂账号")).toBeInTheDocument();
    expect(screen.getByText("交付操作人")).toBeInTheDocument();
    expect(screen.getByText("交易平台")).toBeInTheDocument();
    expect(screen.getByText("中介类型")).toBeInTheDocument();
    expect(screen.queryByText("包赔类型")).not.toBeInTheDocument();
    await saleUi.click(screen.getByLabelText("中介类型"));
    await saleUi.click(await screen.findByText("包赔", { selector: ".ant-select-item-option-content" }));
    const compensation = await screen.findByLabelText("包赔类型");
    expect(compensation).toHaveAttribute("aria-required", "true");
    await saleUi.click(compensation);
    await saleUi.click(await screen.findByText("首保", { selector: ".ant-select-item-option-content" }));
    await saleUi.click(screen.getByLabelText("中介类型"));
    await saleUi.click(await screen.findByText("普中", { selector: ".ant-select-item-option-content" }));
    expect(screen.queryByLabelText("包赔类型")).toBeNull();
    await waitFor(() => expect(screen.getByLabelText("交付操作人").closest(".ant-select")).toHaveTextContent("管理员"));
    await saleUi.click(screen.getByLabelText("交易平台"));
    await saleUi.click(await screen.findByText("其他", { selector: ".ant-select-item-option-content" }));
    await saleUi.type(await screen.findByLabelText("其他平台"), "星河平台");
    await chooseBuyer(saleUi);
    await saleUi.type(screen.getByPlaceholderText("请输入利润（代挂佣金）"), "200");
    await saleUi.click(screen.getByLabelText("资金账户"));
    await saleUi.click(await screen.findByText(/利润池/));
    await saleUi.click(screen.getByRole("button", { name: /确认售出/ }));
    await waitFor(() => expect(vi.mocked(ordersApi.stockSale)).toHaveBeenCalledWith(21, expect.objectContaining({
      delivery_form_extra: expect.objectContaining({ delivery_responsible_ids: [1], intermediary_platform: "其他", intermediary_platform_other: "星河平台" }),
    }), expect.any(String)));
  });

  function mockSaleMobileViewport() {
    const media = window.matchMedia("(max-width: 640px)");
    return vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
  }

  it("手机提号售出默认展开四张卡，分期计划独立折叠并保留首付", async () => {
    const viewport = mockSaleMobileViewport();
    try {
      renderLight(<PickupSaleModal account={{ ...accounts[0], inventory_type: "PICKUP" }} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      const toggle = (name: string) => screen.getByRole("button", { name });
      await screen.findByLabelText("售出金额");
      for (const title of ["账号摘要", "买家信息", "交付信息", "资金明细"]) {
        expect(toggle(title)).toHaveAttribute("aria-expanded", "true");
      }
      await ui.click(screen.getByText("分期付款"));
      fireEvent.change(screen.getByLabelText("首付金额"), { target: { value: "300" } });
      fireEvent.change(screen.getByLabelText("分期期数"), { target: { value: "3" } });
      await ui.click(toggle("资金明细"));
      expect(screen.queryByLabelText("第 1 期到期日")).toBeNull();
      for (const period of [2, 3]) {
        const date = screen.getByLabelText(`第 ${period} 期到期日`);
        expect(date).toBeVisible();
        const [row, column] = date.getAttribute("aria-labelledby")!.split(" ");
        expect(document.getElementById(row)).toHaveTextContent(`第 ${period} 期`);
        expect(document.getElementById(column)).toHaveTextContent("到期日");
        expect(date).toHaveAccessibleName(`第 ${period} 期 到期日`);
      }
      expect(screen.queryByLabelText("第 4 期到期日")).toBeNull();
      await ui.click(toggle("分期计划"));
      expect(screen.getByLabelText("第 2 期到期日")).not.toBeVisible();
      await ui.click(toggle("资金明细"));
      expect(screen.getByLabelText("首付金额")).toHaveValue("300.00");
      await ui.click(screen.getByText("全款"));
      expect(screen.queryByRole("button", { name: "分期计划" })).toBeNull();
    } finally {
      viewport.mockRestore();
    }
  });

  it("手机代挂售出展开委托方和佣金信息，仅收取佣金并保留实际售出金额", async () => {
    const viewport = mockSaleMobileViewport();
    try {
      renderLight(<ConsignmentSaleModal account={{ ...accounts[0], inventory_type: "CONSIGNMENT" }} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      await screen.findByLabelText("利润");
      for (const name of ["账号摘要", "委托方信息", "交付信息", "资金明细"]) {
        expect(screen.getByRole("button", { name })).toHaveAttribute("aria-expanded", "true");
      }
      expect(screen.queryByText("分期付款")).toBeNull();
      expect(screen.getByText("仅佣金入账")).toBeVisible();
      await chooseBuyer(ui, /买家A\s*C0007/);
      fireEvent.change(screen.getByLabelText("售出金额（仅记录）"), { target: { value: "1500" } });
      fireEvent.change(screen.getByLabelText("利润"), { target: { value: "120" } });
      expect(screen.getByLabelText("售出金额（仅记录）")).toHaveValue("1,500.00");
      await ui.click(screen.getByLabelText("资金账户"));
      await ui.click(await screen.findByText(/利润池/));
      await ui.click(screen.getByRole("button", { name: /确认售出/ }));
      await waitFor(() => expect(ordersApi.stockSale).toHaveBeenCalledWith(21, expect.objectContaining({
        amount: "120", sale_amount: "1500", customer_input: expect.objectContaining({ role: "CONSIGNOR" }),
      }), expect.any(String)));
      expect(installmentsApi.stockSale).not.toHaveBeenCalled();
    } finally {
      viewport.mockRestore();
    }
  });

  it.each(["PC", "H5"])("%s 自动试算不重复请求，提交复用最新计划并限制期数", async (device) => {
    const viewport = device === "H5" ? mockSaleMobileViewport() : undefined;
    try {
      const preview = vi.mocked(installmentsApi.previewSalePlan).mockReset().mockImplementation(async ({ periods, per_period }) => ({
        principal: "120.00", down_payment: "0.00", service_fee: "0.00", periods, base_amount: "120.00",
        total_schedule_amount: "120.00", per_period_service_fee: "0.00", per_period_matches: true,
        per_period: per_period ?? (periods === 1 ? "120.00" : "60.00"), last_period: "60.00",
      }));
      vi.mocked(installmentsApi.stockSale).mockResolvedValue({} as never);
      renderLight(<RecoverySaleModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "120" } });
      await ui.click(screen.getByText("分期付款"));
      const count = screen.getByLabelText("分期期数");
      await waitFor(() => expect(screen.getByLabelText("每期金额")).toHaveValue("120.00"));
      fireEvent.change(count, { target: { value: "121" } });
      expect(screen.queryByLabelText("第 121 期到期日")).toBeNull();
      // 模拟试算响应落在用户聚焦后、第一次键入前，不能抢先填入金额。
      let release!: () => void;
      const delayed = new Promise<void>(resolve => { release = resolve; });
      const calculate = preview.getMockImplementation()!;
      preview.mockImplementationOnce(async input => {
        await delayed;
        return calculate(input);
      });
      fireEvent.change(count, { target: { value: "2" } });
      const amount = screen.getByLabelText("每期金额");
      fireEvent.focus(amount);
      await act(async () => { release(); await delayed; });
      await waitFor(() => expect(screen.getByLabelText("每期服务费")).toHaveValue("0.00"));
      expect(amount).toHaveValue("");
      fireEvent.blur(amount);
      await waitFor(() => expect(amount).toHaveValue("60.00"));
      const fee = screen.getByLabelText("每期服务费");
      fireEvent.change(fee, { target: { value: "9" } });
      fireEvent.change(fee, { target: { value: "" } });
      expect(fee).toHaveValue("");
      fireEvent.blur(fee);
      await waitFor(() => expect(fee).toHaveValue("0.00"));
      await ui.click(screen.getByRole("button", { name: /确认售出/ }));
      await waitFor(() => expect(installmentsApi.stockSale).toHaveBeenCalledWith(
        expect.objectContaining({ periods: 2, per_period: "60.00" }), expect.any(String)));
      expect(preview).toHaveBeenCalledTimes(2);
    } finally {
      viewport?.mockRestore();
    }
  });

  it.each(["PC", "H5"])("%s 分期手填金额和服务费仍须通过最新试算才能售出", async device => {
    const viewport = device === "H5" ? mockSaleMobileViewport() : undefined;
    try {
      let finish!: (value: Awaited<ReturnType<typeof installmentsApi.previewSalePlan>>) => void;
      const preview = vi.mocked(installmentsApi.previewSalePlan).mockReset()
        .mockImplementation(() => new Promise(resolve => { finish = resolve; }));
      vi.mocked(installmentsApi.stockSale).mockResolvedValue({} as never);
      renderLight(<RecoverySaleModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "120" } });
      await ui.click(screen.getByText("分期付款"));
      fireEvent.change(screen.getByLabelText("分期期数"), { target: { value: "2" } });
      fireEvent.change(screen.getByLabelText("每期服务费"), { target: { value: "0" } });
      fireEvent.change(screen.getByLabelText("每期金额"), { target: { value: "40" } });
      expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ periods: 2, per_period: "40" }));
      const calls = preview.mock.calls.length;
      await ui.click(screen.getByRole("button", { name: /确认售出/ }));
      expect(installmentsApi.stockSale).not.toHaveBeenCalled();
      await act(async () => finish({
        principal: "120.00", down_payment: "0.00", service_fee: "0.00", periods: 2, base_amount: "120.00",
        total_schedule_amount: "120.00", per_period_service_fee: "0.00", per_period_matches: false,
        per_period: "40.00", last_period: "80.00",
      }));
      expect(await screen.findByText("每期金额与分期总额不匹配")).toBeVisible();
      expect(screen.queryByText("¥80.00")).toBeNull();
      expect(preview).toHaveBeenCalledTimes(calls);
      expect(installmentsApi.stockSale).not.toHaveBeenCalled();
      preview.mockImplementation(async ({ per_period }) => ({
        principal: "120.00", down_payment: "0.00", service_fee: "0.00", periods: 2, base_amount: "120.00",
        total_schedule_amount: "120.00", per_period_service_fee: "0.00", per_period_matches: true,
        per_period: per_period ?? "60.00", last_period: "55.00",
      }));
      const amount = screen.getByLabelText("每期金额");
      await ui.clear(amount);
      await ui.type(amount, "65");
      expect(amount).toHaveValue("65");
      await ui.click(screen.getByRole("button", { name: /确认售出/ }));
      await waitFor(() => expect(installmentsApi.stockSale).toHaveBeenCalledWith(
        expect.objectContaining({ per_period: "65.00", per_period_service_fee: "0.00" }), expect.any(String)));
    } finally {
      viewport?.mockRestore();
    }
  });

  it("手机回收售出分卡保留草稿，改期数重新试算并显示末期应收", async () => {
    const viewport = mockSaleMobileViewport();
    try {
      const preview = vi.mocked(installmentsApi.previewSalePlan).mockImplementation(async ({ periods, per_period }) => ({
        principal: "1500.01", down_payment: "0.00", service_fee: "0.00", periods,
        base_amount: "1500.01", total_schedule_amount: "1500.01", per_period_service_fee: "0.00",
        per_period: per_period ?? (periods === 1 ? "1500.01" : "500.01"),
        last_period: periods === 1 ? "1500.01" : "499.99", per_period_matches: true,
      }));
      renderLight(<RecoverySaleModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      const toggle = (name: string) => screen.getByRole("button", { name });
      const amount = await screen.findByLabelText("售出金额");
      for (const title of ["账号摘要", "买家信息", "交付信息", "资金明细"]) {
        expect(toggle(title)).toHaveAttribute("aria-expanded", "true");
      }
      expect(screen.queryByRole("button", { name: "分期计划" })).toBeNull();
      fireEvent.change(amount, { target: { value: "1500.01" } });
      await ui.click(screen.getByText("分期付款"));
      expect(toggle("分期计划")).toHaveAttribute("aria-expanded", "true");
      await waitFor(() => expect(screen.getByLabelText("每期金额")).toHaveValue("1,500.01"));
      fireEvent.change(screen.getByLabelText("分期期数"), { target: { value: "3" } });
      await waitFor(() => expect(screen.getByLabelText("每期金额")).toHaveValue("500.01"));
      expect(await screen.findByText("¥499.99")).toBeVisible();
      const date = screen.getByLabelText("第 3 期到期日");
      await ui.click(toggle("分期计划"));
      expect(date).not.toBeVisible();
      expect(amount).toHaveValue("1,500.01");
      await ui.click(toggle("分期计划"));
      expect(date).toBeVisible();
      fireEvent.change(screen.getByLabelText("每期金额"), { target: { value: "501" } });
      await waitFor(() => expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ per_period: "501" })));
    } finally {
      viewport.mockRestore();
    }
  });

  it("分期售出金额字段拒绝超过两位小数", async () => {
    vi.mocked(installmentsApi.previewSalePlan).mockReturnValue(new Promise(() => {}));
    renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "1.234" } });
    await ui.click(screen.getByText("分期付款"));
    for (const label of ["首付金额", "服务费总额", "每期服务费", "每期金额"]) {
      fireEvent.change(await screen.findByLabelText(label), { target: { value: "1.234" } });
    }
    await ui.click(screen.getByRole("button", { name: /确认售出/ }));
    for (const label of ["售出金额", "首付金额", "服务费总额", "每期服务费", "每期金额"]) {
      expect(await screen.findByText(`${label}必须是数字，最多两位小数`)).toBeInTheDocument();
    }
    expect(installmentsApi.stockSale).not.toHaveBeenCalled();
  });

  it("代挂售出金额和利润拒绝超过两位小数", async () => {
    renderLight(<ConsignmentSaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额（仅记录）"), { target: { value: "1.234" } });
    fireEvent.change(screen.getByLabelText("利润"), { target: { value: "1.234" } });
    await ui.click(screen.getByRole("button", { name: /确认售出/ }));
    expect(await screen.findByText("售出金额（仅记录）必须是数字，最多两位小数")).toBeInTheDocument();
    expect(await screen.findByText("利润必须是数字，最多两位小数")).toBeInTheDocument();
    expect(ordersApi.stockSale).not.toHaveBeenCalled();
  });

  it("分期首付超过大额售出金额一分时提示并阻止提交", async () => {
    vi.mocked(installmentsApi.previewSalePlan).mockReturnValue(new Promise(() => {}));
    renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "9999999999999999.98" } });
    await ui.click(screen.getByText("分期付款"));
    fireEvent.change(await screen.findByLabelText("首付金额"), { target: { value: "9999999999999999.99" } });
    await ui.click(screen.getByRole("button", { name: /确认售出/ }));
    expect(await screen.findByText("首付不能为负数或超过售出金额")).toBeInTheDocument();
    expect(installmentsApi.stockSale).not.toHaveBeenCalled();
  });

  it("分期预览回填大额金额并保留用户修改的分位", async () => {
    const preview = { per_period: "9999999999999999.98", per_period_service_fee: "9999999999999999.98" } as never;
    vi.mocked(installmentsApi.previewSalePlan).mockReturnValue(new Promise(() => {})).mockResolvedValueOnce(preview);
    renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "100" } });
    await ui.click(screen.getByText("分期付款"));
    const perPeriod = await screen.findByLabelText("每期金额");
    const fee = screen.getByLabelText("每期服务费");
    await waitFor(() => expect(perPeriod).toHaveValue("9999999999999999.98"));
    expect(fee).toHaveValue("9999999999999999.98");
    const calls = vi.mocked(installmentsApi.previewSalePlan).mock.calls.length;
    vi.mocked(installmentsApi.previewSalePlan).mockResolvedValueOnce(preview);
    fireEvent.change(perPeriod, { target: { value: "9999999999999999.99" } });
    await waitFor(() => expect(installmentsApi.previewSalePlan).toHaveBeenCalledTimes(calls + 1));
    await waitFor(() => expect(perPeriod).toHaveValue("9999999999999999.99"));
  });

  it("分期金额变更后等待新预览时不显示旧的最后一期金额", async () => {
    const preview = { per_period: "50.00", per_period_service_fee: "0.00", last_period: "49.99" } as never;
    vi.mocked(installmentsApi.previewSalePlan).mockReset().mockResolvedValue(preview);
    renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "100" } });
    await ui.click(screen.getByText("分期付款"));
    await waitFor(() => expect(screen.getByText("最后一期：49.99 元")).toBeInTheDocument());
    vi.mocked(installmentsApi.previewSalePlan).mockReturnValue(new Promise(() => {}));
    fireEvent.change(screen.getByLabelText("售出金额"), { target: { value: "120" } });
    await waitFor(() => expect(screen.queryByText("最后一期：49.99 元")).not.toBeInTheDocument());
    expect(screen.getByLabelText("每期金额")).toHaveValue("");
  });

  it.each(["PC", "H5"])("%s 分期售出总应收为零时在弹窗拦截", async (device) => {
    const viewport = device === "H5" ? mockSaleMobileViewport() : undefined;
    try {
      vi.mocked(installmentsApi.previewSalePlan).mockReturnValue(new Promise(() => {}));
      renderLight(<RecoverySaleModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
      fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "0" } });
      await ui.click(screen.getByText("分期付款"));
      fireEvent.change(screen.getByLabelText("每期金额"), { target: { value: "0" } });
      await ui.click(screen.getByRole("button", { name: /确认售出/ }));
      expect(await screen.findByText("分期总应收必须大于 0")).toBeVisible();
      expect(installmentsApi.stockSale).not.toHaveBeenCalled();
    } finally {
      viewport?.mockRestore();
    }
  });

  it("逐期核对分期售出草稿日期，允许零首付零服务费和售出当天到期", () => {
    const due = { due_on: dayjs("2025-02-03") };
    const values = { amount: "100", down_payment: "0", service_fee: "0", installment_schedule: [due] };
    const validateSchedule = (draft: Record<string, unknown>, day: string) =>
      installmentSaleError(draft, day, saleSchedule(draft, day));
    expect(validateSchedule(values, "2025-02-03")).toBeUndefined();
    expect(validateSchedule(values, "2999-01-01")).toBe("分期售出日期不能晚于今天");
    expect(validateSchedule({ ...values, installment_schedule: [due, { due_on: dayjs("2025-02-02") }] }, "2025-02-03"))
      .toBe("第 2 期到期日不能早于售出日期");
  });

  it("分期服务费计算失败时显示错误且不登记售出", async () => {
    vi.mocked(installmentsApi.previewSalePlan).mockReset().mockRejectedValue(new Error("服务费计算失败"));
    renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "200" } });
    await ui.click(screen.getByText("分期付款"));
    fireEvent.change(screen.getByLabelText("服务费总额"), { target: { value: "20" } });
    fireEvent.change(screen.getByLabelText("每期金额"), { target: { value: "220" } });
    await ui.click(screen.getByRole("button", { name: /确认售出/ }));
    expect(await screen.findByText("服务费计算失败")).toBeInTheDocument();
    expect(installmentsApi.stockSale).not.toHaveBeenCalled();
  });

  it("分期试算立即发起，修改期数后旧响应不能覆盖新计划", async () => {
    let finish!: (value: never) => void;
    const preview = vi.mocked(installmentsApi.previewSalePlan).mockReset()
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue({ per_period: "60.00", per_period_service_fee: "0.00", last_period: "60.00" } as never);
    renderLight(<RecoverySaleModal account={accounts[0]} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "120" } });
    await ui.click(screen.getByText("分期付款"));
    expect(preview).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("分期期数"), { target: { value: "2" } });
    const fee = screen.getByLabelText("每期服务费");
    fireEvent.change(fee, { target: { value: "5" } });
    fireEvent.change(fee, { target: { value: "" } });
    expect(preview).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.getByLabelText("每期金额")).toHaveValue("60.00"));
    expect(fee).toHaveValue("");
    fireEvent.blur(fee);
    expect(fee).toHaveValue("0.00");
    await act(async () => finish({ per_period: "120.00", per_period_service_fee: "0.00", last_period: "120.00" } as never));
    expect(screen.getByLabelText("每期金额")).toHaveValue("60.00");
  });

  it("切换账号后不应用旧账号的分期预览", async () => {
    let resolvePreview!: (value: never) => void;
    vi.mocked(installmentsApi.previewSalePlan).mockReset().mockReturnValue(new Promise((resolve) => { resolvePreview = resolve; }));
    const { rerender } = renderLight(<RecoverySaleModal account={accounts[0] as Account} onClose={vi.fn()} onCreated={vi.fn()} />, { user: "admin" });
    fireEvent.change(await screen.findByLabelText("售出金额"), { target: { value: "100" } });
    await ui.click(screen.getByText("分期付款"));
    await waitFor(() => expect(installmentsApi.previewSalePlan).toHaveBeenCalled());
    rerender(<RecoverySaleModal account={accounts[1] as Account} onClose={vi.fn()} onCreated={vi.fn()} />);
    await ui.click(await screen.findByText("分期付款"));
    expect(screen.getByLabelText("售出金额")).toHaveValue("");
    await act(async () => resolvePreview({ per_period: "50.00", per_period_service_fee: "0.00", last_period: "49.99" } as never));
    expect(screen.queryByText("最后一期：49.99 元")).not.toBeInTheDocument();
    expect(screen.getByLabelText("每期金额")).not.toHaveValue("50.00");
  });

  it("提号库存售出可选择分期出售，确立时收首付", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
      ...allFormFields().filter((field) => field.order_type_code === scope),
      ...(scope === "SALETH" ? [{ id: 9002, order_type_code: scope, field_key: "sale_receipt", label: "售出凭据", field_type: "TEXT", options: [], required: true, is_active: true, sort_order: 99, locked: false, is_custom: true, note: null }] : []),
    ] as never);
    const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(stocksApi.inventoryLedger).mockResolvedValueOnce(inventoryLedgerResponse([{
      account: { ...accounts[0], id: 6, source_order_id: 21, game_account: "pickup-acc", inventory_type: "PICKUP", cost_amount: "0.00" },
      order: { id: 21, order_no: "TH-2026-0001", order_type: "TH", trade_date: "2026-10-01", account_id: 6, account_status: "WAITING", status: "ACTIVE" },
    }], { type_counts: { PICKUP: 1 }, stats: { account_count: 1, in_transit_cost: "0.00", over_7d_count: 0, over_30d_count: 0 } }) as never);
    renderLight(<InventoryPanel />, { user: "admin" });
    await screen.findByText("pickup-acc");
    fireEvent.click(screen.getByRole("button", { name: /售出/ }));
    expect(await screen.findByText("售出提号账号")).toBeInTheDocument();
    await saleUi.click(screen.getByLabelText("交易平台"));
    await saleUi.click(await screen.findByText("其他", { selector: ".ant-select-item-option-content" }));
    await saleUi.type(await screen.findByLabelText("其他平台"), "分期平台");
    await chooseBuyer(saleUi);
    await saleUi.type(screen.getByPlaceholderText("请输入金额"), "1200");
    await saleUi.click(await screen.findByText("分期付款"));
    await saleUi.clear(screen.getByLabelText("首付金额"));
    await saleUi.type(screen.getByLabelText("首付金额"), "300");
    await saleUi.click(screen.getByLabelText("资金账户"));
    await saleUi.click(await screen.findByText(/利润池/));
    await saleUi.clear(screen.getByLabelText("分期期数"));
    await saleUi.type(screen.getByLabelText("分期期数"), "3");
    await saleUi.clear(screen.getByLabelText("每期金额"));
    await saleUi.type(screen.getByLabelText("每期金额"), "600");
    await saleUi.clear(screen.getByLabelText("每期服务费"));
    await saleUi.type(screen.getByLabelText("每期服务费"), "13");
    await saleUi.type(await screen.findByLabelText("售出凭据"), "分期凭据");
    expect(screen.queryByLabelText("第 1 期到期日")).toBeNull();
    expect(screen.getByLabelText("第 3 期到期日")).toBeInTheDocument();
    expect(screen.getByLabelText("第 2 期到期日")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /确认售出/ }));

    await waitFor(() => expect(vi.mocked(installmentsApi.stockSale)).toHaveBeenCalledWith(expect.objectContaining({
      periods: 2, schedule: [expect.objectContaining({ period_no: 1 }), expect.objectContaining({ period_no: 2 })],
      order_id: 21, principal: "1200.00", down_payment: "300.00", per_period_service_fee: "13.00", pool_id: 3, operator_user_ids: [1], form_extra: { sale_receipt: "分期凭据" },
      delivery_form_extra: expect.objectContaining({ intermediary_platform: "其他", intermediary_platform_other: "分期平台" }),
    }), expect.any(String)));
    expect(vi.mocked(ordersApi.create)).not.toHaveBeenCalled();
    expect(vi.mocked(ordersApi.postEvent)).not.toHaveBeenCalled();
    expect(vi.mocked(installmentsApi.pay)).not.toHaveBeenCalled();
  });

  it("分期出售只对回收与提号开放，代挂仅全款", async () => {
    const cases = [
      [RecoverySaleModal, accounts[0], "买家信息", true],
      [PickupSaleModal, { ...accounts[0], inventory_type: "PICKUP" }, "买家信息", true],
      [ConsignmentSaleModal, { ...accounts[0], inventory_type: "CONSIGNMENT" }, "委托方信息", false],
    ] as const;
    const deliveryLabels = ["换绑手机号", "手机号绑定人", "交易平台", "中介类型", "交付操作人", "售出操作人"];
    for (const [Modal, account, buyerSection, supportsInstallment] of cases) {
      const { unmount } = renderLight(<Modal account={account} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
      await screen.findByText(buyerSection);
      expect(await screen.findByText("交付信息")).toBeInTheDocument();
      for (const label of deliveryLabels) expect(screen.getByText(label)).toBeInTheDocument();
      if (supportsInstallment) expect(screen.getByText("付款方式")).toBeInTheDocument();
      else expect(screen.queryByText("付款方式")).toBeNull();
      unmount();
    }
  });

  it("库存售出回填手机号时保留手工修改，缺少来源订单时禁用确认", async () => {
    const account = { ...accounts[0], source_order_id: null, bound_phone: "13800000001" };
    const modal = (target: Account) => <RecoverySaleModal account={target} onClose={vi.fn()} onCreated={vi.fn()} />;
    const { rerender } = renderLight(modal(account), { user: "admin" });
    expect(await screen.findByText("该库存账号未关联到入库订单，无法登记售出")).toBeVisible();
    expect(screen.getByRole("button", { name: "确认售出" })).toBeDisabled();
    const phone = await screen.findByLabelText("换绑手机号");
    rerender(modal({ ...account, bound_phone: "13800000002" }));
    await waitFor(() => expect(phone).toHaveValue("13800000002"));
    fireEvent.change(phone, { target: { value: "" } });
    rerender(modal({ ...account, bound_phone: "13800000003" }));
    expect(phone).toHaveValue("");
    rerender(modal({ ...account, id: account.id + 1, source_order_id: 21 }));
    await waitFor(() => expect(screen.getByLabelText("换绑手机号")).toHaveValue(account.bound_phone));
    expect(screen.getByRole("button", { name: "确认售出" })).toBeEnabled();
  });

  it("三类售出各取独立作用域配置，互不共用", async () => {
    const cases = [
      [RecoverySaleModal, accounts[0], "SALEREC"],
      [PickupSaleModal, { ...accounts[0], inventory_type: "PICKUP" }, "SALETH"],
      [ConsignmentSaleModal, { ...accounts[0], inventory_type: "CONSIGNMENT" }, "SALEDG"],
    ] as const;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
      ...allFormFields().filter((field) => field.order_type_code === scope),
      ...["proof_images", "business_proof_images"].map((field_key, i) => ({
        ...allFormFields()[0], id: 9100 + i, order_type_code: scope, field_key, label: i ? "业务凭证" : "支付凭证",
        is_custom: false, is_active: true, required: false, sort_order: 2150 + i,
      })),
    ]);
    for (const [Modal, account, scope] of cases) {
      vi.mocked(orderFormFieldsApi.list).mockClear();
      vi.mocked(orderFormFieldsApi.listSectionLabels).mockClear();
      const { unmount } = renderLight(<Modal account={account} onClose={() => undefined} onCreated={() => undefined} />, { user: "admin" });
      await waitFor(() => expect(orderFormFieldsApi.list).toHaveBeenCalledWith(scope, true));
      expect(vi.mocked(orderFormFieldsApi.list).mock.calls.every(([code]) => code === scope)).toBe(true);
      expect(orderFormFieldsApi.listSectionLabels).toHaveBeenCalledWith(scope);
      expect((await screen.findAllByText("支付凭证")).length).toBeGreaterThan(0);
      const heading = await screen.findByText("业务凭证", { selector: ".fund-proof-heading strong" });
      const businessProof = heading.closest(".purchase-proof") as HTMLElement;
      expect(businessProof).toBeVisible();
      expect(within(businessProof).getByText("上传图片或视频")).toBeVisible();
      expect(within(businessProof).queryByText(/最多 3 个文件/)).toBeNull();
      await ui.hover(within(businessProof).getByRole("button", { name: "凭证上传说明" }));
      expect(await screen.findByRole("tooltip")).toHaveTextContent("最多 3 个文件，支持 MP4、MOV、WebM，单个视频不超过 14 MB");
      if (scope === "SALEREC") {
        const file = new File(["image"], "收款.png", { type: "image/png" });
        const dialog = screen.getByRole("dialog");
        await ui.upload(dialog.querySelector('input[type="file"]') as HTMLInputElement, file);
        await screen.findByAltText("查看收款.png");
        await ui.click(screen.getByText("分期付款"));
        await ui.click(await screen.findByRole("button", { name: "保留当前方式" }));
        expect(screen.getByAltText("查看收款.png")).toBeVisible();
        expect(screen.getByRole("radio", { name: "全款" })).toBeChecked();
        await ui.click(screen.getByText("分期付款"));
        await ui.click(await screen.findByRole("button", { name: "确认切换" }));
        expect(screen.getByRole("radio", { name: "分期付款" })).toBeChecked();
        await ui.click(screen.getByText("全款"));
        expect(screen.queryByAltText("查看收款.png")).toBeNull();
      }
      unmount();
    }
  });

  it("P1/FE-042：已拉黑客户不能参与库存售出", async () => {
    vi.mocked(ordersApi.stockSale).mockRejectedValueOnce(new Error("客户已拉黑，不能作为售出买家"));
    vi.mocked(poolsApi.list).mockResolvedValue([{ id: 3, code: "HJ_PROFIT", name: "利润池", status: "ACTIVE" }] as never);
    vi.mocked(employeesApi.list).mockResolvedValueOnce([{ id: 1, username: "admin", display_name: "管理员", is_active: true }] as never);
    renderLight(
      <RecoverySaleModal
        account={{ id: 1, source_order_id: 21, source_order_no: "HS-2026-0001", game_account: "acc-1", status: "WAITING", inventory_type: "RECOVERY" } as never}
        onClose={() => undefined}
        onCreated={() => undefined}
      />,
      { user: "admin" },
    );
    const saleUi = userEvent.setup({ pointerEventsCheck: 0 });
    await screen.findByText("买家信息");
    await chooseBuyer(saleUi);
    await saleUi.type(screen.getByLabelText("售出金额"), "350");
    await saleUi.click(screen.getByLabelText("资金账户"));
    await saleUi.click(await screen.findByText(/利润池/));
    await saleUi.click(screen.getByRole("button", { name: /确认售出/ }));

    await waitFor(() => expect(screen.getByText(/客户已拉黑，不能作为售出买家/)).toBeInTheDocument());
    expect(ordersApi.postEvent).not.toHaveBeenCalled();
  });
});

});
