import { CustomerEditModal } from "@/customers/profiles/CustomerEditModal";
import { CustomerCreateModal } from "@/customers/profiles/CustomerCreateModal";
import { appMessage } from "@/shared/ui/appFeedback";
import { Form } from "antd";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/render";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi, customersApi } from "@/shared/api/customers.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import { seedOptionSets } from "@fixtures/optionSetsSeed";
import { resolveMockOnce } from "@fixtures/mock-api";
import { customerDetail, customerSummary, pageResponse } from "@fixtures/api-responses";
import { currentReportPeriod } from "@/shared/lib/reportPeriod";
import { updateListColumnScope } from "@/shared/lib/listColumns";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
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
vi.mock("@/customers/leads/CustomerLeadPanel", () => ({ CustomerLeadPanel: () => <div /> }));

const customerRows = vi.fn<(params?: Parameters<typeof customersApi.page>[0]) => Promise<import("@/shared/api/types/customers").Customer[]>>();

const customers = [
  {
    id: 1,
    customer_no: "CUS-0001",
    display_name: "张三",
    phone: "13800008888",
    wechat: "zhangsan",
    qq: "10001",
    status: "ACTIVE",
    created_at: "2026-10-18T09:00:00",
    extra_values: { credit_level: "优质", legacy_note: "早期客户" },
  },
  {
    id: 2,
    customer_no: "CUS-0002",
    display_name: "李四",
    phone: "13900009999",
    wechat: "",
    qq: "",
    status: "DISABLED",
    created_at: "2026-09-30T09:00:00",
    extra_values: {},
  },
];

const counterparties = [
  {
    id: 11,
    counterparty_no: "CP-0001",
    display_name: "同行甲",
    type: "PEER",
    contact_name: "李经理",
    phone: "136****6666",
    wechat: "peer_a",
    qq: "20001",
    status: "ACTIVE",
    created_by: "admin", creator_display_name: "档案登记人",
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(optionSetsApi.get).mockResolvedValue({ options: [{ value: "start_day", label: "16" }] } as never);
  seedOptionSets();
  vi.mocked(customerRows).mockResolvedValue(customers);
  vi.mocked(customersApi.options).mockResolvedValue(customers);
  vi.mocked(customersApi.page).mockImplementation(async (params) => {
    const items = await vi.mocked(customerRows)(params);
    return pageResponse(items, { limit: params?.limit ?? 10, offset: params?.offset ?? 0 });
  });
  vi.mocked(customersApi.summary).mockResolvedValue(customerSummary({ month_count: 1, today_count: 1 }));
  vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
  vi.mocked(orderFormFieldsApi.list).mockResolvedValue([]);
  vi.mocked(customersApi.detail).mockResolvedValue(customerDetail(customers[0], {
    overview: {
      order_count: 1,
      active_order_count: 1,
      completed_order_count: 0,
      cancelled_order_count: 0,
      last_trade_date: "2026-10-18",
      cumulative_profit: "250.00",
      installment_paid_total: "100.00",
      installment_receivable_total: "1000.00",
      installment_remaining_total: "900.00",
      overdue_period_count: 1,
    },
    business: [{
      order_id: 10,
      order_no: "HS-2026-0010",
      order_type: "HS",
      status: "ACTIVE",
      trade_date: "2026-10-18",
      roles: ["BUYER"],
    }],
    installments: [{
      id: 20,
      inst_no: "HS-2026-0010-INS01",
      order_id: 10,
      order_no: "HS-2026-0010",
      contract_type: "STOCK_SALE",
      status: "PENDING",
      display_status: "OVERDUE",
      principal: "1000.00",
      total_receivable: "1000.00",
      paid_amount: "100.00",
      remaining_amount: "900.00",
      overdue_periods: 1,
      first_due_on: "2026-10-17",
    }],
  }));
});
describe("CustomersPage：扩展字段（BAS-04）", () => {
  let ui: ReturnType<typeof userEvent.setup>;

  /** 扩展字段定义：MULTI_SELECT / SELECT / TEXT / 停用字段各一 */
  const liveFieldDefs = [
    {
      id: 1, order_type_code: "CUSTOMER", is_custom: true, locked: false,
      field_key: "game_category", label: "常玩品类", field_type: "MULTI_SELECT",
      options: [{ value: "王者荣耀", label: "王者荣耀" }, { value: "和平精英", label: "和平精英" }],
      required: false, sort_order: 10, is_active: true,
    },
    {
      id: 2, order_type_code: "CUSTOMER", is_custom: true, locked: false,
      field_key: "credit_level", label: "信用评级", field_type: "SELECT",
      options: [{ value: "优质", label: "优质" }, { value: "一般", label: "一般" }, { value: "观察", label: "观察" }, { value: "黑名单", label: "黑名单" }],
      required: false, sort_order: 20, is_active: true,
    },
    {
      id: 3, order_type_code: "CUSTOMER", is_custom: true, locked: false,
      field_key: "referrer", label: "转介绍人", field_type: "TEXT",
      options: null, required: false, sort_order: 30, is_active: true,
    },
    {
      id: 4, order_type_code: "CUSTOMER", is_custom: true, locked: false,
      field_key: "legacy_note", label: "历史备注", field_type: "TEXT",
      options: null, required: false, sort_order: 40, is_active: false,
    },
  ] as unknown as import("@/shared/api/types/forms").OrderFormField[];

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(liveFieldDefs);
  });

  it("列表按字段定义渲染扩展字段摘要列", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    expect(await screen.findByText(/信用评级：优质/)).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.list)).toHaveBeenCalledWith("CUSTOMER", true));
  });

  it("新建弹窗动态渲染扩展字段控件，提交时回传 extra_values", async () => {
    resolveMockOnce(vi.mocked(customersApi.create), { customer: { id: 3 }, duplicate_candidates: [] });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getByRole("button", { name: /新建/ }));
    await ui.type(await screen.findByLabelText("名字"), "王五");
    await ui.type(await screen.findByLabelText("转介绍人"), "老王");
    await ui.click(screen.getByRole("button", { name: /建\s*档/ }));
    await waitFor(() => expect(vi.mocked(customersApi.create)).toHaveBeenCalled());
    expect(vi.mocked(customersApi.create).mock.calls[0][0]).toMatchObject({ display_name: "王五", extra_values: { referrer: "老王" } });
  });

  it("新建客户带出配置的单选和多选默认值", async () => {
    const fields = liveFieldDefs.map((field) => field.field_key === "game_category" || field.field_key === "credit_level"
      ? { ...field, options: field.options?.map((item, index) => ({ ...item, is_default: index === 1 })) }
      : field);
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(fields);
    resolveMockOnce(vi.mocked(customersApi.create), { customer: { id: 3 }, duplicate_candidates: [] });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getByRole("button", { name: /新建/ }));
    await ui.type(await screen.findByLabelText("名字"), "王五");
    await ui.click(screen.getByRole("button", { name: /建\s*档/ }));
    await waitFor(() => expect(customersApi.create).toHaveBeenCalledWith(expect.objectContaining({
      extra_values: expect.objectContaining({ game_category: ["和平精英"], credit_level: "一般" }),
    })));
  });

  it("编辑客户时不把默认选项写入原本为空的字段", async () => {
    const def = { ...liveFieldDefs[1], options: liveFieldDefs[1].options?.map((item, index) => ({ ...item, is_default: index === 1 })) };
    const submit = vi.fn();
    const fieldConfigResource = { config: {}, ready: true, loading: false, error: null, retry: () => undefined };
    function Harness() {
      const [form] = Form.useForm();
      return <CustomerEditModal editTarget={{ ...customers[0], extra_values: {} } as never} activeDefs={[def]} fieldConfigResource={fieldConfigResource} editForm={form} onCancel={() => undefined} onSubmit={submit} />;
    }
    renderLight(<Harness />, { user: "admin" });
    await ui.click(await screen.findByRole("button", { name: "保存" }));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(submit.mock.calls[0][0].credit_level).toBeUndefined();
  });

  it.each([["新建", "必填"], ["编辑", "必填"], ["新建", "条件必填"], ["编辑", "条件必填"]])(
    "客户%s时自定义文本%s不接受纯空白", async (mode, requiredMode) => {
      const def = { ...liveFieldDefs[2], required: requiredMode === "必填",
        required_when: requiredMode === "条件必填" ? { field: "phone", op: "filled" as const } : null };
      const onSubmit = vi.fn();
      const fieldConfigResource = { config: {}, ready: true, loading: false, error: null, retry: () => undefined };
      function Harness() {
        const [form] = Form.useForm();
        return mode === "新建"
          ? <CustomerCreateModal createOpen activeDefs={[def]} fieldConfigResource={fieldConfigResource} form={form} onCancel={() => undefined} onSubmit={onSubmit} />
          : <CustomerEditModal editTarget={customers[0] as never} activeDefs={[def]} fieldConfigResource={fieldConfigResource} editForm={form} onCancel={() => undefined} onSubmit={onSubmit} />;
      }
      renderLight(<Harness />, { user: "admin" });
      if (mode === "新建") {
        await ui.type(await screen.findByLabelText("名字"), "客户甲");
        if (requiredMode === "条件必填") await ui.type(screen.getByLabelText("手机号"), "13800008888");
      }
      const field = await screen.findByLabelText("转介绍人");
      await ui.type(field, "   ");
      await ui.click(screen.getByRole("button", { name: mode === "新建" ? /建\s*档/ : "保存" }));
      await waitFor(() => expect(field).toHaveAttribute("aria-invalid", "true"));
      expect(onSubmit).not.toHaveBeenCalled();
    },
  );

  it("合作方自定义字段提交到 extra_values", async () => {
    const counterpartyFieldDefs = [{
      id: 101,
      order_type_code: "COUNTERPARTY",
      is_custom: true,
      locked: false,
      field_key: "settlement_note",
      label: "结算备注",
      field_type: "TEXT",
      options: null,
      required: false,
      sort_order: 10,
      is_active: true,
    }] as unknown as import("@/shared/api/types/forms").OrderFormField[];
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => (
      scope === "COUNTERPARTY" ? counterpartyFieldDefs : liveFieldDefs
    ) as never);
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);

    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getByRole("tab", { name: /合作方/ }));
    await ui.click(await screen.findByRole("button", { name: /新建合作方$/ }));
    await ui.type(await screen.findByLabelText("名称"), "同行乙");
    await ui.type(await screen.findByLabelText("结算备注"), "月结");
    await ui.click(screen.getByRole("button", { name: "建档" }));

    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalled());
    expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({
      display_name: "同行乙",
      extra_values: { settlement_note: "月结" },
    }));
  });

  it("客户编辑时把日期扩展字段回填到日期控件", async () => {
    const dateDef = {
      id: 201,
      order_type_code: "CUSTOMER",
      is_custom: true,
      locked: false,
      field_key: "birthday",
      label: "生日",
      field_type: "DATE",
      options: null,
      required: false,
      sort_order: 10,
      is_active: true,
    } as unknown as import("@/shared/api/types/forms").OrderFormField;
    function DateEditHarness() {
      const [editForm] = Form.useForm();
      return (
        <CustomerEditModal
          editTarget={{ ...customers[0], extra_values: { birthday: "2026-11-16" } } as never}
          activeDefs={[dateDef]}
          fieldConfigResource={{ config: {}, ready: true, loading: false, error: null, retry: () => undefined }}
          editForm={editForm}
          onCancel={() => undefined}
          onSubmit={() => undefined}
        />
      );
    }
    renderLight(
      <DateEditHarness />,
    );

    expect(await screen.findByLabelText("生日")).toHaveValue("2026-11-16");
  });

  it("列表和详情将扩展字段选项编码显示为配置名称，并保留未知历史值", async () => {
    const fields = liveFieldDefs.map((field) => field.field_key === "game_category"
      ? { ...field, options: [{ value: "game_1", label: "王者荣耀" }] }
      : field);
    const customer = { ...customers[0], extra_values: { game_category: ["game_1", "old_game"] } };
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(fields);
    vi.mocked(customerRows).mockResolvedValue([customer]);
    vi.mocked(customersApi.detail).mockResolvedValue(customerDetail(customer));
    renderLight(<CustomersPage />, { user: "admin" });
    expect(await screen.findByText(/常玩品类：王者荣耀、old_game/)).toBeInTheDocument();
    await ui.click(screen.getAllByRole("button", { name: /详\s*情/ })[0]);
    expect(await within(await screen.findByRole("dialog")).findByText("王者荣耀、old_game")).toBeInTheDocument();
  });

  it("详情抽屉展示扩展字段值，停用字段标注保留历史值", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详\s*情/ })[0]);
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("信用评级")).toBeInTheDocument();
    expect(within(drawer).getByText("优质")).toBeInTheDocument();
    expect(within(drawer).getByText("历史备注（已停用）")).toBeInTheDocument();
    expect(within(drawer).getByText("早期客户")).toBeInTheDocument();
  });

  it("扩展字段定义接口失败不阻断客户页渲染", async () => {
    vi.mocked(orderFormFieldsApi.list).mockRejectedValueOnce({ isAxiosError: true, message: "Network Error" });
    renderLight(<CustomersPage />, { user: "admin" });
    expect(await screen.findByText("CUS-0001")).toBeInTheDocument();
  });

  it("客户详情字段配置失败时可重试，不误报字段已删除", async () => {
    vi.mocked(orderFormFieldsApi.list).mockRejectedValue(new Error("配置暂不可用"));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详\s*情/ })[0]);
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/字段配置加载失败/)).toBeInTheDocument();
    expect(within(drawer).queryByText(/已删除|未配置扩展字段/)).not.toBeInTheDocument();
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(liveFieldDefs);
    await ui.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("信用评级")).toBeInTheDocument();
  });
});
