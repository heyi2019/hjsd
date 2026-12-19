/** 订单表单小组件：客户来源与支出明细字段路径。 */
import { useState } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished, beforeEach, describe, expect, it, vi } from "vitest";
import { Button, Form, type FormInstance } from "antd";
import { renderLight } from "@fixtures/shared/render";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { CustomerField } from "@/shared/forms/party-input/CustomerField";
import { CounterpartyField } from "@/shared/forms/party-input/CounterpartyField";
import { CustomerSection } from "@/business/shared/forms/CustomerSection";
import { customersApi, counterpartiesApi } from "@/shared/api/customers.api";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";
import { FinanceExpenseItems } from "@/business/shared/order-create/finance/FinanceExpenseItems";
import { InstallmentScheduleFields } from "@/business/shared/forms/InstallmentScheduleFields";
import { clearOptionSetsCache } from "@/shared/lib/optionSets";
import { optionSetsApi } from "@/shared/api/options.api";

vi.mock("@/shared/api/options.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/orders-api/order-form-fields");

beforeEach(() => {
  clearOptionSetsCache();
  seedOptionSets();
  seedOrderFormFields();
  vi.mocked(customersApi.options).mockResolvedValue([]);
  vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
});

it("分期计划未填写到期日时在对应日期旁显示错误", async () => {
  const onFinish = vi.fn();
  renderLight(<Form onFinish={onFinish}><InstallmentScheduleFields name="schedule" /><Button htmlType="submit">提交</Button></Form>, { user: "admin" });
  await userEvent.click(screen.getByRole("button", { name: "提交" }));
  const field = screen.getByLabelText("第 1 期到期日").closest(".form-field")!;
  expect(await within(field as HTMLElement).findByText("请选择到期日")).toBeVisible();
  expect(onFinish).not.toHaveBeenCalled();
});

describe("CustomerField：客户来源", () => {
  function Harness({ source }: { source?: string }) {
    const [form] = Form.useForm();
    const [submitted, setSubmitted] = useState(false);
    return <Form form={form} initialValues={{ customer_mode: "new", customer_input: { display_name: "客户", source } }} onFinish={() => setSubmitted(true)}>
      <CustomerField permission="order.create" />
      <Button htmlType="submit">提交</Button>
      {submitted && <span data-testid="submitted">已提交</span>}
    </Form>;
  }

  it("客户来源自动带出配置的默认项", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [{ id: 1, code: "CUSTOMER_SOURCE", label: "客户来源", group: "BUSINESS", editable: true,
      options: [{ value: "source_weibo", label: "微博", is_default: true }] }] });
    renderLight(<Harness />, { user: "admin" });
    expect(await screen.findByText("微博", { selector: ".ant-select-selection-item" })).toBeVisible();
  });

  it("已有客户来源时不被默认值覆盖", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [{ id: 1, code: "CUSTOMER_SOURCE", label: "客户来源", group: "BUSINESS", editable: true,
      options: [{ value: "weibo", label: "微博", is_default: true }, { value: "xhs", label: "小红书" }] }] });
    renderLight(<Harness source="xhs" />, { user: "admin" });
    expect(await screen.findByText("小红书", { selector: ".ant-select-selection-item" })).toBeVisible();
  });

  it("来源字典缺失时不能提交", async () => {
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [] });
    renderLight(<Harness source="old" />, { user: "admin" });
    await screen.findByText("选项词典不存在，请重新加载");
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    await screen.findByText("客户来源字典不可用，请重新加载");
    expect(screen.queryByTestId("submitted")).toBeNull();
  });

  it("来源选项按配置使用，不显示其他来源输入框", async () => {
    const user = userEvent.setup();
    renderLight(<Harness />, { user: "admin" });
    await user.click(screen.getByLabelText("客户来源"));
    await user.click(await screen.findByRole("option", { name: "其他" }));
    expect(screen.queryByLabelText("其他来源")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(screen.getByTestId("submitted")).toBeInTheDocument());
  });
});

it.each(["客户", "合作方"])("手机按名称搜索%s、重新加载并选中档案", async (label) => {
  const original = vi.mocked(window.matchMedia).getMockImplementation()!;
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...original(query), matches: query.includes("max-width: 640px") }));
  onTestFinished(() => { media.mockRestore(); });
  const user = userEvent.setup();
  const lookup = vi.fn().mockRejectedValueOnce(new Error("搜索中断"))
    .mockResolvedValue([{ id: 8, customer_no: "KH0008", counterparty_no: "CP0008", display_name: "测试" }]);
  const search = async (keyword?: string) => keyword === "测试" ? lookup() : [];
  vi.mocked(customersApi.options).mockImplementation(search);
  vi.mocked(counterpartiesApi.options).mockImplementation((_type, keyword) => search(keyword));
  renderLight(<Form>{label === "客户" ? <CustomerField permission="order.create" />
    : <CounterpartyField required={false} permission="order.create" />}</Form>, { user: "admin" });
  const input = screen.getByLabelText(label);
  await user.type(input, "测试");
  await user.click(await screen.findByRole("button", { name: "重新加载" }));
  const code = label === "客户" ? "KH0008" : "CP0008";
  expect(await screen.findByRole("option", { name: code + " · 测试" })).toBeVisible();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(input).toHaveValue("测试");
  expect(input).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("option", { name: code + " · 测试" }));
  expect(input.closest(".ant-select")).toHaveTextContent(code + " · 测试");
  expect(input).toHaveAttribute("aria-expanded", "false");
});

it("手机客户搜索向上展示结果并可直接新建", async () => {
  const originalMatchMedia = vi.mocked(window.matchMedia).getMockImplementation()!;
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...originalMatchMedia(query), matches: query.includes("max-width: 640px") }));
  vi.mocked(customersApi.options).mockResolvedValue([]);
  try {
    renderLight(<Form><CustomerField permission="order.create" /></Form>, { user: "admin" });
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("客户"));
    await user.type(screen.getByLabelText("客户"), "新客户");
    const create = await screen.findByRole("button", { name: "新建客户：新客户" });
    expect(create.closest(".ant-select-dropdown")).toHaveClass("ant-select-dropdown-placement-topLeft");
    await user.click(create);
    expect(screen.getByLabelText("客户名称")).toHaveValue("新客户");
  } finally {
    media.mockRestore();
  }
});

it("手机合作方搜索向上展示结果并可直接新建", async () => {
  const originalMatchMedia = vi.mocked(window.matchMedia).getMockImplementation()!;
  const media = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ ...originalMatchMedia(query), matches: query.includes("max-width: 640px") }));
  vi.mocked(counterpartiesApi.options).mockResolvedValue([]);
  try {
    renderLight(<Form><CounterpartyField required={false} permission="order.create" /></Form>, { user: "admin" });
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("合作方"));
    await user.type(screen.getByLabelText("合作方"), "新合作方");
    const create = await screen.findByRole("button", { name: "新建合作方：新合作方" });
    expect(create.closest(".ant-select-dropdown")).toHaveClass("ant-select-dropdown-placement-topLeft");
    await user.click(create);
    expect(screen.getByLabelText("合作方名称")).toHaveValue("新合作方");
  } finally {
    media.mockRestore();
  }
});

it("选择已有客户时提示资料加载，加载完成后关闭提示", async () => {
  let finish!: (value: Awaited<ReturnType<typeof customersApi.get>>) => void;
  vi.mocked(customersApi.get).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  renderLight(<Form initialValues={{ customer_id: 1 }}><CustomerSection createPermission="customer.create" /></Form>, { user: "admin" });
  expect(await screen.findByRole("status")).toHaveTextContent("正在加载客户资料");
  await act(async () => finish({ id: 1, customer_no: "CUS0001", display_name: "客户" } as never));
  await waitFor(() => expect(screen.queryByText("正在加载客户资料")).toBeNull());
});

describe("FinanceExpenseItems：支出明细字段", () => {
  let ui: ReturnType<typeof userEvent.setup>;

  function renderFeeForm() {
    let formRef: FormInstance | null = null;
    function Harness() {
      const [form] = Form.useForm();
      formRef = form;
      return (
        <Form form={form}>
        <FinanceExpenseItems />
        </Form>
      );
    }
    const utils = renderLight(<Harness />, { user: "admin" });
    return { ...utils, getForm: () => formRef as FormInstance };
  }

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
  });

  it("点击增加支出只追加金额和备注字段", async () => {
    const { getForm } = renderFeeForm();
    await ui.click(screen.getByText("+ 增加支出"));
    const list = getForm().getFieldValue("expense_items");
    expect(Array.isArray(list) && list.length === 1).toBe(true);
    expect(screen.getByPlaceholderText("金额")).toBeInTheDocument();
    expect(screen.getByText("支出备注")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("可选填")).toBeInTheDocument();
    expect(screen.queryByText("中介费")).toBeNull();
    expect(screen.queryByText("资金账户")).toBeNull();
    expect(screen.queryByText("支出名称")).not.toBeInTheDocument();
  });

  it("已添加的零元支出不能静默提交，正数可以通过", async () => {
    const { getForm } = renderFeeForm();
    await ui.click(screen.getByText("+ 增加支出"));
    await ui.type(screen.getByPlaceholderText("金额"), "0");
    await act(async () => {
      await expect(getForm().validateFields()).rejects.toMatchObject({
        errorFields: [expect.objectContaining({ name: ["expense_items", 0, "amount"] })],
      });
    });
    await ui.clear(screen.getByPlaceholderText("金额"));
    await ui.type(screen.getByPlaceholderText("金额"), "0.01");
    await act(async () => {
      await expect(getForm().validateFields()).resolves.toMatchObject({ expense_items: [{ amount: "0.01" }] });
    });
  });
});
