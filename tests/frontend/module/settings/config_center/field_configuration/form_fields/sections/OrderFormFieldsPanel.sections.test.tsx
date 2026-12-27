/** OrderFormFieldsPanel 交互测试：挂载拉取、新增、行内必填开关、停用、删除、预置字段禁用。 */
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { groupSectionFields, orderLayoutFields } from "@/settings/config_center/field_configuration/form_fields/sections/sectionFields";
import type { OrderFormField } from "@/shared/api/types/forms";
import { optionSet } from "@fixtures/shared/api/api-responses";
import { clearOptionSetsCache } from "@/shared/lib/options/optionSets";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { renderLight } from "@fixtures/shared/render";
import { OrderFormFieldsPanel } from "@/settings/config_center/field_configuration/form_fields/OrderFormFieldsPanel";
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

vi.mock("@/shared/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/api/client")>()),
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  login: vi.fn(),
  logout: vi.fn(),
  setDevUser: vi.fn(),
  changePassword: vi.fn(),
  checkBackendHealth: vi.fn(),
}));

type Field = OrderFormField;

const makeField = (over: Partial<Field> = {}): Field => ({
  id: 1,
  order_type_code: "HS",
  field_key: "k",
  label: "字段",
  field_type: "TEXT",
  options: null,
  required: false,
  is_active: true,
  sort_order: 0,
  locked: false,
  is_custom: true,
  note: null,
  ...over,
});

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  localStorage.clear();
  vi.clearAllMocks();
  clearOptionSetsCache();
  seedOptionSets();
  vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
  vi.spyOn(message, "error").mockImplementation(() => ({}) as never);
  vi.mocked(orderFormFieldsApi).list.mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi).scopes = vi.fn().mockResolvedValue([]);
  vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({});
  vi.mocked(orderFormFieldsApi).saveSectionLabels.mockImplementation(async ({ labels }) => labels);
  vi.mocked(gameTypesApi.list).mockResolvedValue([]);
  vi.mocked(optionSetsApi).get = vi.fn().mockResolvedValue(optionSet() as never);
});

describe("OrderFormFieldsPanel", () => {
  it("板块管理展示运营字段和编辑入口，排序由字段决定", async () => {
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });

    expect(await screen.findByText("已配置板块")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "板块键" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "板块名称" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader", { name: "排序" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole("columnheader", { name: "操作" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("运营信息")).toBeInTheDocument();
    expect(screen.getByText("账号 / 产品信息")).toBeInTheDocument();
    expect(screen.getByText("交付信息")).toBeInTheDocument();
    expect(screen.queryByText(/选择上方「表单」可配置任意业务表单的字段/)).toBeNull();
    expect(screen.queryByText(/可调整板块在本页的展示顺序/)).toBeNull();
    const fieldsContainer = screen.getByText("已配置字段").closest(".order-form-fields__container");
    const managementCard = screen.getByText("已配置板块").closest(".ant-card");
    expect(fieldsContainer && managementCard && (fieldsContainer.compareDocumentPosition(managementCard) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    const managementTable = screen.getByTestId("form-section-management");
    const addSectionButton = within(managementCard as HTMLElement).getByRole("button", { name: "新增板块" });
    expect(addSectionButton.compareDocumentPosition(managementTable) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 板块顺序现在由字段所属板块（section）驱动，设置面板不再提供误导性的上下移动按钮
    expect(screen.queryByRole("button", { name: "运营信息上移" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "运营信息下移" })).not.toBeInTheDocument();
    // 编辑 / 查看字段 入口保留
    expect(screen.getByRole("button", { name: "编辑运营信息" })).toBeInTheDocument();
    expect(screen.getAllByText("查看字段").length).toBeGreaterThan(0);
  });

  it("板块管理不受旧浏览器本地顺序影响", async () => {
    localStorage.setItem("heijin.form-field-section-order", JSON.stringify(["FINANCE", "OPERATION"]));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const management = await screen.findByTestId("form-section-management");
    await waitFor(() => {
      const account = within(management).getByText("ACCOUNT_PRODUCT");
      const finance = within(management).getByText("FINANCE");
      expect(account.compareDocumentPosition(finance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  it("板块管理可以编辑板块键", async () => {
    let attempts = 0;
    vi.mocked(orderFormFieldsApi).listSectionLabels.mockImplementation(async (scope): Promise<Record<string, string>> => {
      if (scope === "HS" && attempts++ === 0) throw new Error("板块标题读取失败");
      return scope === "TH" ? { TH_SECTION: "提号板块" } : {};
    });
    vi.mocked(orderFormFieldsApi).list.mockImplementation(async (scope) => scope === "HS" ? [
      makeField({ id: 11, field_key: "first", section: "OPERATION", note: "原备注" }),
      makeField({ id: 12, field_key: "second", section: "OPERATION" }),
    ] : []);
    let finishRename!: (value: Record<string, string>) => void;
    const renameSection = vi.mocked(orderFormFieldsApi.renameSection).mockImplementation(
      () => new Promise((resolve) => { finishRename = resolve; }),
    );
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    expect(await screen.findByRole("alert")).toHaveTextContent("板块标题读取失败");
    expect(screen.getByRole("button", { name: "新增板块" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "新增板块" })).toBeEnabled());

    await ui.click(screen.getByRole("button", { name: "编辑运营信息" }));
    const keyInput = await screen.findByDisplayValue("OPERATION");
    await ui.clear(keyInput);
    await ui.type(keyInput, "OP_NEW");
    const labelInput = screen.getByLabelText("板块名称");
    await ui.clear(labelInput);
    await ui.type(labelInput, "新运营");
    const saveButton = screen.getByRole("button", { name: "保存板块" });
    await ui.click(saveButton);
    await waitFor(() => expect(renameSection).toHaveBeenCalledWith({
      expected_labels: {}, expected_layouts: {},
      order_type_code: "HS", from_key: "OPERATION", to_key: "OP_NEW", label: "新运营",
    }));
    expect(orderFormFieldsApi.update).not.toHaveBeenCalled();
    expect(saveButton).toBeDisabled();
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    expect(await screen.findByText("提号板块")).toBeInTheDocument();
    await act(async () => { finishRename({ OP_NEW: "新运营" }); });
    expect(screen.getByText("提号板块")).toBeInTheDocument();
    expect(screen.queryByText("新运营")).not.toBeInTheDocument();
  });

  it("其他作用域的板块保存不会阻塞当前作用域编辑", async () => {
    const finish: Array<(labels: Record<string, string>) => void> = [];
    vi.mocked(orderFormFieldsApi.saveSectionLabels).mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑运营信息" }));
    await ui.click(screen.getByRole("button", { name: "保存板块" }));
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑运营信息" })).toBeEnabled());
    await ui.click(screen.getByRole("button", { name: "编辑运营信息" }));
    await ui.clear(screen.getByLabelText("板块名称"));
    await ui.type(screen.getByLabelText("板块名称"), "提号草稿");
    const saveTh = screen.getByRole("button", { name: "保存板块" });
    await ui.click(saveTh);
    expect(saveTh).toBeDisabled();
    await act(async () => finish[0]({ OPERATION: "回收标题" }));
    expect(screen.getByLabelText("板块名称")).toHaveValue("提号草稿");
    expect(saveTh).toBeDisabled();
    await act(async () => finish[1]({ OPERATION: "提号草稿" }));
    expect(await screen.findByText("提号草稿")).toBeInTheDocument();
  });

  it("切回原作用域后旧板块保存响应不覆盖重新加载的标题", async () => {
    let hsLoads = 0;
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockImplementation(async (scope): Promise<Record<string, string>> =>
      scope === "HS" && hsLoads++ > 0 ? { OPERATION: "最新运营标题" } : {},
    );
    let finish!: (labels: Record<string, string>) => void;
    vi.mocked(orderFormFieldsApi.saveSectionLabels).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑运营信息" }));
    const label = screen.getByLabelText("板块名称");
    await ui.clear(label);
    await ui.type(label, "较早标题");
    await ui.click(screen.getByRole("button", { name: "保存板块" }));
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    await ui.click(screen.getByRole("radio", { name: "回收" }));
    expect(await screen.findByText("最新运营标题")).toBeInTheDocument();
    await act(async () => finish({ OPERATION: "较早标题" }));
    expect(screen.getByText("最新运营标题")).toBeInTheDocument();
  });

  it("板块管理可以新增板块", async () => {
    localStorage.setItem("heijin.form-field-section-order", JSON.stringify(["FINANCE", "LOCAL_ONLY"]));
    vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({ CUSTOM_OPS: "自定义运营" });
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([makeField({ section: "HISTORIC_SECTION" })]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const management = await screen.findByTestId("form-section-management");
    expect(await within(management).findByText("CUSTOM_OPS")).toBeInTheDocument();
    expect(within(management).getByText("自定义运营")).toBeInTheDocument();
    expect(within(management).getAllByText("HISTORIC_SECTION").length).toBeGreaterThan(0);
    expect(within(management).queryByText("LOCAL_ONLY")).not.toBeInTheDocument();

    await ui.click(screen.getByRole("button", { name: "新增板块" }));
    await ui.type(screen.getByLabelText("板块键"), "CUSTOM_OPS");
    await ui.type(screen.getByLabelText("板块名称"), "重复板块");
    await ui.click(screen.getByRole("button", { name: "保存板块" }));
    expect(message.error).toHaveBeenCalledWith("板块键已存在");
    expect(orderFormFieldsApi.saveSectionLabels).not.toHaveBeenCalled();
  });

  it("建单板块保存列数、排序与默认折叠", async () => {
    vi.mocked(orderFormFieldsApi.listSectionLayouts).mockResolvedValueOnce({ OPERATION: { columns: 3, collapsed: false } });
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByLabelText("编辑运营信息"));
    expect(screen.getByLabelText("每行列数")).toHaveValue("3");
    await ui.type(screen.getByLabelText("末尾排序"), "2");
    await ui.click(screen.getByLabelText("默认折叠"));
    await ui.click(screen.getByText("保存板块"));
    await waitFor(() => expect(orderFormFieldsApi.saveSectionLabels).toHaveBeenCalledWith(expect.objectContaining({
      layouts: { OPERATION: { columns: 3, position: 2, collapsed: true } },
    })));
  });

  it("编辑板块名称调用 saveSectionLabels 落库（设置改板块名 → 建单同步显示）", async () => {
    vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({ FINANCE: "旧财务标题" });
    vi.mocked(orderFormFieldsApi).saveSectionLabels.mockResolvedValue({ FINANCE: "其他人更新的财务标题", OPERATION: "运营信息改名" });
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("旧财务标题");

    await ui.click(screen.getByLabelText("编辑运营信息"));
    const labelInput = screen.getByLabelText("板块名称");
    await ui.clear(labelInput);
    await ui.type(labelInput, "运营信息改名");
    await ui.click(screen.getByText("保存板块"));

    await waitFor(() =>
      expect(vi.mocked(orderFormFieldsApi).saveSectionLabels).toHaveBeenCalled(),
    );
    const payload = vi.mocked(orderFormFieldsApi).saveSectionLabels.mock.calls[0][0] as {
      order_type_code: string;
      labels: Record<string, string>;
    };
    expect(payload.order_type_code).toBe("HS");
    expect(payload.labels).toEqual({ OPERATION: "运营信息改名" });
    expect(await screen.findByText("其他人更新的财务标题")).toBeInTheDocument();
  });

});

it("表单配置独立保存 PC 宽度和 H5 列数，弹窗位置自动调整且切换页签保留草稿", async () => {
  const user = userEvent.setup();
  vi.mocked(orderFormFieldsApi.deviceLayouts).mockResolvedValue({
    pc: { device: "pc", width: 900, sections: {} },
    h5: { device: "h5", mode: "full", sections: {} },
  });
  vi.mocked(orderFormFieldsApi.saveDeviceLayout).mockImplementation(async (_, layout) => layout);
  renderLight(<OrderFormFieldsPanel initialScope="HS" />, { user: "admin" });
  await user.click(await screen.findByText("PC 布局"));
  expect(await screen.findByText("标准 · 900px")).toBeInTheDocument();
  await user.click(screen.getByText("3"));
  await user.click(screen.getByText("H5 布局"));
  expect(screen.queryByLabelText("H5 弹窗模板")).not.toBeInTheDocument();
  expect(screen.getByText(/低于.*1\/3.*居中.*达到或超过.*贴底/)).toBeInTheDocument();
  await user.click(within(screen.getByLabelText("每行最多列数")).getByText("2"));
  await user.click(screen.getByRole("button", { name: "保存H5布局" }));
  expect(orderFormFieldsApi.saveDeviceLayout).toHaveBeenCalledWith("HS", { device: "h5", mode: "full", columns: 2, sections: {} }, { device: "h5", mode: "full", sections: {} });
  await user.click(screen.getByText("PC 布局"));
  await user.click(screen.getByRole("button", { name: "保存PC布局" }));
  expect(orderFormFieldsApi.saveDeviceLayout).toHaveBeenLastCalledWith("HS", { device: "pc", width: 900, columns: 3, sections: {} }, { device: "pc", width: 900, sections: {} });
});

it("板块统计包含全部字段，分端布局只排列启用的自定义字段且不污染通用顺序", () => {
  const groups = groupSectionFields([
    makeField({ id: 1, sort_order: 3 }),
    makeField({ id: 2, section: "EXTRA", sort_order: 1 }),
    makeField({ id: 3, is_active: false }),
    makeField({ id: 4, is_custom: false }),
    makeField({ id: 5, section: "ARCHIVE", is_active: false }),
    makeField({ id: 6, sort_order: 1 }),
  ]);
  const extra = groups.get("EXTRA")!;
  expect(extra.count).toBe(5);
  expect(groups.get("ARCHIVE")).toEqual({ count: 1, layoutFields: [] });
  expect(orderLayoutFields(extra.layoutFields, [3, 99, 1]).map(item => item.id)).toEqual([1, 2, 6]);
  expect(orderLayoutFields(extra.layoutFields, [6, 1, 6]).map(item => item.id)).toEqual([1, 6, 2]);
  expect(orderLayoutFields(extra.layoutFields).map(item => item.id)).toEqual([2, 6, 1]);
  expect(extra.layoutFields.map(item => item.id)).toEqual([1, 2, 6]);
});

it("缺失板块键的历史字段与显式 EXTRA 字段显示相同的自定义板块名称", async () => {
  vi.mocked(orderFormFieldsApi).listSectionLabels.mockResolvedValue({ EXTRA: "资料补录" });
  vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
    makeField({ id: 1, field_key: "old_note", label: "历史备注" }),
    makeField({ id: 2, field_key: "new_note", label: "新增备注", section: "EXTRA" }),
  ]);
  renderLight(<OrderFormFieldsPanel />, { user: "admin" });
  const current = await screen.findByRole("row", { name: /新增备注/ });
  expect(await within(current).findByText("资料补录")).toBeInTheDocument();
  expect(within(screen.getByRole("row", { name: /历史备注/ })).getByText("资料补录")).toBeInTheDocument();
});
