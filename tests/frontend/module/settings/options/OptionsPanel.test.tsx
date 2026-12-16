/** 设置选项字典及业务周期配置。 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { BusinessPeriodSettingsPanel } from "@/settings/config_center/business_rules/business_period/BusinessPeriodSettingsPanel";
import { OptionDictionarySection } from "@/settings/config_center/shared/OptionDictionarySection";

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

describe("OptionDictionarySection", () => {
  it("不可删除的业务状态仍可新增、停用和排序", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "OPEN", label: "待跟进" }] } as never);
    renderLight(<OptionDictionarySection code="WECHAT_FOLLOWUP_STATUS" title="微信跟进状态" allowDisable allowReorder allowDelete={false} />, { user: "admin" });
    const row = (await screen.findByText("待跟进")).closest("tr")!;
    expect(within(row).queryByRole("button", { name: "删除" })).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "停用" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "新增" })).toBeEnabled();
  });
  it("新增合作方类型只需填写名称", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [], used_values: [] } as never);
    vi.mocked(optionSetsApi.addItem).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<OptionDictionarySection code="COUNTERPARTY_TYPE" title="合作方类型" allowDisable allowDefault />, { user: "admin" });
    fireEvent.click(await screen.findByRole("button", { name: "新增" }));
    fireEvent.change(screen.getByPlaceholderText("请输入名称"), { target: { value: "合作商" } });
    expect(screen.queryAllByText("业务角色")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "保存合作方类型" }));
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("COUNTERPARTY_TYPE", "合作商"));
  });
  it.each(["STUDIO_EXPENSE_ITEM", "STUDIO_INCOME_ITEM"])("%s 已使用科目不能删除，未使用科目可删除", async (code) => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "used", label: "已使用" }, { value: "free", label: "未使用" }], used_values: ["used"] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    renderLight(<OptionDictionarySection code={code} title="科目" allowDisable />, { user: "admin" });
    const used = (await screen.findByText("已使用")).closest("tr")!;
    const free = screen.getByText("未使用").closest("tr")!;
    expect(within(used).getByRole("button", { name: "删除" })).toBeDisabled();
    expect(within(free).getByRole("button", { name: "删除" })).toBeEnabled();
  });
  it("编辑字典项时不能删除该项，取消后恢复", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "one", label: "选项甲" }, { value: "two", label: "选项乙" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="TEST_DICT" title="测试字典" />, { user: "admin" });
    const row = (await screen.findByText("选项甲")).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "编辑" }));
    expect(within(row).getByRole("button", { name: "删除" })).toBeDisabled();
    expect(within(screen.getByText("选项乙").closest("tr")!).getByRole("button", { name: "删除" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(within(row).getByRole("button", { name: "删除" })).toBeEnabled();
  });
  it("字典加载中和失败时不误显示空列表，重试后恢复", async () => {
    let reject!: (reason: Error) => void;
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.get).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }))
      .mockResolvedValueOnce({ options: [{ value: "one", label: "首保" }] } as never);
    renderLight(<OptionDictionarySection code="COMPENSATION_TYPE" title="包赔类型" description="字典" />, { user: "admin" });
    expect(screen.getByRole("status", { name: "正在加载数据" })).toBeInTheDocument();
    expect(screen.queryByText("暂无包赔类型")).not.toBeInTheDocument();
    await act(async () => reject(new Error("读取失败")));
    expect(await screen.findByText("读取失败")).toBeVisible();
    expect(screen.queryByText("包赔类型数据不可用，请点击重新加载")).toBeNull();
    expect(screen.getByRole("button", { name: "新增" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("首保")).toBeInTheDocument();
  });

  it.each(["LEAD_TYPE", "CUSTOMER_SOURCE"])("%s 支持默认、停用和上下移动", async (code) => {
    const options = [{ value: "A", label: "甲" }, { value: "B", label: "乙" }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code={code} title="配置项" allowDisable allowDefault />, { user: "admin" });
    const first = (await screen.findByText("甲")).closest("tr")!;
    await waitFor(() => expect(within(first).getByRole("checkbox", { name: "甲设为默认" })).toBeEnabled());
    fireEvent.click(within(first).getByRole("checkbox", { name: "甲设为默认" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith(code, {
      expected_options: options, options: [{ ...options[0], is_default: true }, { ...options[1], is_default: false }],
    }));
    await waitFor(() => expect(within(first).getByRole("button", { name: "停用" })).toBeEnabled());
    const ui = userEvent.setup({ pointerEventsCheck: 0 });
    await ui.click(within(first).getByRole("button", { name: "停用" }));
    await ui.click(await screen.findByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith(code, {
      expected_options: options, options: [{ ...options[0], disabled: true }, options[1]],
    }));
    await waitFor(() => expect(within(first).getByRole("button", { name: "下移" })).toBeEnabled());
    fireEvent.click(within(first).getByRole("button", { name: "下移" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith(code, {
      expected_options: options, options: [options[1], options[0]],
    }));
  });

  it("新增入口展开字典表单并可取消", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="CUSTOMER_SOURCE" title="客户来源" />, { user: "admin" });
    expect(await screen.findByPlaceholderText("请输入名称")).not.toBeVisible();
    const add = await screen.findByRole("button", { name: "新增" });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    expect(await screen.findByPlaceholderText("请输入名称")).toBeVisible();
    expect(screen.queryByRole("button", { name: "新增" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(await screen.findByPlaceholderText("请输入名称")).not.toBeVisible();
    expect(screen.getByRole("button", { name: "新增" })).toBeInTheDocument();
  });

  it("列表统一名称列和操作顺序", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "A", label: "甲" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="CUSTOMER_SOURCE" title="客户来源" allowDisable />, { user: "admin" });
    const row = (await screen.findByText("甲")).closest("tr")!;
    expect(screen.getByRole("columnheader", { name: "名称" })).toBeInTheDocument();
    expect(within(row).getAllByRole("button").map((button) => button.textContent)).toEqual(["上移", "下移", "编辑", "停用", "删除"]);
  });

  it("新增客户来源时可以设置默认", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(optionSetsApi.addItem).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="CUSTOMER_SOURCE" title="客户来源" allowDisable allowDefault />, { user: "admin" });
    const add = screen.getByRole("button", { name: "新增" });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    const input = await screen.findByPlaceholderText("请输入名称");
    fireEvent.change(input, { target: { value: "新来源" } });
    fireEvent.click(screen.getByRole("switch", { name: "默认" }));
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("CUSTOMER_SOURCE", "新来源", true));
  });

  it("客户自定义选项新增时可以替换默认项", async () => {
    const options = [{ value: "old", label: "旧项", is_default: true }];
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([{ id: 19, options }] as never);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(orderFormFieldsApi.update).mockResolvedValue(undefined as never);
    renderLight(<OptionDictionarySection code="field-19" title="信用评级" allowDisable allowDefault linkedField={{ field_id: 19, order_type_code: "CUSTOMER" }} />, { user: "admin" });
    const add = await screen.findByRole("button", { name: "新增" });
    await waitFor(() => expect(add).toBeEnabled());
    fireEvent.click(add);
    const input = screen.getByPlaceholderText("请输入名称");
    fireEvent.change(input, { target: { value: "新项" } });
    fireEvent.click(screen.getByRole("switch", { name: "默认" }));
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    await waitFor(() => expect(orderFormFieldsApi.update).toHaveBeenCalledWith(19, {
      expected_options: options,
      options: [{ ...options[0], is_default: false }, { value: "", label: "新项", is_default: true }],
    }));
  });

  it("新增选项时只提交名称，由后台分配编码", async () => {
    const addItem = vi.mocked(optionSetsApi.addItem).mockResolvedValue(undefined as never);
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="CUSTOMER_SOURCE" title="客户来源" description="字典" />, { user: "admin" });
    await waitFor(() => expect(screen.getByRole("button", { name: "新增" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "新增" }));
    const input = await screen.findByLabelText("客户来源");
    fireEvent.change(input, { target: { value: "微博" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    await waitFor(() => expect(addItem).toHaveBeenCalledWith("CUSTOMER_SOURCE", "微博"));
  });

  it("编辑名称时保留字典项原有编码", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({
      options: [{ value: "compensation_type_01", label: "首保" }],
    } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="COMPENSATION_TYPE" title="包赔类型" description="字典" />, { user: "admin" });
    await screen.findByText("首保");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const input = screen.getByLabelText("包赔类型");
    fireEvent.change(input, { target: { value: "首年保障" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("COMPENSATION_TYPE", {
      options: [{ value: "compensation_type_01", label: "首年保障" }],
      expected_options: [{ value: "compensation_type_01", label: "首保" }],
    }));
  });

  it("版本冲突重新加载后保留草稿并禁止将编辑误存为新增", async () => {
    vi.mocked(optionSetsApi.get)
      .mockResolvedValueOnce({ options: [{ value: "old", label: "旧项" }] } as never)
      .mockResolvedValue({ options: [{ value: "new", label: "新项" }] } as never);
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce(new Error("选项已被修改，请刷新后重试"));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="TEST_DICT" title="测试字典" description="字典" />, { user: "admin" });
    await screen.findByText("旧项");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const input = screen.getByLabelText("测试字典");
    fireEvent.change(input, { target: { value: "修改名称" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(await screen.findByText("选项已被修改，请刷新后重试")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /重新加载/ }));
    expect(await screen.findByText("新项")).toBeInTheDocument();
    expect(input).toHaveValue("修改名称");
    expect(screen.getByRole("button", { name: "保存测试字典" })).toBeDisabled();
    expect(screen.getByText(/请重新选择要编辑的选项/)).toBeVisible();
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(optionSetsApi.addItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("button", { name: "保存测试字典" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "新增" })).not.toBeInTheDocument();
  });

  it("其他页面修改字典后保留草稿并阻止误新增", async () => {
    vi.mocked(optionSetsApi.get)
      .mockResolvedValueOnce({ options: [{ value: "old", label: "旧项" }] } as never)
      .mockResolvedValue({ options: [{ value: "new", label: "新项" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="TEST_DICT" title="测试字典" description="字典" />, { user: "admin" });
    await screen.findByText("旧项");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const input = screen.getByLabelText("测试字典");
    fireEvent.change(input, { target: { value: "尚未保存" } });
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "hj.reference-data-changed", newValue: JSON.stringify({ resource: "optionSets", id: "other-tab" }) }));
    });
    expect(await screen.findByText("新项")).toBeInTheDocument();
    expect(input).toHaveValue("尚未保存");
    expect(screen.queryByRole("button", { name: "新增" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存测试字典" })).toBeDisabled();
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(optionSetsApi.addItem).not.toHaveBeenCalled();
  });

  it("刷新后重新选择同一项时保留编辑草稿", async () => {
    const options = [{ value: "one", label: "原名称" }];
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options } as never);
    vi.mocked(optionSetsApi.update).mockResolvedValue(undefined as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="TEST_DICT" title="测试字典" />, { user: "admin" });
    await screen.findByText("原名称");
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const input = screen.getByLabelText("测试字典");
    fireEvent.change(input, { target: { value: "保留的名称" } });
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "hj.reference-data-changed", newValue: JSON.stringify({ resource: "optionSets", id: "other-tab" }) })); });
    await waitFor(() => expect(screen.getByText(/请重新选择要编辑的选项/)).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(input).toHaveValue("保留的名称");
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("TEST_DICT", {
      expected_options: options, options: [{ value: "one", label: "保留的名称" }],
    }));
  });

  it("字典写入和刷新期间禁止再次提交及其他修改", async () => {
    let finishUpdate!: () => void;
    let finishReload!: (value: Awaited<ReturnType<typeof optionSetsApi.get>>) => void;
    const original = [{ value: "旧选项", label: "旧选项" }];
    vi.mocked(optionSetsApi.get).mockResolvedValueOnce({ options: original } as never)
      .mockReturnValueOnce(new Promise((resolve) => { finishReload = resolve; }));
    vi.mocked(optionSetsApi.addItem).mockReturnValue(new Promise((resolve) => { finishUpdate = () => resolve(undefined as never); }));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="TEST_DICT" title="测试字典" description="字典" />, { user: "admin" });
    await screen.findByText("旧选项");
    fireEvent.click(screen.getByRole("button", { name: "新增" }));
    const input = await screen.findByLabelText("测试字典");
    fireEvent.change(input, { target: { value: "新选项" } });
    const form = input.closest("form")!;
    await act(async () => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "新增" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上移" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "删除" })).toBeDisabled();
    await act(async () => { fireEvent.submit(form); });
    expect(optionSetsApi.addItem).toHaveBeenCalledTimes(1);
    await act(async () => finishUpdate());
    await waitFor(() => expect(optionSetsApi.get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "新增" })).toBeDisabled();
    await act(async () => finishReload({ options: [...original, { value: "新选项", label: "新选项" }] } as never));
    expect(await screen.findByText("新选项")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "新增" })).toBeEnabled());
  });

  it("读取失败时禁止覆盖字典，重试成功后保留已有选项", async () => {
    let rejectLoad!: (error: Error) => void;
    vi.mocked(optionSetsApi.get).mockReturnValueOnce(new Promise((_resolve, reject) => { rejectLoad = reject; }));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<OptionDictionarySection code="TEST_DICT" title="测试字典" description="字典" />, { user: "admin" });
    const input = await screen.findByLabelText("测试字典");
    expect(screen.getByRole("button", { name: "新增" })).toBeDisabled();
    await act(async () => rejectLoad(new Error("字典读取失败")));
    expect(await screen.findByText(/字典读取失败/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新增" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "新选项" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    expect(optionSetsApi.addItem).not.toHaveBeenCalled();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "原选项", label: "原选项" }] } as never);
    vi.mocked(optionSetsApi.addItem).mockResolvedValue(undefined as never);
    fireEvent.click(screen.getByRole("button", { name: /重新加载/ }));
    expect(await screen.findByText("原选项")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "新增" })).toBeEnabled());
    fireEvent.change(input, { target: { value: "新选项" } });
    await act(async () => { fireEvent.submit(input.closest("form")!); });
    await waitFor(() => expect(optionSetsApi.addItem).toHaveBeenCalledWith("TEST_DICT", "新选项"));
  });
});

describe("BusinessPeriodSettingsPanel", () => {
  it("当期设置编辑取消后恢复原起始日", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const edit = await screen.findByRole("button", { name: "编辑" });
    await waitFor(() => expect(edit).toBeEnabled());
    const input = screen.getByRole("spinbutton", { name: "每月起始日" });
    expect(input).toBeDisabled();
    fireEvent.click(edit);
    fireEvent.change(input, { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(input).toHaveValue("16");
    expect(input).toBeDisabled();
    expect(optionSetsApi.update).not.toHaveBeenCalled();
  });
  it("普通保存失败后保留输入并允许再次保存", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce(new Error("保存失败，请重试")).mockResolvedValueOnce(undefined as never);
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: "每月起始日" });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    expect(await screen.findByText("保存失败，请重试")).toBeInTheDocument();
    expect(input).toHaveValue("10");
    expect(input).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledTimes(2));
    expect(optionSetsApi.update).toHaveBeenLastCalledWith("BUSINESS_PERIOD", { options: [{ value: "start_day", label: "10" }], expected_options: [{ value: "start_day", label: "16" }] });
  });

  it("其他人修改周期后要求先重新加载", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockRejectedValueOnce({ isAxiosError: true, message: "conflict", response: { status: 409, data: { code: "VERSION_CONFLICT", message: "配置已被修改，请刷新" } } });
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: "每月起始日" });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    expect(await screen.findByText("配置已被修改，请刷新")).toBeInTheDocument();
    expect(input).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(input).toBeEnabled());
  });
  it("周期配置格式异常时禁止保存并可重新加载", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValueOnce({ options: [{ value: "start_day", label: "1e1" }] } as never)
      .mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    expect(await screen.findByText("当期起始日配置无效")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /重新加载/ }));
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "每月起始日" })).toHaveValue("16"));
    expect(screen.getByRole("button", { name: "编辑" })).toBeEnabled();
  });
  it("保存当期设置时显示进度并阻止重复提交", async () => {
    vi.clearAllMocks();
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockReturnValue(new Promise(() => {}));
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: "每月起始日" });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const form = input.closest("form")!;
    await act(async () => { fireEvent.submit(form); });
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledTimes(1));
    await act(async () => { fireEvent.submit(form); });
    expect(screen.getByRole("button", { name: /保存当期设置/ })).toHaveClass("ant-btn-loading");
    expect(input).toBeDisabled();
    expect(optionSetsApi.update).toHaveBeenCalledTimes(1);
  });
  it("保存每月起始日并更新统一周期", async () => {
    vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
    vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
    vi.mocked(optionSetsApi.update).mockResolvedValue(undefined as never);
    const changed = vi.fn();
    window.addEventListener("business-period-config-changed", changed);
    renderLight(<BusinessPeriodSettingsPanel />, { user: "admin" });
    const input = await screen.findByRole("spinbutton", { name: "每月起始日" });
    await waitFor(() => expect(input).toHaveValue("16"));
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByText("每月 16 日开始")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "10" } });
    fireEvent.blur(input);
    expect(await screen.findByText("每月 10 日开始")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存当期设置" }));
    await waitFor(() => expect(optionSetsApi.update).toHaveBeenCalledWith("BUSINESS_PERIOD", { options: [{ value: "start_day", label: "10" }], expected_options: [{ value: "start_day", label: "16" }] }));
    expect(changed).toHaveBeenCalled();
    window.removeEventListener("business-period-config-changed", changed);
  });
});
