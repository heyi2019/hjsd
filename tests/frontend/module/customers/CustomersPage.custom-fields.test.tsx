import { customerRows, customers } from "@fixtures/customers/customersPageSetup";
import { CustomerEditModal } from "@/customers/profiles/CustomerEditModal";
import { CustomerCreateModal } from "@/customers/profiles/CustomerCreateModal";
import { useCustomerLeadActions } from "@/customers/leads/useCustomerLeadActions";
import { Form } from "antd";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { leadsApi } from "@/shared/api/leads.api";
import { employeesApi } from "@/shared/api/org.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { resolveMockOnce } from "@fixtures/shared/api/mock-api";
import { customerDetail, pageResponse } from "@fixtures/shared/api/api-responses";
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api");
vi.mock("@/shared/api/wechat.api", () => ({ wechatApi: { latestCustomerFollowup: vi.fn().mockResolvedValue(null) } }));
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

  describe("需求跟进字段", () => {
    const lead = {
      id: 6, lead_no: "REQ0006", status: "OPEN", customer_id: 1, customer_display_name: "张三",
      request_type: "FIND_ACCOUNT", target: "找号", revision: "r1", followup_user_id: 1,
      next_followup_date: "2027-01-01", extra_values: { followup_user_id: "旧编码", next_followup_date: "旧约定" },
    };
    beforeEach(() => {
      vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([lead]));
      vi.mocked(leadsApi.summary).mockResolvedValue({ total_count: 1, open_count: 1 });
      vi.mocked(leadsApi.update).mockResolvedValue(lead);
      vi.mocked(employeesApi.list).mockResolvedValue([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]);
    });

    async function open(action: string, active: boolean) {
      vi.mocked(orderFormFieldsApi.list).mockImplementation(async scope => scope !== "LEAD" ? [] :
        ["followup_user_id", "next_followup_date"].map((key, index) => ({
          ...liveFieldDefs[2], id: index + 1, field_key: key, order_type_code: "LEAD",
          label: index ? "原约定" : "原编号", is_active: active, section: "EXTRA" as const,
        })));
      renderLight(<CustomersPage />, { user: "admin" });
      await ui.click(await screen.findByRole("tab", { name: "客户需求池" }));
      await ui.click(await screen.findByRole("button", { name: action }, { timeout: 15_000 }));
      return within(await screen.findByRole("dialog"));
    }

    it.each([true, false])("同名历史自定义字段启用状态为 %s 时，修改目标不改变系统跟进安排", async active => {
      const dialog = await open("编辑", active);
      const save = dialog.getByRole("button", { name: "保存资料" });
      await waitFor(() => expect(save).toBeEnabled());
      expect(dialog.getByLabelText("跟进人")).toBeVisible();
      expect(dialog.getByLabelText("下次跟进日期")).toHaveValue(lead.next_followup_date);
      if (active) {
        expect(dialog.getByLabelText("原编号")).toHaveValue("旧编码");
        expect(dialog.getByLabelText("原约定")).toHaveValue("旧约定");
      } else expect(dialog.queryByLabelText("原约定")).toBeNull();
      await ui.type(dialog.getByLabelText("需求目标"), "补充说明");
      await ui.click(save);
      await waitFor(() => expect(leadsApi.update).toHaveBeenCalledTimes(1));
      const [, payload] = vi.mocked(leadsApi.update).mock.calls[0];
      expect(payload.target).toBe("找号补充说明");
      expect(payload).not.toHaveProperty("followup_user_id");
      expect(payload).not.toHaveProperty("next_followup_date");
      if (active) expect(payload.extra_values).toEqual(lead.extra_values);
    });

    it("记跟进时可修改下次跟进日期，不受已停用的同名扩展字段影响", async () => {
      const dialog = await open("记跟进", false);
      await ui.type(dialog.getByLabelText("跟进内容"), "约定回访");
      const date = dialog.getByLabelText("下次跟进日期");
      await ui.clear(date);
      await ui.type(date, "2027-01-05{Enter}");
      await ui.click(dialog.getByRole("button", { name: "保存跟进" }));
      await waitFor(() => expect(leadsApi.followup).toHaveBeenCalledWith(6,
        expect.objectContaining({ note: "约定回访", next_followup_date: "2027-01-05" }), expect.any(String)));
    });

    it("编辑需求主动清空跟进人和日期时解除跟进安排", async () => {
      const dialog = await open("编辑", false);
      const save = dialog.getByRole("button", { name: "保存资料" });
      await waitFor(() => expect(save).toBeEnabled());
      const select = dialog.getByLabelText("跟进人").closest(".ant-select")!;
      await ui.click(select.querySelector(".ant-select-clear")!);
      await ui.click(dialog.getByLabelText("下次跟进日期").closest(".ant-picker")!.querySelector(".ant-picker-clear")!);
      await ui.click(save);
      await waitFor(() => expect(leadsApi.update).toHaveBeenCalledWith(6,
        expect.objectContaining({ followup_user_id: null, next_followup_date: null })));
    });

    it("需求更新跳过表单未渲染的跟进字段", async () => {
      let actions: ReturnType<typeof useCustomerLeadActions>;
      function Harness() {
        actions = useCustomerLeadActions({
          employeesReady: true, leadTypesReady: true, load: async () => {}, clearListError: vi.fn(),
        });
        return <Form form={actions.createForm} />;
      }
      renderLight(<Harness />, { user: "admin" });
      act(() => actions.openEdit(lead));
      await waitFor(() => expect(actions.configReady && !actions.customerSearch.loading).toBe(true));
      await act(() => actions.createLead({ target: "补充说明" }));
      const [, payload] = vi.mocked(leadsApi.update).mock.calls[0];
      expect(payload).not.toHaveProperty("followup_user_id");
      expect(payload).not.toHaveProperty("next_followup_date");
    });
  });

  it("客户列表与详情展示同一信用评级并保留停用字段历史值", async () => {
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    expect(await screen.findByText(/信用评级：优质/)).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.list)).toHaveBeenCalledWith("CUSTOMER", true));
    await ui.click(screen.getAllByRole("button", { name: /详\s*情/ })[0]);
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("信用评级")).toBeInTheDocument();
    expect(within(drawer).getByText("优质")).toBeInTheDocument();
    expect(within(drawer).getByText("历史备注（已停用）")).toBeInTheDocument();
    expect(within(drawer).getByText("早期客户")).toBeInTheDocument();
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
    await ui.type(await screen.findByLabelText("转介绍人"), "老王");
    await ui.click(screen.getByRole("button", { name: /建\s*档/ }));
    await waitFor(() => expect(customersApi.create).toHaveBeenCalledWith(expect.objectContaining({
      extra_values: expect.objectContaining({ game_category: ["和平精英"], credit_level: "一般", referrer: "老王" }),
    }), expect.any(String)));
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
    }), expect.any(String));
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


  it("客户详情字段配置失败时可重试，不误报字段已删除", async () => {
    vi.mocked(orderFormFieldsApi.list).mockRejectedValue(new Error("配置暂不可用"));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await ui.click(screen.getAllByRole("button", { name: /详\s*情/ })[0]);
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/字段配置加载失败/)).toBeInTheDocument();
    expect(within(drawer).queryByText(/已删除|未配置扩展字段/)).not.toBeInTheDocument();
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(liveFieldDefs);
    await ui.click(within(drawer).getAllByRole("button", { name: "重新加载" })[0]);
    expect(await within(drawer).findByText("信用评级")).toBeInTheDocument();
  });
});
