/** OrderFormFieldsPanel 交互测试：挂载拉取、新增、行内必填开关、停用、删除、预置字段禁用。 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { gameTypesApi } from "@/shared/api/misc.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "@/shared/api/types/forms";
import { optionSet, optionSetList } from "@fixtures/api-responses";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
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
import { renderLight } from "@fixtures/render";
import { OrderFormFieldsPanel } from "@/settings/field_definitions/OrderFormFieldsPanel";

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
  it("手机重复编辑和切换字段时，焦点跟随所选字段的编辑区", async () => {
    const media = window.matchMedia("");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...media, media: query, matches: query.includes("max-width: 640px"),
    }));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ id: 301, field_key: "first", label: "首字段" }),
      makeField({ id: 302, field_key: "second", label: "次字段" }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });

    for (const label of ["首字段", "首字段", "次字段", "首字段"]) {
      const edit = await screen.findByRole("button", { name: `编辑${label}` });
      await waitFor(() => expect(edit).toBeEnabled());
      await ui.click(edit);
      const editor = screen.getByLabelText(`编辑区${label}`);
      await waitFor(() => expect(editor).toHaveFocus());
      expect(within(editor).getByPlaceholderText("页面显示名")).toHaveValue(label);
    }
  });

  it.each(["改名称", "改板块键"])("%s保存后响应异常时提示重新读取，不重复保存", async (mode) => {
    vi.mocked(orderFormFieldsApi.saveSectionLabels).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.renameSection).mockResolvedValue(undefined as never);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑运营信息" });
    await waitFor(() => expect(edit).toBeEnabled());
    await ui.click(edit);
    if (mode === "改板块键") {
      const key = screen.getByLabelText("板块键");
      await ui.clear(key);
      await ui.type(key, "NEW_OPERATION");
    }
    await ui.click(screen.getByRole("button", { name: "保存板块" }));
    const alert = (await screen.findByText("板块已保存，但返回数据异常，请重新加载")).closest('[role="alert"]') as HTMLElement;
    expect(screen.queryByRole("button", { name: "保存板块" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增板块" })).toBeDisabled();
    await ui.click(within(alert).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "新增板块" })).toBeEnabled());
    expect(orderFormFieldsApi.saveSectionLabels).toHaveBeenCalledTimes(mode === "改名称" ? 1 : 0);
    expect(orderFormFieldsApi.renameSection).toHaveBeenCalledTimes(mode === "改板块键" ? 1 : 0);
  });

  it("字段刷新失败时保留列表但暂停编辑，重试后恢复", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([makeField({ id: 300, field_key: "flag", label: "字段开关" })]);
    vi.mocked(orderFormFieldsApi.update).mockResolvedValue(undefined as never);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const toggle = await screen.findByLabelText("必填_flag");
    vi.mocked(orderFormFieldsApi.list).mockRejectedValue(new Error("字段刷新失败"));
    await ui.click(toggle);
    const alert = (await screen.findByText("字段刷新失败")).closest('[role="alert"]') as HTMLElement;
    expect(screen.getByRole("button", { name: "编辑字段开关" })).toBeDisabled();
    expect(screen.getByLabelText("必填_flag")).toBeDisabled();
    expect(screen.getByRole("button", { name: "新增字段" })).toBeDisabled();
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([makeField({ id: 300, field_key: "flag", label: "字段开关", required: true })]);
    await ui.click(within(alert).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "编辑字段开关" })).toBeEnabled());
    expect(screen.getByLabelText("必填_flag")).toBeChecked();
  });

  it("字段列表响应异常时显示错误并可重试", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(undefined as never);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const alert = (await screen.findByText("字段配置数据不完整，请重新加载")).closest('[role="alert"]') as HTMLElement;
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    await ui.click(within(alert).getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("该表单暂无字段配置")).toBeInTheDocument();
  });

  it("板块标题响应异常时禁止编辑，重试后接受空配置", async () => {
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue(undefined as never);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    expect(await screen.findByText("板块标题数据不完整，请重新加载")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增板块" })).toBeDisabled();
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "新增板块" })).toBeEnabled());
  });

  it("切换作用域后不再显示旧字段，加载失败可重试", async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(orderFormFieldsApi.list).mockImplementation((scope) => scope === "HS"
      ? Promise.resolve([makeField({ id: 300, field_key: "old", label: "回收字段" })])
      : new Promise((_resolve, reject) => { fail = reject; }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    expect(await screen.findByRole("button", { name: "编辑回收字段" })).toBeInTheDocument();
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    expect(screen.queryByRole("button", { name: "编辑回收字段" })).not.toBeInTheDocument();
    await act(async () => { fail(new Error("字段加载失败")); });
    expect(await screen.findByText("字段加载失败")).toBeInTheDocument();
    vi.mocked(orderFormFieldsApi.list).mockResolvedValueOnce([makeField({ id: 301, order_type_code: "TH", field_key: "new", label: "提号字段" })]);
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByRole("button", { name: "编辑提号字段" })).toBeInTheDocument();
  });

  it("切回原作用域后必填开关完成会刷新字段状态", async () => {
    let required = false;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "HS"
      ? [makeField({ id: 300, field_key: "flag", label: "字段开关", required })] : []);
    let finish!: () => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((resolve) => {
      finish = () => { required = true; resolve(undefined as never); };
    }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByLabelText("必填_flag"));
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    await ui.click(screen.getByRole("radio", { name: "回收" }));
    expect(await screen.findByLabelText("必填_flag")).not.toBeChecked();
    await act(async () => finish());
    await waitFor(() => expect(screen.getByLabelText("必填_flag")).toBeChecked());
  });

  it("切回原作用域后旧字段保存会刷新列表并保留当前草稿", async () => {
    let firstLabel = "旧字段名";
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "HS" ? [
      makeField({ id: 301, field_key: "first", label: firstLabel }),
      makeField({ id: 302, field_key: "second", label: "另一字段" }),
    ] : []);
    let finish!: () => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((resolve) => {
      finish = () => { firstLabel = "新字段名"; resolve(undefined as never); };
    }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑旧字段名" }));
    await ui.click(screen.getByRole("button", { name: "保存字段" }));
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    await ui.click(screen.getByRole("radio", { name: "回收" }));
    await ui.click(await screen.findByRole("button", { name: "编辑另一字段" }));
    await act(async () => finish());
    expect(await screen.findByRole("button", { name: "编辑新字段名" })).toBeInTheDocument();
    expect(screen.getByLabelText("编辑区另一字段")).toBeInTheDocument();
  });

  it("同一字段的必填开关在请求完成前只写入一次", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([makeField({ id: 300, field_key: "flag", label: "字段开关" })]);
    let finish!: () => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const toggle = await screen.findByLabelText("必填_flag");
    act(() => { fireEvent.click(toggle); fireEvent.click(toggle); });
    expect(orderFormFieldsApi.update).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });

  it("旧作用域开关失败不会把错误写到新作用域", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "HS"
      ? [makeField({ id: 300, field_key: "first", label: "回收字段" })]
      : [makeField({ id: 301, order_type_code: "TH", field_key: "second", label: "提号字段" })]);
    let fail!: (error: Error) => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((_, reject) => { fail = reject; }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByLabelText("必填_first"));
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    await screen.findByText("提号字段");
    await act(async () => fail(new Error("回收字段保存失败")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(message.error).toHaveBeenCalledWith(expect.stringContaining("回收字段保存失败"));
  });

  it("字段保存进行中防止重复提交并显示等待状态", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([makeField({ id: 301, field_key: "first", label: "待保存字段" })]);
    let finish!: () => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑待保存字段" }));
    const save = screen.getByRole("button", { name: "保存字段" });
    await ui.dblClick(save);
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledTimes(1));
    expect(save).toBeDisabled();
    expect(screen.getByPlaceholderText("页面显示名")).toBeDisabled();
    expect(screen.getByRole("switch", { name: "必填" })).toBeDisabled();
    await act(async () => finish());
  });

  it("旧作用域保存完成后不重置新作用域正在编辑的字段", async () => {
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "HS"
      ? [makeField({ id: 301, field_key: "first", label: "回收字段" })]
      : [makeField({ id: 302, order_type_code: "TH", field_key: "second", label: "提号字段" })]);
    let finish!: () => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑回收字段" }));
    await ui.click(screen.getByRole("button", { name: "保存字段" }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("radio", { name: "提号" }));
    await ui.click(await screen.findByRole("button", { name: "编辑提号字段" }));
    await act(async () => finish());
    expect(screen.getByLabelText("编辑区提号字段")).toBeInTheDocument();
    expect(screen.getByLabelText("标签")).toHaveValue("提号字段");
  });

  it("切换同作用域编辑目标后旧保存结果不关闭新编辑区", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ id: 301, field_key: "first", label: "第一个字段" }),
      makeField({ id: 302, field_key: "second", label: "第二个字段" }),
    ]);
    let finish!: () => void;
    vi.mocked(orderFormFieldsApi.update).mockImplementation(() => new Promise((resolve) => { finish = () => resolve(undefined as never); }));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑第一个字段" }));
    await ui.click(screen.getByRole("button", { name: "保存字段" }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("button", { name: "编辑第二个字段" }));
    await act(async () => finish());
    expect(screen.getByLabelText("编辑区第二个字段")).toBeInTheDocument();
    expect(screen.getByLabelText("标签")).toHaveValue("第二个字段");
  });

  it("编辑自定义选项时只维护名称，原编码保留并由后台生成新编码", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([makeField({
      id: 88, field_key: "service_kind", label: "服务类型", field_type: "SELECT", is_custom: true,
      options: [{ value: "service_kind_01", label: "普通服务" }],
    })]);
    vi.mocked(orderFormFieldsApi.update).mockResolvedValue(undefined as never);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑服务类型" }));
    const existing = screen.getByPlaceholderText("选项名称");
    await ui.clear(existing);
    await ui.type(existing, "标准服务");
    await ui.click(screen.getByRole("button", { name: "添加选项" }));
    await ui.type(screen.getAllByPlaceholderText("选项名称")[1], "高级服务");
    await ui.click(screen.getByRole("button", { name: "保存字段" }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(88, expect.objectContaining({
      options: [{ value: "service_kind_01", label: "标准服务" }, { value: "", label: "高级服务" }],
    })));
  });

  it("清空静态选择字段选项时提示并保留草稿", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([makeField({
      id: 89, field_key: "service_kind", label: "服务类型", field_type: "SELECT", is_custom: true,
      options: [{ value: "service_kind_01", label: "普通服务" }],
    })]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "编辑服务类型" }));
    await ui.click(screen.getByRole("button", { name: "删" }));
    await ui.click(screen.getByRole("button", { name: "保存字段" }));
    expect(await screen.findByText("选择型字段至少需要一个选项")).toBeVisible();
    expect(orderFormFieldsApi.update).not.toHaveBeenCalled();
    expect(screen.getByLabelText("标签")).toHaveValue("服务类型");
  });

  it("业务必填字段在设置中不能停用或改为选填", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ id: 62, field_key: "target", label: "需求目标", required: true, required_locked: true, locked: true, is_custom: false }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("需求目标");
    expect(screen.getByLabelText("必填_target")).toBeDisabled();
    expect(screen.getByRole("button", { name: "停用" })).toBeDisabled();
    await ui.click(screen.getByRole("button", { name: "编辑需求目标" }));
    expect(screen.getByLabelText("必填")).toBeDisabled();
    expect(screen.getByLabelText("条件必填·依赖字段")).toBeDisabled();
  });

  it("顶部筛选工具栏使用稳定的横向布局容器", async () => {
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });

    const toolbar = await screen.findByText("表单");
    expect(toolbar.closest(".order-form-fields__toolbar")).toBeInTheDocument();
    expect(screen.getByText("建单快捷入口")).toBeInTheDocument();
    expect(screen.getByText("板块筛选")).toBeInTheDocument();
    expect(screen.getByText("状态筛选")).toBeInTheDocument();
  });

  it("显示板块管理容器并列出运营信息板块", async () => {
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });

    expect(await screen.findByText("板块管理")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "板块键" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "板块名称" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader", { name: "排序" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole("columnheader", { name: "操作" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("运营信息")).toBeInTheDocument();
    expect(screen.getByText("账号 / 产品信息")).toBeInTheDocument();
    expect(screen.getByText("交付信息")).toBeInTheDocument();
    expect(screen.queryByText(/选择上方「表单」可配置任意业务表单的字段/)).toBeNull();
    expect(screen.queryByText(/可调整板块在本页的展示顺序/)).toBeNull();
    const createContainer = screen.getByText("新增自定义字段").closest(".order-form-fields__create-container");
    const managementCard = screen.getByText("板块管理").closest(".ant-card");
    expect(createContainer && managementCard && (createContainer.compareDocumentPosition(managementCard) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    const managementTable = screen.getByTestId("form-section-management");
    const addSectionButton = within(managementCard as HTMLElement).getByText("新增板块") as HTMLElement;
    expect(managementTable.compareDocumentPosition(addSectionButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("板块管理不再提供上下移动（顺序由字段所属板块驱动）", async () => {
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("板块管理");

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

  it("板块管理显示编码并可编辑板块名称", async () => {
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("板块管理");

    expect(screen.getByText("OPERATION")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "编辑运营信息" }));
    expect(await screen.findByDisplayValue("运营信息")).toHaveValue("运营信息");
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

  it("挂载时按当前业务类型拉取字段列表", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 10, field_key: "tag", label: "自定义标签A", locked: false, is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    expect(await screen.findByText("自定义标签A")).toBeInTheDocument();
    expect(vi.mocked(orderFormFieldsApi).list).toHaveBeenCalledWith("HS", true);
    expect(screen.queryByRole("columnheader", { name: "字段键" })).not.toBeInTheDocument();
    await ui.click(screen.getByRole("checkbox", { name: "查看字段键" }));
    expect(screen.getByRole("columnheader", { name: "字段键" })).toBeInTheDocument();
    expect(screen.getByText("tag", { exact: true })).toBeInTheDocument();
  });

  it("新增自定义字段调用 create 并刷新列表", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("该表单暂无字段配置");

    await ui.type(screen.getByLabelText("字段键"), "vip_tag");
    await ui.type(screen.getByLabelText("标签"), "VIP标签");
    await ui.click(screen.getByRole("button", { name: /新增字段/ }));

    await waitFor(() =>
      expect(vi.mocked(orderFormFieldsApi).create).toHaveBeenCalled(),
    );
    const payload = vi.mocked(orderFormFieldsApi).create.mock.calls[0][0] as Partial<Field>;
    expect(payload.field_key).toBe("vip_tag");
    expect(payload.label).toBe("VIP标签");
    expect(payload.order_type_code).toBe("HS");
  });

  it("停用字段调用 setActive(false)", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 20, field_key: "tag", label: "可停用字段", locked: false, is_custom: true, is_active: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("可停用字段");

    await ui.click(screen.getByText("停用"));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));

    await waitFor(() =>
      expect(vi.mocked(orderFormFieldsApi).setActive).toHaveBeenCalledWith(20, false),
    );
  });

  it("预置字段（非自定义）删除按钮禁用", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 30, field_key: "core", label: "预置字段X", locked: true, is_custom: false }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("预置字段X");
    expect(screen.getByRole("button", { name: /删除/ })).toBeDisabled();
  });

  it("游戏类型字段显示数据源并可进入游戏类型配置", async () => {
    const onConfigureGameTypes = vi.fn();
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ field_key: "game_type", label: "游戏类型", field_type: "SELECT", locked: true, is_custom: false }),
    ]);
    vi.mocked(gameTypesApi.list).mockResolvedValue([
      { id: 1, value: "game_01", name: "王者荣耀", sort_order: 1, is_active: true, is_default: false },
      { id: 2, value: "game_02", name: "原神", sort_order: 2, is_active: true, is_default: false },
    ]);
    renderLight(<OrderFormFieldsPanel onConfigureGameTypes={onConfigureGameTypes} />, { user: "admin" });
    expect(await screen.findByText("游戏类型主数据 · 王者荣耀、原神等 2 项")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /配置游戏类型/ })).toBeNull();
    await ui.click(screen.getByRole("button", { name: "编辑游戏类型" }));
    await ui.click(screen.getByRole("button", { name: /配置游戏类型/ }));
    expect(onConfigureGameTypes).toHaveBeenCalledOnce();
  });

  it("游戏类型加载失败时提示并可重试，不显示空数据", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ field_key: "game_type", label: "游戏类型", field_type: "SELECT" }),
    ]);
    vi.mocked(gameTypesApi.list).mockRejectedValueOnce(new Error("网络错误"));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const retry = await screen.findByRole("button", { name: "重试游戏类型主数据" });
    expect(screen.queryByText("游戏类型主数据 · 暂无等 0 项")).not.toBeInTheDocument();
    vi.mocked(gameTypesApi.list).mockResolvedValue([
      { id: 1, value: "game_01", name: "王者荣耀", sort_order: 1, is_active: true, is_default: false },
    ]);
    await ui.click(retry);
    expect(await screen.findByText("游戏类型主数据 · 王者荣耀等 1 项")).toBeInTheDocument();
  });

  it("字段字典摘要使用共享词典加载", async () => {
    clearOptionSetsCache();
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ field_key: "intermediary_platform", label: "经手平台" }),
    ]);
    vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList([
      optionSet({ code: "INTERMEDIARY_PLATFORM", options: [{ value: "one", label: "共享平台" }] }),
    ]));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    expect(await screen.findByText("经手平台主数据 · 共享平台等 1 项")).toBeInTheDocument();
    expect(optionSetsApi.get).not.toHaveBeenCalled();
    expect(optionSetsApi.list).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["intermediary_platform", "INTERMEDIARY_PLATFORM", "经手平台主数据"],
    ["intermediary_type", "INTERMEDIARY_TYPE", "中介类型主数据"],
    ["compensation_type", "COMPENSATION_TYPE", "包赔类型主数据"],
  ])("%s 选项加载失败后可单独重试", async (field, code, label) => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ field_key: field, label, field_type: "SELECT" }),
    ]);
    vi.mocked(optionSetsApi.list).mockRejectedValue(new Error("网络错误"));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    const retry = await screen.findByRole("button", { name: `重试${label}` });
    expect(screen.queryByText(`${label} · 暂无等 0 项`)).not.toBeInTheDocument();
    vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList([
      optionSet({ code, options: [{ value: "one", label: "选项一" }] }),
    ]));
    await ui.click(retry);
    expect(await screen.findByText(`${label} · 选项一等 1 项`)).toBeInTheDocument();
  });

  it("主数据变更后刷新字段中的游戏和选项摘要", async () => {
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([
      makeField({ id: 1, field_key: "game_type", label: "游戏类型" }),
      makeField({ id: 2, field_key: "intermediary_platform", label: "经手平台" }),
    ]);
    vi.mocked(gameTypesApi.list).mockResolvedValue([]);
    vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList([
      optionSet({ code: "INTERMEDIARY_PLATFORM", options: [] }),
    ]));
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    expect(await screen.findByText("游戏类型主数据 · 暂无等 0 项")).toBeInTheDocument();
    expect(await screen.findByText("经手平台主数据 · 暂无等 0 项")).toBeInTheDocument();
    vi.mocked(gameTypesApi.list).mockResolvedValue([
      { id: 1, value: "game_01", name: "新游戏", sort_order: 1, is_active: true, is_default: false },
    ]);
    vi.mocked(optionSetsApi.list).mockResolvedValue(optionSetList([
      optionSet({ code: "INTERMEDIARY_PLATFORM", options: [{ value: "one", label: "新平台" }] }),
    ]));
    act(() => { notifyReferenceDataChanged("gameTypes"); notifyReferenceDataChanged("optionSets"); });
    expect(await screen.findByText("游戏类型主数据 · 新游戏等 1 项")).toBeInTheDocument();
    expect(await screen.findByText("经手平台主数据 · 新平台等 1 项")).toBeInTheDocument();
  });

  it("编辑字段时将编辑区展开在该字段行的下方", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 61, field_key: "tag", label: "行内编辑字段", is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("行内编辑字段");

    await ui.click(screen.getByRole("button", { name: "编辑行内编辑字段" }));

    expect(screen.getByLabelText("标签").closest(".ant-table-expanded-row")).not.toBeNull();
  });

  it("资金账户是系统统一术语：配置中心标签只读，不可改名", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({
        id: 63,
        field_key: "payment_pool_id",
        label: "资金账户",
        field_type: "SELECT",
        locked: true,
        is_custom: false,
      }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("资金账户");

    await ui.click(screen.getByRole("button", { name: "编辑资金账户" }));

    expect(screen.getByLabelText("标签")).toBeDisabled();
    expect(screen.getByText("系统统一术语，全站统一显示，不可改名")).toBeInTheDocument();
  });

  it("普通字段的标签仍可编辑", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 64, field_key: "vip_tag", label: "会员标签", is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("会员标签");

    await ui.click(screen.getByRole("button", { name: "编辑会员标签" }));

    expect(screen.getByLabelText("标签")).toBeEnabled();
  });

  it("编辑区修改标签、归属板块、必填和排序后可成功保存", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 62, field_key: "tag", label: "编辑前标签", is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("编辑前标签");

    await ui.click(screen.getByRole("button", { name: "编辑编辑前标签" }));
    const labelInput = screen.getByLabelText("标签");
    await ui.clear(labelInput);
    await ui.type(labelInput, "编辑后标签");
    await ui.click(screen.getByRole("combobox", { name: "归属板块" }));
    const businessOption = (await screen.findAllByText("业务方案信息")).find((element) => element.classList.contains("ant-select-item-option-content"));
    expect(businessOption).toBeDefined();
    await ui.click(businessOption!);
    await ui.click(screen.getByLabelText("必填"));
    const sortInput = screen.getByLabelText("排序");
    await ui.clear(sortInput);
    await ui.type(sortInput, "20");
    await ui.click(screen.getByRole("button", { name: /保存字段/ }));

    await waitFor(() => expect(vi.mocked(orderFormFieldsApi).update).toHaveBeenCalledWith(
      62,
      expect.objectContaining({
        label: "编辑后标签",
        required: true,
        section: "BUSINESS",
        sort_order: 20,
      }),
    ));
    expect(vi.mocked(orderFormFieldsApi).list.mock.calls.filter(([scope]) => scope === "HS")).toHaveLength(2);
  });

  it("归属板块支持运营信息", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 63, field_key: "operation_note", label: "运营备注" }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("运营备注");

    await ui.click(screen.getByRole("button", { name: "编辑运营备注" }));
    await ui.click(screen.getByRole("combobox", { name: "归属板块" }));
    const operationOption = (await screen.findAllByText("运营信息")).find((element) => element.classList.contains("ant-select-item-option-content"));
    expect(operationOption).toBeDefined();
    await ui.click(operationOption!);
    await ui.click(screen.getByRole("button", { name: /保存字段/ }));

    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.update)).toHaveBeenCalledWith(
      63,
      expect.objectContaining({ section: "OPERATION" }),
    ));
  });

  it.each(["TEXT", "NUMBER", "DATE", "BOOLEAN", "SELECT", "MULTI_SELECT"] as const)(
    "逐一验证 %s 类型字段进入编辑态后可保存",
    async (fieldType) => {
      const field = makeField({
        id: 100 + ["TEXT", "NUMBER", "DATE", "BOOLEAN", "SELECT", "MULTI_SELECT"].indexOf(fieldType),
        field_key: `${fieldType.toLowerCase()}_field`,
        label: `${fieldType}编辑前`,
        field_type: fieldType,
        options: fieldType === "SELECT" || fieldType === "MULTI_SELECT"
          ? [{ value: "A", label: "A" }, { value: "B", label: "B" }]
          : null,
      });
      vi.mocked(orderFormFieldsApi).list.mockResolvedValue([field]);
      renderLight(<OrderFormFieldsPanel />, { user: "admin" });
      await screen.findByText(`${fieldType}编辑前`);

      await ui.click(screen.getByRole("button", { name: `编辑${field.label}` }));
      const labelInput = screen.getByLabelText("标签");
      await ui.clear(labelInput);
      await ui.type(labelInput, `${fieldType}编辑后`);
      await ui.click(screen.getByRole("button", { name: /保存字段/ }));

      await waitFor(() => expect(vi.mocked(orderFormFieldsApi).update).toHaveBeenCalledWith(
        field.id,
        expect.objectContaining({ label: `${fieldType}编辑后` }),
      ));
      const payload = vi.mocked(orderFormFieldsApi).update.mock.calls[0][1] as Partial<Field>;
      if (fieldType === "SELECT" || fieldType === "MULTI_SELECT") {
        expect(payload.options).toEqual([
          { value: "A", label: "A" },
          { value: "B", label: "B" },
        ]);
      } else {
        expect(payload.options).toBeUndefined();
      }
    },
  );

  it("编辑动态字典字段时省略选项", async () => {
    const field = makeField({ id: 131, field_key: "game_type", label: "游戏类型", field_type: "SELECT", options: null, locked: true, is_custom: false });
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([field]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("游戏类型");
    await ui.click(screen.getByRole("button", { name: "编辑游戏类型" }));
    await ui.click(screen.getByRole("button", { name: /保存字段/ }));
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(131, expect.objectContaining({ options: undefined })));
  });

  it("行内必填开关切换调用 update 并刷新", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 50, field_key: "vip", label: "VIP字段", required: false, is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("VIP字段");

    const toggle = screen.getByLabelText("必填_vip");
    expect(toggle).not.toBeChecked();
    await ui.click(toggle);

    await waitFor(() =>
      expect(vi.mocked(orderFormFieldsApi).update).toHaveBeenCalledWith(50, { required: true }),
    );
    expect(vi.mocked(orderFormFieldsApi).list.mock.calls.filter(([scope]) => scope === "HS")).toHaveLength(2);
  });

  it("已必填字段再次点击行内开关改为选填", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 51, field_key: "note", label: "备注字段", required: true, is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("备注字段");

    const toggle = screen.getByLabelText("必填_note");
    expect(toggle).toBeChecked();
    await ui.click(toggle);

    await waitFor(() =>
      expect(vi.mocked(orderFormFieldsApi).update).toHaveBeenCalledWith(51, { required: false }),
    );
  });

  it("删除自定义字段调用 remove", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 40, field_key: "c1", label: "自定义字段Z", locked: false, is_custom: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("自定义字段Z");

    await ui.click(screen.getByText("删除"));
    await ui.click(await screen.findByRole("button", { name: /确认删除/ }));

    await waitFor(() =>
      expect(vi.mocked(orderFormFieldsApi).remove).toHaveBeenCalledWith(40),
    );
  });
});

describe("OrderFormFieldsPanel 条件必填", () => {
  it("列表展示条件必填描述", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 70, field_key: "customer_source", label: "客户来源", field_type: "SELECT", options: [{ value: "其他", label: "其他" }, { value: "微信", label: "微信" }] }),
      makeField({
        id: 71,
        field_key: "customer_source_other",
        label: "其他来源",
        required: false,
        required_when: { field: "customer_source", op: "eq", values: ["其他"] },
      }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("其他来源");
    expect(screen.getByLabelText("条件_customer_source_other")).toHaveTextContent(
      "条件必填：客户来源 等于 其他",
    );
  });

  it("保存条件必填时提交 required_when 并把 required 置为 false", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 80, field_key: "customer_source", label: "客户来源", field_type: "SELECT", options: [{ value: "其他", label: "其他" }, { value: "微信", label: "微信" }] }),
      makeField({ id: 81, field_key: "other_source", label: "其他来源", required: true }),
    ]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("其他来源");

    await ui.click(screen.getByRole("button", { name: "编辑其他来源" }));
    // 依赖字段显示名称，提交仍使用原字段键。
    const depSelect = screen.getByLabelText("条件必填·依赖字段");
    await ui.click(depSelect);
    await ui.click(await screen.findByTitle("客户来源"));

    await ui.click(screen.getByRole("button", { name: /保存字段/ }));

    await waitFor(() => expect(vi.mocked(orderFormFieldsApi).update).toHaveBeenCalled());
    const [id, payload] = vi.mocked(orderFormFieldsApi).update.mock.calls[0];
    expect(id).toBe(81);
    expect(payload.required).toBe(false);
    expect(payload.required_when).toMatchObject({ field: "customer_source", op: "eq" });
  });
});

describe("OrderFormFieldsPanel 依赖防护", () => {
  it("停用被条件引用的字段失败时即时提示原因，不重载列表", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 90, field_key: "src", label: "来源字段", is_active: true, locked: false, is_custom: true }),
    ]);
    vi.mocked(orderFormFieldsApi).setActive.mockRejectedValue(
      new Error("字段「来源字段」被 1 个条件必填引用（「其他来源」），无法停用；请先解除这些字段的条件必填"),
    );
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("来源字段");
    const listCalls = vi.mocked(orderFormFieldsApi).list.mock.calls.length;

    await ui.click(screen.getByText("停用"));
    await ui.click(await screen.findByRole("button", { name: /确认/ }));

    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith(expect.stringContaining("请先解除")),
    );
    // 操作失败不触发重新拉取
    expect(vi.mocked(orderFormFieldsApi).list.mock.calls.length).toBe(listCalls);
  });

  it("删除被条件引用的字段失败时即时提示原因", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([
      makeField({ id: 91, field_key: "src2", label: "来源字段2", locked: false, is_custom: true }),
    ]);
    vi.mocked(orderFormFieldsApi).remove.mockRejectedValue(
      new Error("字段「来源字段2」被 1 个条件必填引用（「其他来源2」），无法删除；请先解除这些字段的条件必填"),
    );
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("来源字段2");

    await ui.click(screen.getByText("删除"));
    await ui.click(await screen.findByRole("button", { name: /确认删除/ }));

    await waitFor(() =>
      expect(message.error).toHaveBeenCalledWith(expect.stringContaining("无法删除")),
    );
    expect(vi.mocked(orderFormFieldsApi).remove).toHaveBeenCalledWith(91);
  });
});

describe("OrderFormFieldsPanel 字段键格式校验", () => {
  it("字段键含大写或非法字符时前端拦截、不提交（L1723）", async () => {
    vi.mocked(orderFormFieldsApi).list.mockResolvedValue([]);
    renderLight(<OrderFormFieldsPanel />, { user: "admin" });
    await screen.findByText("该表单暂无字段配置");

    await ui.type(screen.getByLabelText("字段键"), "TEST_FIELD");
    await ui.type(screen.getByLabelText("标签"), "测试字段");
    await ui.click(screen.getByRole("button", { name: /新增字段/ }));

    // 字段下方出现格式提示，且未发起任何创建请求
    expect(await screen.findByText("仅支持小写字母与下划线，且以小写字母开头")).toBeInTheDocument();
    expect(vi.mocked(orderFormFieldsApi).create).not.toHaveBeenCalled();
  });
});
