import { attachmentsApi } from "@/shared/api/attachments.api";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import * as client from "@/shared/api/client";
import { CreateBusinessModal } from "@/business/shared/order-create/CreateBusinessModal";
import { QuickAccess } from "@/workbench/quick-access/QuickAccess";
import { RecoveryAccountSection } from "@/business/shared/order-create/recovery/RecoveryAccountSection";
import { EvidenceImagesField } from "@/business/shared/forms/EvidenceImagesField";
import { Form } from "antd";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { orderTypesApi } from "@/shared/api/orders-api/order-types";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { poolsApi } from "@/shared/api/pools.api";
import { resolveMock, resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { allFormFields, seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { OPTION_SET_SEED, seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { clearOptionSetsCache, loadOptionSets } from "@/shared/lib/optionSets";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
});

/** 选中建单的主资金账户。 */
async function pickMainPool() {
  const placeholder = screen.getByText("请选择资金账户", { exact: true });
  await ui.click(placeholder.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText("主账户", { selector: ".ant-select-item-option-content" }));
}

async function pickGame(name = "王者荣耀") {
  const field = await screen.findByLabelText("游戏类型");
  await ui.click(field.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText(name, { selector: ".ant-select-item-option-content" }));
}

async function pickChannel() {
  const field = screen.getByLabelText("渠道／区服");
  await ui.click(field.closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText("安卓一区", { selector: ".ant-select-item-option-content" }));
}
// 自动 mock：所有导出（含嵌套 ordersApi / orderTypesApi / ...）均为 vi.fn()，
// 跨文件在 isolate:false 下复用同一份 mock 实例，配合 setup.ts 的 resetAllMocks
// 与各文件 beforeEach 重新设定返回值，避免闭包捕获的 vi.fn() 在共享模块图下串扰。
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  currentUser: vi.fn(),
}));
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

const types = [{ id: 1, code: "HS", name: "回收", is_active: true }];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(client.currentUser).mockRejectedValue(new Error("backend unavailable"));
  clearOptionSetsCache();
  seedOptionSets();
  seedOrderFormFields();
  resolveMock(vi.mocked(counterpartiesApi.options), [{ id: 8, counterparty_no: "G0008", display_name: "同行甲" }]);
  resolveMock(vi.mocked(counterpartiesApi.get), { id: 8, display_name: "同行甲", source: "微博", type: "PEER" });
  vi.mocked(orderTypesApi.list).mockResolvedValue(types);
  resolveMock(vi.mocked(poolsApi.list), [{ id: 1, name: "主账户", code: "MAIN", status: "ACTIVE" }]);
  vi.mocked(employeesApi.list).mockResolvedValue([
    { id: 1, username: "admin", display_name: "系统管理员", is_active: true },
    { id: 2, username: "operator", display_name: "业务员", is_active: true },
  ]);
  vi.mocked(gameTypesApi.list).mockResolvedValue([
    { id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true, is_default: true, channel_regions: [{ value: "channel_01", label: "安卓一区" }] },
    { id: 2, value: "game_02", name: "原神", sort_order: 20, is_active: true, is_default: false, channel_regions: [{ value: "channel_02", label: "安卓一区" }] },
  ]);
  resolveMock(vi.mocked(ordersApi.postEvent), { event: { id: 1 }, cashflow_no: "FLOW-0001" });
});

async function chooseSupplier() {
  resolveMock(vi.mocked(counterpartiesApi.options), [{ id: 8, counterparty_no: "G0008", display_name: "同行甲" }]);
  resolveMock(vi.mocked(counterpartiesApi.get), { id: 8, display_name: "同行甲", source: "微博", type: "PEER" });
  await ui.click(screen.getByLabelText("合作方"));
  await ui.click(await screen.findByRole("option", { name: /G0008/ }));
  await waitFor(() => expect(counterpartiesApi.get).toHaveBeenCalledWith(8, true));
}

async function createSupplier() {
  vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
  vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [...OPTION_SET_SEED, { code: "SUPPLIER_SOURCE", options: [{ value: "referral", label: "推荐" }] }] } as never);
  act(() => clearOptionSetsCache());
  await ui.type(screen.getByLabelText("合作方"), "同行甲");
  await ui.click(await screen.findByRole("button", { name: "新建合作方：同行甲" }));
  await ui.click(screen.getByLabelText("合作方来源"));
  await ui.click(await screen.findByRole("option", { name: "推荐" }));
}

async function chooseRecoveryCustomer() {
  resolveMock(vi.mocked(customersApi.options), [{ id: 23, customer_no: "KH0023", display_name: "张三" }]);
  resolveMock(vi.mocked(customersApi.get), { id: 23, display_name: "张三", source: "微博" });
  await ui.click(screen.getByLabelText("客户"));
  await ui.click(await screen.findByRole("option", { name: /KH0023/ }));
  await waitFor(() => expect(customersApi.get).toHaveBeenCalledWith(23));
}

/** 打开弹窗，返回弹窗容器与 onCreated 探针。
 *  rc-select 只在展开后才把选项挂进 DOM，故「等选项出现」前必须先点开下拉。 */
async function openModal(user = "admin") {
  return openTypedModal("HS", user);
}

async function openTypedModal(orderType: string, user = "admin") {
  const onCreated = vi.fn();
  renderLight(<CreateBusinessModal open onClose={() => undefined} onCreated={onCreated} initialOrderType={orderType as "HS" | "TH" | "DG"} />, { user });
  const title = await screen.findByText(orderType === "HS" ? "新建回收订单" : orderType === "TH" ? "新建提号订单" : orderType === "DG" ? "新建代挂订单" : "新建业务");
  return { container: title.closest(".ant-modal-content") as HTMLElement, onCreated };
}

describe("CreateBusinessModal：建单提交与重试", () => {

it("回收建单使用搜索选中的已有客户", async () => {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
    ...allFormFields().filter((field) => field.order_type_code === scope),
    ...(scope === "HS" ? [{ id: 9005, order_type_code: "HS", field_key: "source_detail", label: "来源说明",
      field_type: "TEXT", required: false, required_when: { field: "customer_source", op: "eq", values: ["referral"] },
      is_active: true, is_custom: true, sort_order: 99, locked: false, section: "EXTRA" },
    { id: 9006, order_type_code: "HS", field_key: "phone_detail", label: "手机说明",
      field_type: "TEXT", required: false, required_when: { field: "customer_phone", op: "filled" },
      is_active: true, is_custom: true, sort_order: 100, locked: false, section: "EXTRA" }] : []),
  ] as never);
  resolveMock(vi.mocked(customersApi.options), [{ id: 23, customer_no: "KH0023", display_name: "客户甲" }]);
  resolveMock(vi.mocked(customersApi.get), { id: 23, display_name: "客户甲", source: "referral", phone: "13800000000" });
  resolveMockOnce(vi.mocked(ordersApi.create), { id: 31, order_no: "HS0031" });
  await openTypedModal("HS");
  await ui.click(screen.getByLabelText("客户"));
  await ui.click(await screen.findByText("KH0023 · 客户甲", { selector: ".ant-select-item-option-content" }));
  await waitFor(() => expect(customersApi.get).toHaveBeenCalledWith(23));
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "recovery-selected");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("请补齐必填项");
  expect(ordersApi.create).not.toHaveBeenCalled();
  await ui.type(screen.getByLabelText("来源说明"), "客户介绍");
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  expect(ordersApi.create).not.toHaveBeenCalled();
  await ui.type(screen.getByLabelText("手机说明"), "号码已核对");
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledWith(expect.objectContaining({
    customer_input: expect.objectContaining({ display_name: "客户甲", role: "SELLER", resolution: { action: "USE", record_id: 23 } }),
  }), expect.any(String)));
});

it("回收建单新建客户时提交客户来源", async () => {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => allFormFields()
    .filter((field) => field.order_type_code === scope)
    .map((field) => field.field_key === "customer_source" ? { ...field, required: true } : field) as never);
  resolveMock(vi.mocked(customersApi.options), []);
  resolveMockOnce(vi.mocked(ordersApi.create), { id: 32, order_no: "HS0032" });
  await openTypedModal("HS");
  await ui.type(screen.getByLabelText("客户"), "客户乙");
  await ui.click(await screen.findByRole("button", { name: "新建客户：客户乙" }));
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "recovery-new");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  expect(await screen.findByText("请选择客户来源")).toBeInTheDocument();
  expect(ordersApi.create).not.toHaveBeenCalled();
  await ui.click(screen.getByLabelText("客户来源"));
  await ui.click(await screen.findByRole("option", { name: "微博" }));
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledWith(expect.objectContaining({
    customer_input: expect.objectContaining({ display_name: "客户乙", role: "SELLER", source: "微博" }),
  }), expect.any(String)));
});

it("回收建单停用客户来源后，新建客户不再显示该字段", async () => {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => allFormFields()
    .filter((field) => field.order_type_code === scope)
    .map((field) => field.field_key === "customer_source" ? { ...field, is_active: false } : field) as never);
  resolveMock(vi.mocked(customersApi.options), []);
  await openTypedModal("HS");
  await ui.type(screen.getByLabelText("客户"), "客户乙");
  await ui.click(await screen.findByRole("button", { name: "新建客户：客户乙" }));
  expect(screen.queryByLabelText("客户来源")).not.toBeInTheDocument();
});

it("切换客户后迟到的旧资料不能覆盖新客户来源", async () => {
  let resolveFirst!: (value: Awaited<ReturnType<typeof customersApi.get>>) => void;
  vi.mocked(customersApi.options).mockResolvedValue([
    { id: 31, customer_no: "KH0031", display_name: "客户甲" },
    { id: 32, customer_no: "KH0032", display_name: "客户乙" },
  ]);
  vi.mocked(customersApi.get).mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
    .mockResolvedValueOnce({ id: 32, display_name: "客户乙", source: "新来源" } as never);
  await openTypedModal("HS");
  await ui.click(screen.getByLabelText("客户"));
  await ui.click(await screen.findByRole("option", { name: /KH0031/ }));
  await ui.click(screen.getByLabelText("客户"));
  await ui.click(await screen.findByRole("option", { name: /KH0032/ }));
  await waitFor(() => expect(document.getElementById("customer_source")).toHaveValue("新来源"));
  await act(async () => resolveFirst({ id: 31, display_name: "客户甲", source: "旧来源" } as never));
  expect(document.getElementById("customer_source")).toHaveValue("新来源");
});

it("代挂建单把选中客户作为委托方", async () => {
  resolveMockOnce(vi.mocked(ordersApi.create), { id: 33, order_no: "DG0033" });
  await openTypedModal("DG");
  await chooseRecoveryCustomer();
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "consignment-selected");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledWith(expect.objectContaining({
    customer_input: expect.objectContaining({ display_name: "张三", role: "CONSIGNOR", resolution: { action: "USE", record_id: 23 } }),
  }), expect.any(String)));
});

it("提号建单只搜索同行并关联选中的合作方", async () => {
  resolveMock(vi.mocked(counterpartiesApi.options), [{ id: 25, counterparty_no: "CP0025", display_name: "同行甲" }]);
  resolveMock(vi.mocked(counterpartiesApi.get), { id: 25, display_name: "同行甲", type: "PEER", source: "微博" });
  resolveMockOnce(vi.mocked(ordersApi.create), { id: 34, order_no: "TH0034" });
  await openTypedModal("TH");
  await ui.click(screen.getByLabelText("合作方"));
  await ui.click(await screen.findByRole("option", { name: /CP0025/ }));
  await waitFor(() => expect(counterpartiesApi.get).toHaveBeenCalledWith(25, true));
  // 合作方选项由 CounterpartyField 按关键字搜索，不再按订单类型预过滤。
  expect(counterpartiesApi.options).toHaveBeenCalledWith(undefined, expect.any(String));
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "pickup-selected");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledWith(expect.objectContaining({
    counterparty_input: expect.objectContaining({ display_name: "同行甲", type: "PEER", role: "PEER", resolution: { action: "USE", record_id: 25 } }),
  }), expect.any(String)));
});

it("同名核对后重新搜索合作方会清除旧选择", async () => {
  vi.mocked(ordersApi.create).mockRejectedValueOnce({ isAxiosError: true, response: { data: {
    code: "PARTICIPANT_CHOICE_REQUIRED", message: "请核对同名档案",
    details: { kind: "counterparty", allow_new: true, allow_update: true,
      candidates: [{ id: 8, number: "G0008", status: "ACTIVE" }] },
  } } });
  await openTypedModal("TH");
  await chooseSupplier();
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "pickup-choice-change");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await screen.findByText(/核对同名供货方/);
  await ui.type(screen.getByLabelText("合作方"), "新同行");
  await waitFor(() => expect(screen.queryByText(/核对同名供货方/)).not.toBeInTheDocument());
});


it("同名供货方先核对再建单，回执丢失时保留选择和请求键", async () => {
  vi.mocked(ordersApi.create)
    .mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "PARTICIPANT_CHOICE_REQUIRED",
      message: "请核对同名档案", details: { kind: "counterparty", display_name: "同行甲",
        allow_new: true, allow_update: true,
        candidates: [{ id: 8, number: "G0008", status: "ACTIVE" }] } } } })
    .mockRejectedValueOnce(new Error("响应丢失"));
  resolveMockOnce(vi.mocked(counterpartiesApi.get), { id: 8, phone: "111" });
  resolveMockOnce(vi.mocked(ordersApi.create), { id: 8, order_no: "TH0008" });
  await openTypedModal("TH");
  await createSupplier();
  await pickGame();
  fireEvent.change(document.getElementById("supplier_phone")!, { target: { value: "222" } });
  await ui.type(screen.getByLabelText("游戏账号"), "test-choice");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "100");
  await pickMainPool();
  const submit = screen.getByRole("button", { name: /创建订单/ });
  await ui.click(submit);
  await ui.click(await screen.findByRole("radio", { name: /更新.*G0008/ }));
  await ui.click(submit);
  expect(await screen.findByText("响应丢失")).toBeVisible();
  await ui.click(submit);
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(3));
  const [request, key] = vi.mocked(ordersApi.create).mock.calls[1];
  expect(key).toEqual(expect.any(String));
  expect(request.counterparty_input?.resolution).toMatchObject({ action: "UPDATE", record_id: 8 });
  expect(vi.mocked(ordersApi.create).mock.calls[2]).toEqual([request, key]);
});

it("建单失败时错误落到弹窗内 ErrorBanner（不静默）", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.create>>) => void;
    vi.mocked(ordersApi.create).mockRejectedValueOnce({
      isAxiosError: true,
      response: { data: { code: "POOL_DISABLED", message: "所选资金账户不可用" } },
      message: "Request failed",
    }).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await openTypedModal("TH");
    await chooseSupplier();
    await pickGame();
    await ui.type(screen.getByLabelText("游戏账号"), "pickup-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await pickChannel();
    const amounts = screen.getAllByPlaceholderText("请输入金额");
    await ui.type(amounts[0], "1000");
    await pickMainPool();
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    expect(await screen.findByText(/请改用启用中的资金账户/)).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/请改用启用中的资金账户/)).not.toBeInTheDocument();
    await act(async () => { finish({ id: 31, order_no: "TH0031" } as never); });
  });

it("FE-023：未售出的相同游戏账号由后端拒绝并保留表单", async () => {
    // 判重已后移到后端：前端不再拉库存台账比对，只呈现后端错误。
    vi.mocked(ordersApi.create).mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        data: {
          code: "INVENTORY_ACCOUNT_IN_STOCK",
          message: "已有未售出库存账号「pickup-account」，请先售出后再建单",
        },
      },
      message: "Request failed",
    });
    await openTypedModal("TH");
    await chooseSupplier();
    await pickGame();
    await ui.type(screen.getByLabelText("游戏账号"), "pickup-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await pickChannel();
    const amounts = screen.getAllByPlaceholderText("请输入金额");
    await ui.type(amounts[0], "1000");
    await pickMainPool();
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    await waitFor(() => expect(screen.getByText(/请先售出后再建单/)).toBeInTheDocument());
    expect(screen.getByLabelText("游戏账号")).toHaveValue("pickup-account");
    // 未售出属硬阻止：只出错误提示，不应弹复购确认框（ConfirmDialog）。
    expect(screen.queryByText("检测到重复游戏账号")).not.toBeInTheDocument();
    // 请求已经发出，由后端判定；前端不自带判重。
    expect(ordersApi.create).toHaveBeenCalledWith(
      expect.objectContaining({ confirm_repurchase: false }), expect.any(String),
    );
    await ui.clear(screen.getByLabelText("游戏账号"));
    await ui.type(screen.getByLabelText("游戏账号"), "pickup-account-new");
    expect(screen.queryByText(/请先售出后再建单/)).not.toBeInTheDocument();
  });



it("父组件关闭后重开建单不复用旧复购确认", async () => {
  vi.mocked(ordersApi.create).mockRejectedValueOnce({
    isAxiosError: true, response: { data: { code: "REPURCHASE_CONFIRM_REQUIRED", message: "请确认复购" } }, message: "failed",
  });
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const { rerender } = renderLight(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="TH" />, { user: "admin" });
  await chooseSupplier();
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "old-account");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getAllByPlaceholderText("请输入金额")[0], "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await screen.findByText("检测到重复游戏账号");
  rerender(<CreateBusinessModal open={false} onClose={onClose} onCreated={onCreated} initialOrderType="TH" />);
  rerender(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="HS" />);
  await screen.findByText("新建回收订单");
  expect(screen.queryByRole("button", { name: "是，继续建单" })).not.toBeInTheDocument();
  expect(ordersApi.create).toHaveBeenCalledTimes(1);
});

it("父组件关闭后重开建单不复用旧放弃确认", async () => {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const { rerender } = renderLight(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="HS" />, { user: "admin" });
  await ui.type(await screen.findByLabelText("客户"), "未保存客户");
  await ui.click(document.querySelector(".ant-modal-close") as Element);
  await screen.findByText("放弃未保存的建单内容？");
  rerender(<CreateBusinessModal open={false} onClose={onClose} onCreated={onCreated} initialOrderType="HS" />);
  rerender(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="TH" />);
  await screen.findByText("新建提号订单");
  expect(screen.queryByRole("button", { name: "放弃" })).not.toBeInTheDocument();
});

it("复购确认期间字典刷新仍沿用首次提交的交付内容", async () => {
  vi.mocked(ordersApi.create).mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "REPURCHASE_CONFIRM_REQUIRED", message: "请确认复购" } }, message: "failed" }).mockResolvedValueOnce({ id: 1 } as never);
  await openTypedModal("HS", "admin");
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "recovery-account");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await chooseRecoveryCustomer();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByLabelText("交易平台"));
  await ui.click(await screen.findByText("其他", { selector: ".ant-select-item-option-content" }));
  await ui.type(await screen.findByLabelText("其他平台"), "星河平台");
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await screen.findByText("检测到重复游戏账号");
  let finishOptions!: (value: Awaited<ReturnType<typeof optionSetsApi.list>>) => void;
  const pendingOptions = new Promise<Awaited<ReturnType<typeof optionSetsApi.list>>>((resolve) => { finishOptions = resolve; });
  vi.mocked(optionSetsApi.list).mockReturnValue(pendingOptions);
  act(() => clearOptionSetsCache());
  await ui.click(screen.getByRole("button", { name: "是，继续建单" }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(2));
  expect(vi.mocked(ordersApi.create).mock.calls[1][0]).toEqual({ ...vi.mocked(ordersApi.create).mock.calls[0][0], confirm_repurchase: true });
  await act(async () => { finishOptions({ items: [] }); await pendingOptions; });
});

it("复购确认时字段配置重载不会静默关闭确认框", async () => {
  vi.mocked(ordersApi.create).mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "REPURCHASE_CONFIRM_REQUIRED", message: "请确认复购" } }, message: "failed" }).mockResolvedValueOnce({ id: 1 } as never);
  await openTypedModal("TH");
  await chooseSupplier();
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "pickup-account");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getAllByPlaceholderText("请输入金额")[0], "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await screen.findByText("检测到重复游戏账号");
  let finish!: (value: Awaited<ReturnType<typeof orderFormFieldsApi.list>>) => void;
  const pending = new Promise<Awaited<ReturnType<typeof orderFormFieldsApi.list>>>((resolve) => { finish = resolve; });
  vi.mocked(orderFormFieldsApi.list).mockReturnValue(pending);
  act(() => notifyReferenceDataChanged("formFields"));
  await screen.findByText("字段配置正在加载，请稍后确认。");
  await ui.click(screen.getByRole("button", { name: "是，继续建单" }));
  expect(screen.getByText("检测到重复游戏账号")).toBeInTheDocument();
  expect(ordersApi.create).toHaveBeenCalledTimes(1);
  await act(async () => { finish(allFormFields().filter((field) => field.order_type_code === "TH")); await pending; });
  await waitFor(() => expect(screen.queryByText("字段配置正在加载，请稍后确认。")).not.toBeInTheDocument());
  await ui.click(screen.getByRole("button", { name: "是，继续建单" }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(2));
  expect(ordersApi.create).toHaveBeenLastCalledWith(expect.objectContaining({ confirm_repurchase: true }), expect.any(String));
});

it("复购确认前配置新增必填项时返回草稿补填", async () => {
  vi.mocked(ordersApi.create).mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "REPURCHASE_CONFIRM_REQUIRED", message: "请确认复购" } }, message: "failed" });
  await openTypedModal("TH");
  await chooseSupplier();
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "pickup-account");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getAllByPlaceholderText("请输入金额")[0], "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await screen.findByText("检测到重复游戏账号");
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
    ...allFormFields().filter((field) => field.order_type_code === scope),
    ...(scope === "TH" ? [{ id: 9199, order_type_code: "TH", field_key: "new_required", label: "新增凭据", field_type: "TEXT", required: true, is_active: true, sort_order: 999, locked: false, is_custom: true, section: "EXTRA" }] : []),
  ] as never);
  act(() => notifyReferenceDataChanged("formFields"));
  await screen.findByLabelText("新增凭据");
  await ui.click(screen.getByRole("button", { name: "是，继续建单" }));
  expect(await screen.findByText("字段配置已更新，请检查后重新提交")).toBeInTheDocument();
  expect(ordersApi.create).toHaveBeenCalledTimes(1);
});

it("复购确认后提交失败，再换游戏类型时不能沿用旧确认", async () => {
  vi.mocked(ordersApi.create)
    .mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "REPURCHASE_CONFIRM_REQUIRED", message: "请确认复购" } }, message: "failed" })
    .mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "OTHER", message: "提交失败" } }, message: "failed" })
    .mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: "REPURCHASE_CONFIRM_REQUIRED", message: "请确认复购" } }, message: "failed" });
  await openTypedModal("TH");
  await ui.type(screen.getByLabelText("游戏账号"), "same-account");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await ui.click(await screen.findByRole("button", { name: "是，继续建单" }));
  expect(await screen.findByText("提交失败")).toBeInTheDocument();
  await ui.click(screen.getByLabelText("游戏类型").closest(".ant-select")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText("原神", { selector: ".ant-select-item-option-content" }));
  await pickChannel();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(3));
  expect(ordersApi.create).toHaveBeenLastCalledWith(expect.objectContaining({
    confirm_repurchase: false,
    account_snapshot: expect.objectContaining({ game_type: "game_02" }),
  }), expect.any(String));
});

it.each(["HS", "TH", "DG"])("%s 建单等待时显示进度且重复提交只发一次", async (orderType) => {
    let finish!: (value: never) => void;
    const pending = new Promise<never>((resolve) => { finish = resolve; });
    vi.mocked(ordersApi.create).mockReturnValueOnce(pending);
    const { container } = await openTypedModal(orderType);
    await pickGame();
    await ui.type(screen.getByLabelText("游戏账号"), `account-${orderType}`);
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await pickChannel();
    if (orderType === "TH") await chooseSupplier();
    if (orderType === "HS") await chooseRecoveryCustomer();
    if (orderType === "DG") await chooseRecoveryCustomer();
    if (orderType !== "DG") {
      await ui.type(screen.getAllByPlaceholderText("请输入金额")[0], "1000");
      await pickMainPool();
    }
    const form = container.querySelector("form")!;
    fireEvent.submit(form);
    await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("游戏账号")).toBeDisabled();
    expect(screen.getByLabelText("游戏类型")).toBeDisabled();
    expect(screen.getByLabelText("渠道／区服")).toBeDisabled();
    expect(screen.getByLabelText(orderType === "TH" ? "合作方" : "客户")).toBeDisabled();

    fireEvent.submit(form);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(ordersApi.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /创建中/ })).toBeInTheDocument();
    await act(async () => { finish({ id: 31 } as never); await pending; });
});

it("订单已创建后不等待列表刷新，提交按钮立即结束 loading", async () => {
    resolveMockOnce(vi.mocked(ordersApi.create), { id: 31, order_no: "TH-2026-0031", status: "ACTIVE" });
    let resolveRefresh!: () => void;
    const refresh = new Promise<void>((resolve) => { resolveRefresh = resolve; });
    const onClose = vi.fn();
    renderLight(
      <CreateBusinessModal open onClose={onClose} onCreated={() => refresh} initialOrderType="TH" />,
      { user: "admin" },
    );
    await screen.findByLabelText("供货方昵称");
    await pickGame();
    await ui.type(screen.getByLabelText("游戏账号"), "pickup-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await pickChannel();
    await chooseSupplier();
    const amounts = screen.getAllByPlaceholderText("请输入金额");
    await ui.type(amounts[0], "1000");
    await pickMainPool();
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    await waitFor(() => expect(vi.mocked(ordersApi.create)).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const button = screen.getByRole("button", { name: /创建订单/ });
    expect(button.className).not.toContain("ant-btn-loading");
    resolveRefresh();
  });

it("上一张建单完成后不关闭或清空新表单", async () => {
    let finish!: (value: Awaited<ReturnType<typeof ordersApi.create>>) => void;
    vi.mocked(ordersApi.create).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const onClose = vi.fn();
    const onCreated = vi.fn();
    const { rerender } = renderLight(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="TH" />, { user: "admin" });
    await pickGame();
    await ui.type(screen.getByLabelText("游戏账号"), "first-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await pickChannel();
    await chooseSupplier();
    await ui.type(screen.getAllByPlaceholderText("请输入金额")[0], "1000");
    await pickMainPool();
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(1));
    rerender(<CreateBusinessModal open={false} onClose={onClose} onCreated={onCreated} initialOrderType="TH" />);
    rerender(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="HS" />);
    const nextAccount = await screen.findByLabelText("游戏账号");
    fireEvent.change(nextAccount, { target: { value: "second-account" } });
    await act(async () => finish({ id: 31 } as never));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("游戏账号")).toHaveValue("second-account");
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

it("工作台旧建单完成后刷新数据但不关闭新表单", async () => {
  let finish!: (value: Awaited<ReturnType<typeof ordersApi.create>>) => void;
  vi.mocked(ordersApi.create).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const onCreated = vi.fn();
  const workbench = renderLight(<QuickAccess onCreated={onCreated} />, { user: "admin" });
  await ui.click(screen.getByRole("button", { name: "提号" }));
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "first-account");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await chooseSupplier();
  await ui.type(screen.getAllByPlaceholderText("请输入金额")[0], "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledTimes(1));
  // 提交期间弹窗禁止主动关闭。模拟离开工作台后重新进入，旧请求此时仍在途。
  workbench.unmount();
  renderLight(<QuickAccess onCreated={onCreated} />, { user: "admin" });
  await ui.click(screen.getByRole("button", { name: /自营·回收/ }));
  const nextAccount = await screen.findByLabelText("游戏账号");
  fireEvent.change(nextAccount, { target: { value: "second-account" } });
  await act(async () => finish({ id: 31 } as never));
  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText("游戏账号")).toHaveValue("second-account");
});

it("支出明细只保留金额和备注", async () => {
    await openModal();
    expect(screen.queryByLabelText("设计费")).toBeNull();
  expect(screen.queryByLabelText("收款对象")).toBeNull();
  expect(screen.queryByLabelText("其他")).toBeNull();
  expect(screen.getByRole("button", { name: /增加支出/ })).toBeInTheDocument();
  await ui.click(screen.getByRole("button", { name: /增加支出/ }));
  expect(screen.getByLabelText("支出备注")).toBeInTheDocument();
  });

it("viewer 无 order.create → 提交按钮不渲染（入口由页面层 PermissionGate 决定）", async () => {
    await openModal("viewer");
    expect(screen.queryByRole("button", { name: /创建订单/ })).toBeNull();
  });

it("P1-剩①：回收建单把交付字段随订单写入 form_extra", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
      ...allFormFields().filter((field) => field.order_type_code === scope),
      ...(scope === "HS" ? [{ id: 9004, order_type_code: scope, field_key: "expense_proof_images", label: "支出凭证",
        field_type: "TEXT", required: true, is_active: true, is_custom: false, section: "FINANCE" },
        { id: 9003, order_type_code: scope, field_key: "proof_images", label: "支付凭证",
        field_type: "TEXT", required: true, is_active: true, is_custom: false, section: "FINANCE" }, { id: 9002, order_type_code: scope, field_key: "business_proof_images", label: "业务凭证",
        field_type: "TEXT", required: true, is_active: true, is_custom: false, section: "EXTRA" }, { id: 9001, order_type_code: scope, field_key: "extra_receipt", input_rules: { confirm_on_create: true }, label: "自定义凭据",
        field_type: "TEXT", required: true, is_active: true, sort_order: 99, locked: false, is_custom: true,
        section: "CUSTOM_SECTION" }] : []),
    ] as never);
    clearOptionSetsCache();
    vi.mocked(optionSetsApi.list).mockResolvedValueOnce({
      items: [
        { code: "INTERMEDIARY_PLATFORM", options: [{ value: "intermediary_platform_01", label: "盼之" }, { value: "intermediary_platform_02", label: "其他", behavior: "OTHER" }] },
        { code: "INTERMEDIARY_TYPE", options: [{ value: "intermediary_type_01", label: "包赔", behavior: "COMPENSATION" }] },
        { code: "COMPENSATION_TYPE", options: [{ value: "compensation_type_01", label: "首保" }] },
      ],
    } as never);
    await loadOptionSets();

    resolveMockOnce(vi.mocked(ordersApi.create), { id: 31, order_no: "HS-2026-0031", status: "ACTIVE" });
    await openTypedModal("HS", "admin");
    await pickGame();
    await ui.type(screen.getByLabelText("游戏账号"), "recovery-account");
    await ui.type(screen.getByLabelText("账号密码"), "secret");
    await pickChannel();
    await chooseRecoveryCustomer();
    await ui.type(await screen.findByLabelText("自定义凭据"), "凭据A");
    await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
    await pickMainPool();
    await ui.click(screen.getByRole("button", { name: /增加支出/ }));
    await ui.type(screen.getByPlaceholderText("金额"), "12");
    // 交付信息
    await ui.type(screen.getByLabelText("手机号绑定人"), "张三");
    await ui.click(screen.getByLabelText("交易平台").closest(".ant-form-item")!.querySelector(".ant-select-selector") as Element);
    await ui.click(await screen.findByText("其他", { selector: ".ant-select-item-option-content" }));
    await ui.type(await screen.findByLabelText("其他平台"), "星河平台");
    await ui.click(screen.getByLabelText("中介类型").closest(".ant-form-item")!.querySelector(".ant-select-selector") as Element);
    await ui.click(await screen.findByText("包赔", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByLabelText("包赔类型").closest(".ant-form-item")!.querySelector(".ant-select-selector") as Element);
    await ui.click(await screen.findByText("首保", { selector: ".ant-select-item-option-content" }));
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    expect(await screen.findByText("业务凭证必填")).toBeVisible();
    expect(ordersApi.create).not.toHaveBeenCalled();
    expect(await screen.findByText("支付凭证必填")).toBeVisible();
    expect(screen.queryByText("支出凭证")).not.toBeInTheDocument();
    const recognize = vi.spyOn(attachmentsApi, "recognizeAmount").mockResolvedValue({ text: "", amounts: [] });
    const payment = screen.getByText("支付凭证", { selector: "label" }).closest(".ant-form-item")!.querySelector("input[type=file]") as HTMLInputElement;
    await ui.upload(payment, ["pay", "next", "pay"].map((data, index) =>
      new File([data], `payment-${index}.png`, { type: "image/png" })));
    await waitFor(() => expect(screen.queryByText("支付凭证必填")).not.toBeInTheDocument());
    const upload = screen.getByText("业务凭证", { selector: "label" }).closest(".ant-form-item")!.querySelector("input[type=file]") as HTMLInputElement;
    await ui.upload(upload, [new File(["png"], "proof.png", { type: "image/png" }), new File(["x"], "proof.mp4", { type: "video/mp4" })]);
    await waitFor(() => expect(screen.queryByText("业务凭证必填")).not.toBeInTheDocument());
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    expect(await screen.findByText("自定义凭据：凭据A")).toBeVisible();
    expect(ordersApi.create).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "返回修改" }));
    await ui.click(screen.getByRole("button", { name: /创建订单/ }));
    await ui.click(await screen.findByRole("button", { name: "确认建单" }));
    await waitFor(() => expect(vi.mocked(ordersApi.create)).toHaveBeenCalled());
    const payload = vi.mocked(ordersApi.create).mock.calls[0][0] as Record<string, unknown>;
    const uniquePayments = ["data:image/png;base64,cGF5", "data:image/png;base64,bmV4dA=="];
    expect(payload.proof_images).toEqual([...uniquePayments, uniquePayments[0]]);
    expect(payload.initial_costs).toHaveLength(1);
    expect(payload).not.toHaveProperty("initial_costs.0.proof_images");
    expect(recognize.mock.calls.map(([image]) => image)).toEqual(uniquePayments);
    expect(payload.business_proof_images).toEqual(["data:image/png;base64,cG5n", "data:video/mp4;base64,eA=="]);
    const formExtra = (payload.form_extra ?? {}) as Record<string, unknown>;
    expect(formExtra.intermediary_platform).toBe("intermediary_platform_02");
    expect(formExtra.intermediary_platform_other).toBe("星河平台");
    expect(formExtra.intermediary_type).toBe("intermediary_type_01");
    expect(formExtra.compensation_type).toBe("compensation_type_01");
    expect(formExtra.bound_phone_owner).toBe("张三");
    expect(formExtra.extra_receipt).toBe("凭据A");
  });
});

it("图片读取期间阻止提交，读取完成后携带图片", async () => {
  const reader = await import("@/shared/lib/readImageDataUrl");
  let complete!: (url: string) => void;
  const read = vi.spyOn(reader, "readImageDataUrl").mockImplementation(() => new Promise<string>((resolve) => { complete = resolve; }));
  const finish = vi.fn();
  renderLight(
    <Form onFinish={finish} initialValues={{
      has_secondary: "Y", game_account: "sample", game_type: "g", game_password: "sample",
      channel_region: "c", delivery_responsible_ids: [1],
    }}>
      <RecoveryAccountSection gameTypes={[{
        id: 1, value: "g", name: "游戏", sort_order: 1, is_active: true, is_default: true,
        channel_regions: [{ value: "c", label: "渠道" }],
      }]} />
      <button type="submit">提交测试订单</button>
    </Form>,
  );
  await screen.findByText("上传图片或视频");
  await ui.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, new File(["x"], "test.png", { type: "image/png" }));
  await waitFor(() => expect(read).toHaveBeenCalled());
  await ui.click(screen.getByText("提交测试订单"));
  await screen.findByText(/图片正在读取/);
  expect(finish).not.toHaveBeenCalled();
  await act(async () => complete("data:image/png;base64,eA=="));
  await ui.click(screen.getByText("提交测试订单"));
  await waitFor(() => expect(finish.mock.calls[0][0].secondary_images).toEqual(["data:image/png;base64,eA=="]));
  read.mockRejectedValueOnce(new Error("读取失败"));
  await ui.upload(document.querySelector<HTMLInputElement>('input[type=file]')!, new File(["y"], "failed.png", { type: "image/png" }));
  const imageField = screen.getByText("二次凭证", { selector: "label" }).closest(".ant-form-item")!;
  expect(await within(imageField as HTMLElement).findByRole("alert")).toHaveTextContent("图片读取失败，请移除或重新选择");
  read.mockRestore();
});

it("无可选区服且缺配置时允许提交", async () => {
  const finish = vi.fn();
  renderLight(
    <Form onFinish={finish} initialValues={{
      game_account: "sample", game_type: "g", game_password: "sample", delivery_responsible_ids: [1],
    }}>
      <RecoveryAccountSection gameTypes={[{
        id: 1, value: "g", name: "游戏", sort_order: 1, is_active: true, is_default: true, channel_regions: [],
      }]} />
      <button type="submit">校验测试订单</button>
    </Form>,
  );
  expect(screen.getByLabelText("渠道／区服")).toBeDisabled();
  await ui.click(screen.getByText("校验测试订单"));
  await waitFor(() => expect(finish).toHaveBeenCalled());
});

it("二次、钱包实名和业务凭证都支持图片与录屏混选", async () => {
  const finish = vi.fn();
  renderLight(<Form onFinish={finish}>
    <EvidenceImagesField name="secondary_images" title="二次图片" />
    <EvidenceImagesField name="wallet_realname_images" title="钱包实名图片" />
    <EvidenceImagesField name="business_proof_images" title="业务凭证" />
    <button type="submit">提交凭证</button>
  </Form>);
  const [secondary, wallet, proof] = document.querySelectorAll<HTMLInputElement>('input[type="file"]');
  expect(proof.accept).toContain("video/mp4");
  const image = new File(["x"], "截图.png", { type: "image/png" });
  const video = new File(["y"], "录屏.webm", { type: "video/webm" });
  await ui.upload(secondary, [image, video]);
  await ui.upload(wallet, video);
  await ui.upload(proof, [image, video]);
  await waitFor(() => expect(screen.getAllByText("播放视频")).toHaveLength(3));
  await ui.click(screen.getByText("提交凭证"));
  await waitFor(() => expect(finish).toHaveBeenCalled());
  expect(finish.mock.calls[0][0]).toMatchObject({
    secondary_images: ["data:image/png;base64,eA==", "data:video/webm;base64,eQ=="],
    wallet_realname_images: ["data:video/webm;base64,eQ=="],
    business_proof_images: ["data:image/png;base64,eA==", "data:video/webm;base64,eQ=="],
  });
});
