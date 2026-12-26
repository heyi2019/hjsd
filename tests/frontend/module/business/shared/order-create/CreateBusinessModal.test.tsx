import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { attachmentsApi } from "@/shared/api/attachments.api";
import * as client from "@/shared/api/client";
import { CreateBusinessModal } from "@/business/shared/order-create/CreateBusinessModal";
import { DgOrderSection } from "@/business/shared/order-create/dg/DgOrderSection";
import { RecoveryAccountSection } from "@/business/shared/order-create/recovery/RecoveryAccountSection";
import { DeliveryInfoSection } from "@/business/shared/forms/DeliveryInfoSection";
import { CustomerField } from "@/shared/forms/party-input/CustomerField";
import { FieldConfigContext } from "@/shared/forms/configurable-field/context";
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
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { useH5ModalSwipe } from "@h5/shared/hooks/useH5ModalSwipe";

let ui: ReturnType<typeof userEvent.setup>;

function GameSelectionValues() {
  const form = Form.useFormInstance();
  const game = Form.useWatch("game_type", form);
  const channel = Form.useWatch("channel_region", form);
  return <span data-testid="game-selection-values">{game}|{channel}</span>;
}

it("建单选择中文游戏和渠道时保存对应编码", async () => {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  renderLight(<Form initialValues={{ game_type: "game_01" }}>
    <RecoveryAccountSection gameTypes={[{
      id: 1, value: "game_01", name: "王者荣耀", sort_order: 0, is_active: true, is_default: true,
      channel_regions: [{ value: "channel_01", label: "安卓区" }],
    }]} />
    <GameSelectionValues />
  </Form>, { user: "admin" });
  const selector = screen.getByLabelText("渠道／区服").closest(".ant-select");
  expect(selector).not.toBeNull();
  await user.click(selector!.querySelector(".ant-select-selector")!);
  await user.click(await screen.findByText("安卓区", { selector: ".ant-select-item-option-content" }));
  expect(screen.getByTestId("game-selection-values")).toHaveTextContent("game_01|channel_01");
});

it("包赔选项改名后仍启用包赔类型", async () => {
  resolveMock(vi.mocked(optionSetsApi.list), { items: [
    { code: "INTERMEDIARY_TYPE", options: [{ value: "intermediary_type_01", label: "保障交易", behavior: "COMPENSATION" }] },
    { code: "COMPENSATION_TYPE", options: [{ value: "compensation_type_01", label: "首保" }] },
    { code: "INTERMEDIARY_PLATFORM", options: [] },
  ] });
  renderLight(<Form initialValues={{ intermediary_type: "intermediary_type_01" }}>
    <DeliveryInfoSection showIntermediary />
  </Form>, { user: "admin" });
  await waitFor(() => expect(screen.getByLabelText("包赔类型")).toBeEnabled());
});

it.each(["HS", "TH"])("%s 停用包赔类型后选择包赔仍须显示并填写，切回普通中介可直接提交", async (scope) => {
  clearOptionSetsCache();
  resolveMock(vi.mocked(optionSetsApi.list), { items: [
    { code: "INTERMEDIARY_TYPE", options: [{ value: "type1", label: "保障交易", behavior: "COMPENSATION" }, { value: "type2", label: "普通中介" }] },
    { code: "COMPENSATION_TYPE", options: [{ value: "cover1", label: "首保" }] },
    { code: "INTERMEDIARY_PLATFORM", options: [] },
  ] });
  const field = allFormFields().find(item => item.order_type_code === scope && item.field_key === "compensation_type")!;
  const submit = vi.fn();
  renderLight(<Form initialValues={{ intermediary_type: "type1", delivery_responsible_ids: [1] }} onFinish={submit}>
    <FieldConfigContext.Provider value={{ compensation_type: { ...field, is_active: false, required: false } }}>
      <DeliveryInfoSection showIntermediary />
    </FieldConfigContext.Provider>
    <button type="submit">提交</button>
  </Form>, { user: "admin" });
  expect(await screen.findByLabelText("包赔类型")).toBeEnabled();
  await ui.click(screen.getByRole("button", { name: "提交" }));
  expect(await screen.findByText("请选择包赔类型")).toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
  await ui.click(screen.getByLabelText("包赔类型"));
  await ui.click(await screen.findByText("首保", { selector: ".ant-select-item-option-content" }));
  await ui.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({ compensation_type: "cover1" })));
  await ui.click(screen.getByLabelText("中介类型"));
  await ui.click(await screen.findByText("普通中介", { selector: ".ant-select-item-option-content" }));
  expect(screen.queryByLabelText("包赔类型")).toBeNull();
  await ui.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1][0].compensation_type).toBeUndefined();
});

it("交付草稿中已删除的交易平台和停用的包赔类型须重新选择", async () => {
  clearOptionSetsCache();
  resolveMock(vi.mocked(optionSetsApi.list), { items: [
    { code: "INTERMEDIARY_TYPE", options: [{ value: "type1", label: "保障交易", behavior: "COMPENSATION" }] },
    { code: "COMPENSATION_TYPE", options: [{ value: "cover1", label: "首保", disabled: true }] },
    { code: "INTERMEDIARY_PLATFORM", options: [] },
  ] });
  const submit = vi.fn();
  renderLight(<Form initialValues={{ intermediary_type: "type1", intermediary_platform: "removed", compensation_type: "cover1" }} onFinish={submit}>
    <DeliveryInfoSection showIntermediary /><button type="submit">提交</button>
  </Form>, { user: "admin" });
  await waitFor(() => expect(screen.getByLabelText("包赔类型")).toBeEnabled());
  await ui.click(screen.getByRole("button", { name: "提交" }));
  expect(await screen.findByText("交易平台已失效，请重新选择")).toBeInTheDocument();
  expect(screen.getByText("包赔类型已失效，请重新选择")).toBeInTheDocument();
  expect(submit).not.toHaveBeenCalled();
});

it("交付信息带出已配置的中介默认值", async () => {
  clearOptionSetsCache();
  resolveMock(vi.mocked(optionSetsApi.list), { items: [
    { code: "INTERMEDIARY_PLATFORM", options: [{ value: "platform_1", label: "平台甲", is_default: true }] },
    { code: "INTERMEDIARY_TYPE", options: [{ value: "type_1", label: "包赔", behavior: "COMPENSATION", is_default: true }, { value: "type_2", label: "普通中介" }] },
    { code: "COMPENSATION_TYPE", options: [{ value: "cover_1", label: "首保", is_default: true }] },
  ] });
  const submit = vi.fn();
  renderLight(<Form initialValues={{ delivery_responsible_ids: [1] }} onFinish={submit}><DeliveryInfoSection showIntermediary /><button type="submit">提交</button></Form>, { user: "admin" });
  await waitFor(() => expect(screen.getByLabelText("包赔类型").closest(".ant-select")).toHaveTextContent("首保"));
  await userEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({ intermediary_platform: "platform_1", intermediary_type: "type_1", compensation_type: "cover_1" })));
  await userEvent.click(screen.getByLabelText("中介类型"));
  await userEvent.click(await screen.findByText("普通中介", { selector: ".ant-select-item-option-content" }));
  submit.mockClear();
  await userEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(submit).toHaveBeenCalled());
  expect(submit.mock.calls[0][0].compensation_type).toBeUndefined();
});

it("建单提交期间客户来源不可编辑", async () => {
  const errors = vi.spyOn(console, "error");
  renderLight(<Form disabled initialValues={{ customer_mode: "new", customer_input: { display_name: "客户", source: "其他" } }}>
    <CustomerField permission="order.create" />
  </Form>, { user: "admin" });
  await waitFor(() => expect(screen.getByLabelText("客户来源")).toBeDisabled());
  expect(errors.mock.calls.flat().join(" ")).not.toContain("Form already set 'initialValues'");
  errors.mockRestore();
});



it.each([
  { label: "中介类型", available: "INTERMEDIARY_PLATFORM", draft: { intermediary_type: "type_1" } },
  { label: "交易平台", available: "INTERMEDIARY_TYPE", draft: { intermediary_platform: "platform_1" } },
])("$label 字典缺失时禁用选择并阻止提交已有草稿", async ({ label, available, draft }) => {
  const submit = vi.fn();
  resolveMock(vi.mocked(optionSetsApi.list), { items: [
    { code: available, options: [] },
    { code: "COMPENSATION_TYPE", options: [] },
  ] });
  renderLight(<Form initialValues={draft} onFinish={submit}><DeliveryInfoSection showIntermediary /><button type="submit">提交</button></Form>, { user: "admin" });
  await screen.findByText("选项词典不存在，请重新加载");
  expect(screen.getByLabelText(label)).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "提交" }));
  await screen.findByText(label + "字典不可用，请重新加载");
  expect(submit).not.toHaveBeenCalled();
});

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

/** 打开弹窗，返回弹窗容器与 onCreated 探针。
 *  rc-select 只在展开后才把选项挂进 DOM，故「等选项出现」前必须先点开下拉。 */
async function openModal(user = "admin") {
  return openTypedModal("HS", user);
}

it("设置面板改板块名后，建单同步显示后端覆盖标题", async () => {
  // 复刻「设置里把『资金明细』改名为『资金明细改名』→ 后端落库 → 建单读配置即时同步」
  vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({ FINANCE: "资金明细改名" });
  await openTypedModal("HS");
  // 未覆盖前的硬编码 fallback 不再出现，取而代之的是后端配置的新名
  expect(await screen.findByText("资金明细改名")).toBeInTheDocument();
  expect(screen.queryByText("资金明细")).not.toBeInTheDocument();
});

async function openTypedModal(orderType: string, user = "admin") {
  const onCreated = vi.fn();
  renderLight(<CreateBusinessModal open onClose={() => undefined} onCreated={onCreated} initialOrderType={orderType as "HS" | "TH" | "DG"} />, { user });
  const title = await screen.findByText(orderType === "HS" ? "新建回收订单" : orderType === "TH" ? "新建提号订单" : orderType === "DG" ? "新建代挂订单" : "新建业务");
  return { container: title.closest(".ant-modal-content") as HTMLElement, onCreated };
}

describe("CreateBusinessModal：新建业务写路径", () => {
it("代挂字段配置延迟加载时保留已填写的账号密码", async () => {
  const fields = allFormFields();
  let resolveFields!: (rows: typeof fields) => void;
  const pendingFields = new Promise<typeof fields>((resolve) => { resolveFields = resolve; });
  vi.mocked(orderFormFieldsApi.list).mockImplementation((scope) => scope === "DG"
    ? pendingFields
    : Promise.resolve(fields.filter((field) => field.order_type_code === scope)));
  await openTypedModal("DG");
  const password = screen.getByLabelText("账号密码");
  await ui.type(password, "test-password");
  const dgFields = fields.filter((field) => field.order_type_code === "DG");
  await act(async () => resolveFields([...dgFields, {
    ...dgFields[0], id: 9003, field_key: "game_password", label: "账号密码", field_type: "TEXT", required: true, is_custom: false,
  }]));
  await waitFor(() => expect(screen.getByRole("button", { name: "创建订单" })).toBeEnabled());
  expect(screen.getByLabelText("账号密码")).toHaveValue("test-password");
});

it.each(["HS", "TH"])("%s 建单带出默认资金账户", async (orderType) => {
  resolveMock(vi.mocked(poolsApi.list), [
    { id: 1, name: "主账户", code: "MAIN", status: "ACTIVE", is_default: false },
    { id: 2, name: "默认账户", code: "DEFAULT", status: "ACTIVE", is_default: true },
  ]);
  const { container } = await openTypedModal(orderType);
  await waitFor(() => expect(within(container).getByLabelText("资金账户").closest(".ant-select")).toHaveTextContent("默认账户"));
});
it.each(["HS", "TH", "DG"])("%s 建单展示未固定布局的自定义板块且不重复固定板块", async (orderType) => {
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
    ...allFormFields().filter((field) => field.order_type_code === scope),
    ...["SELECT", "MULTI_SELECT"].map((field_type, index) => ({
      id: 9100 + index, order_type_code: scope, field_key: "service_" + index, label: "服务" + index, field_type,
      options: [{ value: "standard", label: "标准服务" + index, is_default: true }],
      required: false, is_active: true, sort_order: 101 + index, locked: false, is_custom: true, section: "EXTRA",
    })),
    { id: 9001, order_type_code: scope, field_key: "other_detail", label: "其他板块字段", field_type: "TEXT",
      required: true, is_active: true, sort_order: 99, locked: false, is_custom: true, section: "CUSTOM_SECTION" },
    { id: 9002, order_type_code: scope, field_key: "account_detail", label: "账号板块字段", field_type: "TEXT",
      required: false, is_active: true, sort_order: 100, locked: false, is_custom: true, section: "ACCOUNT_PRODUCT" },
  ] as never);
  const { container } = await openTypedModal(orderType);
  expect(await within(container).findByLabelText("其他板块字段")).toBeInTheDocument();
  expect(await within(container).findByText("标准服务0")).toBeInTheDocument();
  expect(await within(container).findByText("标准服务1")).toBeInTheDocument();
  expect(within(container).getAllByLabelText("账号板块字段")).toHaveLength(1);
});

it("TH 建单的供货方昵称为选填", async () => {
  await openTypedModal("TH");
  const field = screen.getByLabelText("合作方");
  expect(field.closest(".ant-form-item")?.querySelector(".ant-form-item-required")).toBeNull();
});

it("HS 建单客户备注复用账号备注的整行输入样式", async () => {
  await openTypedModal("HS");
  const accountNote = screen.getByLabelText("账号备注");
  const customerNote = screen.getByLabelText("客户备注");
  expect(customerNote.tagName).toBe("INPUT");
  expect(customerNote.closest(".ant-form-item")).toHaveClass("business-registration-section__field--full");
  expect(accountNote.closest(".ant-form-item")).toHaveClass("business-registration-section__field--full");
});

it.each(["HS", "TH", "DG"])("%s 建单提供换绑手机号字段", async (orderType) => {
  await openTypedModal(orderType);
  expect(screen.getByLabelText("换绑手机号")).toBeInTheDocument();
});

it.each([
  ["HS", "回收操作人"],
  ["TH", "提号操作人"],
  ["DG", "代挂操作人"],
])("%s 在游戏账号信息登记%s", async (orderType, label) => {
  await openTypedModal(orderType);
  expect(screen.getByLabelText(label)).toBeInTheDocument();
});

it.each([
  ["HS", "回收操作人"],
  ["TH", "提号操作人"],
  ["DG", "代挂操作人"],
])("%s 建单的%s为必填且支持多人", async (orderType, label) => {
  await openTypedModal(orderType);
  const field = screen.getByLabelText(label);
  expect(field.closest(".ant-form-item")?.querySelector(".ant-form-item-required")).not.toBeNull();
  expect(field.closest(".ant-select")?.className).toContain("ant-select-multiple");
});

it.each([
  ["HS", "回收操作人"],
  ["TH", "提号操作人"],
  ["DG", "代挂操作人"],
])("%s 建单默认展示当前操作对象%s", async (orderType, label) => {
  await openTypedModal(orderType, "admin");
  const field = screen.getByLabelText(label);
  await waitFor(() => expect(field.closest(".ant-form-item")).toHaveTextContent("系统管理员"));
});

it("回收和代挂均提供手机号绑定人这一核心账号字段", async () => {
  await openTypedModal("HS");
  expect(screen.getByLabelText("手机号绑定人")).toBeInTheDocument();
  await openTypedModal("DG");
  expect((await screen.findAllByLabelText("手机号绑定人")).length).toBeGreaterThan(0);
});

it("回收建单将平台与交付条件集中展示在交付信息", async () => {
  await openTypedModal("HS");

  const deliverySection = (await screen.findByText("交付信息")).closest(".delivery-info-section");
  expect(deliverySection).not.toBeNull();
  expect(within(deliverySection as HTMLElement).getByLabelText("交易平台")).toBeInTheDocument();
  expect(within(deliverySection as HTMLElement).getByLabelText("中介类型")).toBeInTheDocument();
  expect(within(deliverySection as HTMLElement).getByLabelText("包赔类型")).toBeInTheDocument();
});

it("交付信息默认勾选当前员工，并允许追加多位交付操作人", async () => {
  await openTypedModal("HS");

  const deliverySection = (await screen.findByText("交付信息")).closest(".delivery-info-section") as HTMLElement;
  const responsible = within(deliverySection).getByLabelText("交付操作人");
  expect(responsible).toBeInTheDocument();
  await waitFor(() => expect(within(deliverySection).getByText(/系统管理员/)).toBeInTheDocument());
  await ui.click(responsible.closest(".ant-form-item")!.querySelector(".ant-select-selector") as Element);
  await ui.click(await screen.findByText("业务员", { selector: ".ant-select-item-option-content" }));
  expect(within(deliverySection).getByText("业务员")).toBeInTheDocument();
});

it("回收建单在资金信息后展示交付信息", async () => {
  const { container } = await openTypedModal("HS");
  const content = container.textContent ?? "";

  expect(content.indexOf("游戏账号信息")).toBeLessThan(content.indexOf("资金明细"));
  expect(content.indexOf("资金明细")).toBeLessThan(content.indexOf("交付信息"));
  expect(content.indexOf("交付信息")).toBeLessThan(content.indexOf("客户信息"));
  expect(screen.getByText("资金明细", { exact: true })).toBeInTheDocument();
  expect(screen.queryByText("资金流水", { exact: true })).toBeNull();
  expect(screen.getByLabelText("资金账户")).toBeInTheDocument();
  });


it("代挂建单在交付信息前展示业务信息", async () => {
  renderLight(
    <Form>
      <FieldConfigContext.Provider value={{
        dg_business_note: { id: 401, order_type_code: "DG", field_key: "dg_business_note", label: "代挂方案", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true, note: null, section: "BUSINESS" },
      }}>
        <DgOrderSection />
      </FieldConfigContext.Provider>
    </Form>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const content = document.body.textContent ?? "";
  expect(content.indexOf("代挂方案")).toBeLessThan(content.indexOf("交付信息"));
});

it("打开回收入口后只加载订单所需的业务数据", async () => {
    const { container } = await openModal();
    expect(await screen.findByLabelText("游戏账号")).toBeInTheDocument();
    expect(screen.queryByLabelText("库存编号")).toBeNull();
    expect(vi.mocked(orderTypesApi.list)).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("关联账号（必填）");
  });

it("回收订单渲染已启用的其他补充字段", async () => {
  vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
    ...allFormFields(),
    {
      id: 9901,
      order_type_code: "HS",
      field_key: "qa500_recovery_note",
      label: "QA500 回收说明",
      field_type: "TEXT",
      options: null,
      required: false,
      is_active: true,
      sort_order: 999,
      locked: false,
      is_custom: true,
      note: null,
    },
  ]);

  await openModal();

  await screen.findByLabelText("客户");
  expect(screen.getByLabelText("QA500 回收说明")).toBeInTheDocument();
  expect(screen.getByTestId("custom-fields-extra")).toBeInTheDocument();
});



it("代挂必填客户昵称不能仅由空格组成", async () => {
  await openTypedModal("DG");
  await ui.type(screen.getByLabelText("游戏账号"), "account-test");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByLabelText("客户"), "   ");
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  expect(await screen.findByText("请选择客户")).toBeInTheDocument();
  expect(ordersApi.create).not.toHaveBeenCalled();
});

it.each(["必填", "条件必填"])("提号供货方昵称配置为%s时不能仅填空格", async (mode) => {
  const consoleError = vi.spyOn(console, "error");
  vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => [
    ...allFormFields().filter((field) => field.order_type_code === scope),
    { id: 9999, order_type_code: scope, field_key: "supplier_nickname", label: "供货方昵称", field_type: "TEXT",
      options: null, required: mode === "必填", required_when: mode === "条件必填" ? { field: "game_account", op: "filled" } : null,
      is_active: true, sort_order: 1, locked: false, is_custom: false, note: null },
  ]);
  await openTypedModal("TH");
  expect(screen.getByLabelText("合作方")).toBeInTheDocument();
  await ui.type(screen.getByLabelText("游戏账号"), "account-test");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.type(screen.getByLabelText("合作方"), "   ");
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  expect(await screen.findByText("请选择合作方")).toBeInTheDocument();
  expect(ordersApi.create).not.toHaveBeenCalled();
  expect(consoleError.mock.calls.flat().join(" ")).not.toContain("useWatch` is not support dynamic");
  consoleError.mockRestore();
});

it("关闭并重新打开建单时不保留上一单的校验错误", async () => {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const { rerender } = renderLight(
    <CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="HS" />,
    { user: "admin" },
  );
  await screen.findByLabelText("游戏账号");
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("请补齐必填项后再创建订单");
  expect(ordersApi.create).not.toHaveBeenCalled();
  await ui.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledOnce();
  rerender(<CreateBusinessModal open={false} onClose={onClose} onCreated={onCreated} initialOrderType="HS" />);
  rerender(<CreateBusinessModal open onClose={onClose} onCreated={onCreated} initialOrderType="HS" />);
  await screen.findByLabelText("游戏账号");
  expect(screen.queryByText("请补齐必填项后再创建订单")).not.toBeInTheDocument();
});

it("回收临时新建客户遇到同名档案时提醒并能返回选用", async () => {
  vi.mocked(customersApi.options).mockResolvedValue([
    { id: 23, customer_no: "KH0023", display_name: "测试客户" },
  ]);
  resolveMock(vi.mocked(customersApi.get), { id: 23, display_name: "测试客户", source: "微博" });
  await openTypedModal("HS");
  await ui.type(screen.getByLabelText("客户"), "测试客户");
  await ui.click(await screen.findByRole("button", { name: "新建客户：测试客户" }));
  expect(await screen.findByText("已存在同名客户「测试客户」")).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "返回选择已有客户" }));
  await ui.click(await screen.findByRole("option", { name: "KH0023 · 测试客户" }));
  await waitFor(() => expect(customersApi.get).toHaveBeenCalledWith(23));
  expect(screen.queryByLabelText("客户名称")).toBeNull();
  expect(screen.queryByText("已存在同名客户「测试客户」")).toBeNull();
});

it("提号临时新建遇到同名档案时提醒并能返回选择已有合作方", async () => {
  vi.mocked(counterpartiesApi.options).mockResolvedValue([
    { id: 8, counterparty_no: "CP0008", display_name: "测试同行" },
  ]);
  resolveMock(vi.mocked(counterpartiesApi.get), { id: 8, display_name: "测试同行", type: "PEER", source: null });
  await openTypedModal("TH");
  await ui.type(screen.getByLabelText("合作方"), "测试同行");
  await ui.click(await screen.findByRole("button", { name: "新建合作方：测试同行" }));
  expect(await screen.findByText("已存在同名合作方「测试同行」")).toBeVisible();
  await ui.click(screen.getByRole("button", { name: "返回选择已有合作方" }));
  await ui.click(screen.getByLabelText("合作方"));
  await ui.click(await screen.findByRole("option", { name: "CP0008 · 测试同行" }));
  await waitFor(() => expect(counterpartiesApi.get).toHaveBeenCalledWith(8, true));
  expect(screen.queryByLabelText("合作方来源")).toBeNull();
  expect(screen.queryByText("已存在同名合作方「测试同行」")).toBeNull();
});

it("提号新建合作方后保留联系方式", async () => {
  vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
  vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [...OPTION_SET_SEED, { code: "SUPPLIER_SOURCE", options: [{ value: "referral", label: "推荐" }] }] } as never);
  clearOptionSetsCache();
  resolveMockOnce(vi.mocked(ordersApi.create), { id: 31, order_no: "TEST-31" });
  await openTypedModal("TH");
  await ui.type(screen.getByLabelText("合作方"), "测试同行");
  await ui.click(await screen.findByRole("button", { name: "新建合作方：测试同行" }));
  await ui.click(screen.getByLabelText("合作方来源"));
  await ui.click(await screen.findByRole("option", { name: "推荐" }));
  fireEvent.change(document.getElementById("supplier_phone")!, { target: { value: "13800008888" } });
  await pickGame();
  await ui.type(screen.getByLabelText("游戏账号"), "account-test");
  await ui.type(screen.getByLabelText("账号密码"), "secret");
  await pickChannel();
  await ui.type(screen.getByPlaceholderText("请输入金额"), "1000");
  await pickMainPool();
  await ui.click(screen.getByRole("button", { name: /创建订单/ }));
  await waitFor(() => expect(ordersApi.create).toHaveBeenCalledWith(expect.objectContaining({
    counterparty_input: expect.objectContaining({ display_name: "测试同行", phone: "13800008888", source: "referral" }),
  }), expect.any(String)));
});

  it("回收建单切换密码显隐保留输入，桌面取消仍须确认放弃草稿", async () => {
    await openModal();
    const input = screen.getByLabelText("账号密码");
    expect(input).toHaveAttribute("type", "password");
    await ui.type(input, "demo-value");
    await ui.click(screen.getByRole("button", { name: "显示密码" }));
    expect(input).toHaveAttribute("type", "text");
    await ui.click(screen.getByRole("button", { name: "隐藏密码" }));
    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveValue("demo-value");
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findByText("放弃未保存的建单内容？")).toBeVisible();
    expect(ordersApi.create).not.toHaveBeenCalled();
  });

  function mockMobileViewport() {
    const media = window.matchMedia("(max-width: 640px)");
    return vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
  }

  it("手机回收建单按选择显示独立的二次和钱包实名凭证卡，分别收起并显示上传限制", async () => {
    const viewport = mockMobileViewport();
    try {
      const fields = allFormFields().filter(field => field.order_type_code === "HS");
      vi.mocked(orderFormFieldsApi.list).mockResolvedValue(fields.map(field => field.field_key === "has_secondary"
        ? { ...field, options: [{ value: "Y", label: "有" }, { value: "N", label: "无" }] } : field));
      await openModal();
      expect(screen.queryByText("添加凭证")).not.toBeInTheDocument();
      for (const [name, choice] of [["有无二次", "有"], ["钱包实名", "已注销"]]) {
        await ui.click(await screen.findByLabelText(name));
        await ui.click(await screen.findByText(choice, { selector: ".ant-select-item-option-content" }));
      }
      const secondary = screen.getByRole("button", { name: "二次凭证" });
      const wallet = screen.getByRole("button", { name: "钱包凭证" });
      expect(secondary).toHaveAttribute("aria-expanded", "true");
      expect(wallet).toHaveAttribute("aria-expanded", "true");
      expect(screen.getAllByText("添加凭证")).toHaveLength(2);
      expect(screen.queryByText(/最多 3 个文件/)).toBeNull();
      expect(screen.getByRole("button", { name: "钱包凭证说明" })).toBeVisible();
      await ui.click(screen.getByRole("button", { name: "二次凭证说明" }));
      expect(await screen.findByRole("tooltip")).toHaveTextContent("最多 3 个文件，支持 MP4、MOV、WebM，单个视频不超过 14 MB");
      expect(secondary).toHaveAttribute("aria-expanded", "true");
      await ui.click(secondary);
      expect(secondary).toHaveAttribute("aria-expanded", "false");
      expect(screen.getAllByText("添加凭证")[0]).not.toBeVisible();
      expect(screen.getAllByText("添加凭证")[1]).toBeVisible();
      expect(screen.getByLabelText("游戏账号")).toBeVisible();
      await ui.click(screen.getByLabelText("有无二次"));
      await ui.click(await screen.findByText("无", { selector: ".ant-select-item-option-content" }));
      expect(screen.getByText("添加凭证")).toBeVisible();
      expect(screen.queryByRole("button", { name: "二次凭证" })).not.toBeInTheDocument();
      expect(wallet).toHaveAttribute("aria-expanded", "true");
    } finally {
      viewport.mockRestore();
    }
  });

  it("手机回收建单五个分区默认展开，独立收起保留草稿，校验时展开错误分区", async () => {
    const viewport = mockMobileViewport();
    try {
      const fields = allFormFields().filter(field => field.order_type_code === "HS");
      vi.mocked(orderFormFieldsApi.list).mockResolvedValue([...fields, {
        ...fields[0], id: 9002, field_key: "business_proof_images", label: "业务凭证",
        field_type: "TEXT", options: [], required: true, section: "EXTRA",
      }]);
      await openModal();
      await screen.findByText("添加凭证");
      const toggle = (name: string) => screen.getByRole("button", { name });
      for (const title of ["游戏账号信息", "资金明细", "交付信息", "客户信息", "业务凭证"]) {
        expect(toggle(title)).toHaveAttribute("aria-expanded", "true");
      }
      await ui.type(screen.getByLabelText("游戏账号"), "test-123");
      await ui.click(toggle("游戏账号信息"));
      expect(screen.getByLabelText("游戏账号")).not.toBeVisible();
      expect(screen.getByLabelText("换绑手机号")).toBeVisible();
      await ui.click(toggle("资金明细"));
      expect(screen.getByPlaceholderText("请输入金额")).not.toBeVisible();
      await ui.click(toggle("业务凭证"));
      expect(screen.getByText("添加凭证")).not.toBeVisible();
      await ui.click(toggle("游戏账号信息"));
      expect(screen.getByLabelText("游戏账号")).toHaveValue("test-123");
      expect(toggle("资金明细")).toHaveAttribute("aria-expanded", "false");
      await ui.click(toggle("创建订单"));
      await waitFor(() => expect(screen.getByPlaceholderText("请输入金额")).toBeVisible());
      expect(screen.getByText("添加凭证")).toBeVisible();
      expect(ordersApi.create).not.toHaveBeenCalled();
      const recognize = vi.spyOn(attachmentsApi, "recognizeAmount");
      const proof = toggle("业务凭证").closest("section")!;
      await ui.upload(proof.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["test"], "业务.png", { type: "image/png" }));
      expect(await within(proof).findByAltText("查看业务.png")).toBeVisible();
      expect(recognize).not.toHaveBeenCalled();
    } finally {
      viewport.mockRestore();
    }
  });

  it.each(["TH", "DG"])("手机 %s 建单分卡保留各自的参与方和资金字段，凭证可独立收起", async (orderType) => {
    const viewport = mockMobileViewport();
    try {
      const pickup = orderType === "TH";
      const party = pickup ? "供货方信息" : "委托客户";
      const note = pickup ? "供货方备注" : "代挂备注";
      vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
      vi.mocked(orderFormFieldsApi.list).mockImplementation(async scope => {
        const fields = allFormFields().filter(field => field.order_type_code === scope);
        if (scope === orderType) fields.push({
          ...fields[0], id: 9002, field_key: "business_proof_images", label: "业务凭证", field_type: "TEXT", options: [],
        });
        return fields;
      });
      await openTypedModal(orderType);
      await screen.findByText("添加凭证");
      const toggle = (name: string) => screen.getByRole("button", { name });
      for (const title of ["游戏账号信息", "交付信息", party, "业务凭证"]) {
        expect(toggle(title)).toHaveAttribute("aria-expanded", "true");
      }
      expect(screen.getByText(pickup ? "请选择或搜索合作方" : "请选择或搜索客户")).toBeVisible();
      await ui.type(screen.getByLabelText(note), "草稿");
      await ui.click(toggle(party));
      expect(screen.getByLabelText(note)).not.toBeVisible();
      await ui.click(toggle(party));
      expect(screen.getByLabelText(note)).toHaveValue("草稿");
      await ui.click(screen.getByLabelText("钱包实名"));
      await ui.click(await screen.findByText("已注销", { selector: ".ant-select-item-option-content" }));
      await ui.click(toggle("游戏账号信息"));
      expect(screen.getByLabelText("换绑手机号")).toBeVisible();
      expect(toggle("钱包凭证")).toBeVisible();
      await ui.click(toggle("钱包凭证"));
      expect(screen.queryByText(/最多 3 个文件/)).toBeNull();
      await ui.click(screen.getByRole("button", { name: "业务凭证说明" }));
      expect(await screen.findByText("最多 3 个文件，支持 MP4、MOV、WebM，单个视频不超过 14 MB")).toBeVisible();
      expect(toggle("业务凭证")).toHaveAttribute("aria-expanded", "true");
      if (pickup) {
        expect(toggle("资金明细")).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByText("提号金额")).toBeVisible();
        await ui.click(screen.getByRole("button", { name: /增加支出/ }));
        expect(screen.getByLabelText("支出备注")).toBeVisible();
      } else {
        expect(screen.queryByText("资金明细")).not.toBeInTheDocument();
        expect(screen.queryByText("资金账户")).not.toBeInTheDocument();
      }
    } finally {
      viewport.mockRestore();
    }
  });

  it("手机未填写建单时可直接关闭，已填写时保留放弃确认", async () => {
    const media = window.matchMedia("(max-width: 640px)");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("(max-width: 640px)"),
    }));
    const onClose = vi.fn();
    const view = renderLight(<CreateBusinessModal open onClose={onClose} onCreated={() => undefined} initialOrderType="HS" />, { user: "admin" });
    await screen.findByLabelText("游戏账号");
    expect(screen.queryByRole("button", { name: "取消" })).not.toBeInTheDocument();
    await ui.click(document.querySelector(".ant-modal-close") as Element);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("放弃未保存的建单内容？")).not.toBeInTheDocument();
    view.unmount();
    const changedClose = vi.fn();
    renderLight(<CreateBusinessModal open onClose={changedClose} onCreated={() => undefined} initialOrderType="HS" />, { user: "admin" });
    await ui.type(await screen.findByLabelText("游戏账号"), "h5-account");
    await ui.click(document.querySelector(".ant-modal-close") as Element);
    expect(await screen.findByText("放弃未保存的建单内容？")).toBeInTheDocument();
    expect(changedClose).not.toHaveBeenCalled();
  });

  it("P2-198：仅展开下拉未改值，关闭直接关闭不弹放弃确认", async () => {
    const onClose = vi.fn();
    renderLight(
      <CreateBusinessModal open onClose={onClose} onCreated={() => undefined} initialOrderType="HS" />,
      { user: "admin" },
    );
    await screen.findByText("新建回收订单");
    // 仅展开「资金账户」下拉（默认已注入主账户选项），不选择任何值
    const selector = screen.getByLabelText("资金账户").closest(".ant-form-item")!.querySelector(".ant-select-selector") as Element;
    await ui.click(selector);
    await waitFor(() => expect(screen.getByText("主账户", { selector: ".ant-select-item-option-content" })).toBeInTheDocument());
    await ui.click(selector); // 收起下拉
    // 点关闭（X）：未改值 → 直接关闭，不应弹确认
    await ui.click(document.querySelector(".ant-modal-close") as Element);
    // 未改值：不出现放弃确认框（ConfirmDialog），直接关闭
    expect(screen.queryByText("放弃未保存的建单内容？")).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("基础资料延迟返回后，已填写内容仍会触发放弃确认", async () => {
    let resolveGames!: (items: Awaited<ReturnType<typeof gameTypesApi.list>>) => void;
    vi.mocked(gameTypesApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveGames = resolve; }));
    const onClose = vi.fn();
    renderLight(<CreateBusinessModal open onClose={onClose} onCreated={() => undefined} initialOrderType="HS" />, { user: "admin" });
    await screen.findByText("新建回收订单");
    await ui.type(screen.getByLabelText("客户"), "未保存的客户");
    await act(async () => resolveGames([{ id: 1, value: "game_01", name: "王者荣耀", sort_order: 10, is_active: true, is_default: true }]));
    await waitFor(() => expect(screen.getByLabelText("游戏类型").closest(".ant-select")).toHaveTextContent("王者荣耀"));
    await ui.click(document.querySelector(".ant-modal-close") as Element);
    expect(await screen.findByText("放弃未保存的建单内容？")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("P2-198：已改值关闭弹出放弃确认，确认后关闭", async () => {
    const onClose = vi.fn();
    renderLight(
      <CreateBusinessModal open onClose={onClose} onCreated={() => undefined} initialOrderType="HS" />,
      { user: "admin" },
    );
    await screen.findByText("新建回收订单");
    await ui.type(screen.getByLabelText("客户"), "改了点东西");
    await ui.click(document.querySelector(".ant-modal-close") as Element);
    // 已改值：弹出放弃确认框（ConfirmDialog），点「放弃」后才关闭
    expect(await screen.findByText("放弃未保存的建单内容？")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("手机右滑有未保存内容的建单弹窗时先确认，取消后保留输入", async () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(() => ({
      matches: true, media: "", onchange: null, addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    const onClose = vi.fn();
    function SwipeHandler() { useH5ModalSwipe(); return null; }
    try {
      renderLight(<><SwipeHandler /><CreateBusinessModal open onClose={onClose} onCreated={() => undefined} initialOrderType="HS" /></>, { user: "admin" });
      await screen.findByText("新建回收订单");
      await ui.type(screen.getByLabelText("游戏账号"), "unsaved-account");
      const area = screen.getByText("新建回收订单");
      await ui.click(area);
      fireEvent.touchStart(area, { touches: [{ identifier: 1, clientX: 30, clientY: 100 }] });
      fireEvent.touchMove(area, { touches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      fireEvent.touchEnd(area, { changedTouches: [{ identifier: 1, clientX: 160, clientY: 100 }] });
      const title = await screen.findByText("放弃未保存的建单内容？");
      expect(onClose).not.toHaveBeenCalled();
      const confirmBox = title.closest(".ant-modal-content") as HTMLElement;
      await ui.click(confirmBox.querySelector(".ant-modal-close") as Element);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByLabelText("游戏账号")).toHaveValue("unsaved-account");
    } finally { matchMedia.mockRestore(); }
  });

  it("放弃确认框可用 X 收起：不关闭表单，也不触发 onClose", async () => {
    const onClose = vi.fn();
    renderLight(
      <CreateBusinessModal open onClose={onClose} onCreated={() => undefined} initialOrderType="HS" />,
      { user: "admin" },
    );
    await screen.findByText("新建回收订单");
    await ui.type(screen.getByLabelText("客户"), "改了点东西");
    await ui.click(document.querySelector(".ant-modal-close") as Element);
    const title = await screen.findByText("放弃未保存的建单内容？");

    // 点的是确认框自身的 X（不是主弹窗的 X）：应从确认框容器内部取。
    const confirmBox = title.closest(".ant-modal-content") as HTMLElement;
    await ui.click(confirmBox.querySelector(".ant-modal-close") as Element);

    // X 的语义是「取消放弃」＝继续编辑：不得关表单、不得触发 onClose。
    // 注：确认框 DOM 是否真的隐藏属 antd 渲染层行为，jsdom + motion-stub 下关闭后
    // 节点不会移除，断言必然失真；该收尾由 E2E（cross/business-write.spec.ts）守护。
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("新建回收订单")).toBeInTheDocument();
  });
});
