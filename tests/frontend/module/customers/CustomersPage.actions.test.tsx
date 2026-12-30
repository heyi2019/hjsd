import { customerRows } from "@fixtures/customers/customersPageSetup";
import { appMessage } from "@/shared/ui/appFeedback";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { CustomersPage } from "@/customers/CustomersPage";

import * as sessionApi from "@/shared/api/client";
import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { customersApi } from "@/shared/api/customers.api";
import { leadsApi } from "@/shared/api/leads.api";
import { wechatApi } from "@/shared/api/wechat.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { seedOptionSets } from "@fixtures/shared/seeds/optionSetsSeed";
import { customerDetail, pageResponse } from "@fixtures/shared/api/api-responses";

async function changeAndFlushMergeSearch(input: HTMLElement, value: string) {
  vi.useFakeTimers();
  try {
    fireEvent.change(input, { target: { value } });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  } finally {
    vi.useRealTimers();
  }
}
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/leads.api");
vi.mock("@/shared/api/wechat.api");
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


describe("CustomersPage：行内动作", () => {
  let ui: ReturnType<typeof userEvent.setup>;

  beforeEach(() => {
    ui = userEvent.setup({ pointerEventsCheck: 0 });
  });


  const fieldDefs = [
    { id: 1, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "game_category", label: "常玩品类", field_type: "MULTI_SELECT", options: [{ value: "王者荣耀", label: "王者荣耀" }, { value: "和平精英", label: "和平精英" }], required: false, sort_order: 10, is_active: true },
    { id: 2, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "credit_level", label: "信用评级", field_type: "SELECT", options: [{ value: "优质", label: "优质" }, { value: "一般", label: "一般" }, { value: "观察", label: "观察" }, { value: "黑名单", label: "黑名单" }], required: false, sort_order: 20, is_active: true },
    { id: 3, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "referrer", label: "转介绍人", field_type: "TEXT", options: null, required: false, sort_order: 30, is_active: true },
    { id: 4, order_type_code: "CUSTOMER", is_custom: true, locked: false, field_key: "legacy_note", label: "历史备注", field_type: "TEXT", options: null, required: false, sort_order: 40, is_active: false },
  ] as unknown as import("@/shared/api/types/forms").OrderFormField[];

  const customers = [
    { id: 1, revision: "source", customer_no: "CUS-0001", display_name: "张三", contact_name: "张", phone: "138", wechat: "z", qq: "1", status: "ACTIVE", note: "老客户", extra_values: { credit_level: "优质" } },
    { id: 2, revision: "target", customer_no: "CUS-0002", display_name: "李四", contact_name: "李", phone: "139", wechat: "", qq: "2", status: "ACTIVE", note: "", extra_values: {} },
    { id: 3, customer_no: "CUS-0003", display_name: "王五", contact_name: "", phone: "", wechat: "", qq: "", status: "DISABLED", note: "", extra_values: {} },
  ];
  const counterparties = [
    { id: 11, revision: "party1", counterparty_no: "CP-0001", display_name: "同行甲", type: "PEER", contact_name: "李经理", phone: "136", wechat: "peer_a", qq: "20001", status: "ACTIVE" },
  ];
  const detail = {
    customer: customers[0],
    overview: { order_count: 1, active_order_count: 1, completed_order_count: 0, cancelled_order_count: 0, last_trade_date: "2026-10-18", cumulative_profit: "250.00", installment_paid_total: "100.00", installment_receivable_total: "1000.00", installment_remaining_total: "900.00", overdue_period_count: 1 },
    business: [{ order_id: 10, order_no: "HS-2026-0010", order_type: "HS", status: "ACTIVE", trade_date: "2026-10-18", roles: ["BUYER"] }],
    installments: [{ id: 20, inst_no: "HS-2026-0010-INS01", order_id: 10, order_no: "HS-2026-0010", contract_type: "STOCK_SALE", status: "PENDING", display_status: "OVERDUE", principal: "1000.00", total_receivable: "1000.00", paid_amount: "100.00", remaining_amount: "900.00", overdue_periods: 1, first_due_on: "2026-10-17" }],
    audit: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    seedOptionSets();
    vi.mocked(customerRows).mockResolvedValue(customers as unknown as never);
    vi.mocked(customersApi.options).mockResolvedValue(customers.filter((item) => item.status === "ACTIVE"));
    vi.mocked(customersApi.page).mockImplementation(async (params) => {
      const items = await vi.mocked(customerRows)(params);
      return pageResponse(items, { limit: params?.limit ?? 10, offset: params?.offset ?? 0 });
    });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(orderFormFieldsApi.list).mockResolvedValue(fieldDefs as unknown as never);
    vi.mocked(customersApi.detail).mockResolvedValue(detail as unknown as never);
    vi.mocked(leadsApi.page).mockResolvedValue(pageResponse([]));
    vi.mocked(wechatApi.latestCustomerFollowup).mockResolvedValue(null);
    vi.mocked(counterpartiesApi.get).mockResolvedValue(counterparties[0] as unknown as never);
  });

  describe("CustomersPage：客户与合作方操作流", () => {
    it("合并弹窗重开后忽略上一次迟到的客户名单", async () => {
      let finishFirst!: (value: Awaited<ReturnType<typeof customersApi.options>>) => void;
      const first = new Promise<Awaited<ReturnType<typeof customersApi.options>>>((resolve) => { finishFirst = resolve; });
      let candidateRequests = 0;
      vi.mocked(customersApi.options).mockImplementation(async () => {
        candidateRequests += 1;
        return candidateRequests === 1 ? first : [customers[1]];
      });
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001", {}, { timeout: 15_000 });
      const trigger = screen.getAllByRole("button", { name: "更多客户操作" })[0];
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      trigger.focus();
      await ui.keyboard("{Enter}");
      expect(screen.getAllByRole("button", { name: "更多客户操作" })[0]).toHaveAttribute("aria-expanded", "true");
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      const dialog = await screen.findByRole("dialog");
      await ui.click(dialog.querySelector(".ant-modal-close") as Element);
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      await waitFor(() => expect(candidateRequests).toBe(2));
      await act(async () => { finishFirst([{ ...customers[0], id: 3, customer_no: "CUS-0003", display_name: "旧名单" }]); await first; });
      const reopened = await screen.findByRole("dialog");
      await ui.click(reopened.querySelector(".ant-select-selector") as Element);
      expect(await screen.findByText("CUS-0002 李四", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
      expect(screen.queryByText("CUS-0003 旧名单", { selector: ".ant-select-item-option-content" })).not.toBeInTheDocument();
    });
    it("合并客户候选数据异常时提示并可重试", async () => {
      vi.mocked(customersApi.options).mockResolvedValueOnce({} as never).mockResolvedValueOnce([customers[1]]);
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001", {}, { timeout: 15_000 });
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      const modal = await screen.findByRole("dialog");
      expect(modal.querySelector("form")).toHaveAttribute("data-form-purpose", "merge");
      expect(await within(modal).findByText("客户选项数据不完整，请重新加载")).toBeVisible();
      await ui.click(within(modal).getByRole("button", { name: "重新加载" }));
      await ui.click(modal.querySelector(".ant-select-selector") as Element);
      expect(await screen.findByText("CUS-0002 李四", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    });
    it("合并客户可按名称搜索候选", async () => {
      vi.mocked(customersApi.options).mockImplementation(async (keyword) => keyword === "李四" ? [{ ...customers[1], contact_hint: "尾号1234" }] : [{ ...customers[1], display_name: "旧候选" }]);
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      const modal = await screen.findByRole("dialog");
      const input = within(modal).getByLabelText("目标客户（需为有效客户）", { selector: "input" });
      await ui.click(input);
      await screen.findByText("CUS-0002 旧候选", { selector: ".ant-select-item-option-content" });
      fireEvent.change(input, { target: { value: "李四" } });
      expect(screen.queryByText("CUS-0002 旧候选", { selector: ".ant-select-item-option-content" })).toBeNull();
      await ui.click(await screen.findByText("CUS-0002 李四 · 尾号1234"));
      expect(await within(modal).findByText(/将 CUS-0001 .* 并入 CUS-0002 李四，保留 CUS-0002 李四/)).toBeVisible();
    });

    it("合并候选搜索失败后可使用原搜索词重新加载", async () => {
      vi.mocked(customersApi.options).mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("候选加载失败"))
        .mockResolvedValueOnce([customers[1]]);
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      const modal = await screen.findByRole("dialog");
      const input = within(modal).getByLabelText("目标客户（需为有效客户）", { selector: "input" });
      await ui.click(input);
      await changeAndFlushMergeSearch(input, "李四");
      expect(await within(modal).findByText("候选加载失败")).toBeVisible();
      await ui.click(within(modal).getByRole("button", { name: "重新加载" }));
      await waitFor(() => expect(customersApi.options).toHaveBeenLastCalledWith("李四", false, true));
      await waitFor(() => expect(within(modal).queryByText("候选加载失败")).not.toBeInTheDocument());
      await ui.click(within(modal).getByLabelText("目标客户（需为有效客户）", { selector: "input" }));
      expect(await screen.findByText("CUS-0002 李四", { selector: ".ant-select-item-option-content" })).toBeInTheDocument();
    });
    it.each(["客户", "合作方"])("%s连续编辑时只提交当前档案及其版本", async (kind) => {
      const customer = kind === "客户";
      const partner = { ...counterparties[0], id: 12, counterparty_no: "CP-0002", display_name: "同行乙", phone: "135", note: "乙方" };
      const current = { ...(customer ? customers[1] : partner), revision: "第二版" };
      vi.mocked(customersApi.detail).mockImplementation(async id =>
        customerDetail(id === 1 ? customers[0] : { ...customers[1], revision: current.revision }));
      vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([counterparties[0], { ...partner, revision: current.revision }]));
      renderLight(<CustomersPage />, { user: "admin" });
      if (!customer) await ui.click(await screen.findByRole("tab", { name: /合作方/ }));
      const edit = async (index: number) => {
        const code = (customer ? "CUS-000" : "CP-000") + index;
        const row = (await screen.findByText(code, {}, { timeout: 10_000 })).closest("tr")!;
        await ui.click(within(row).getByRole("button", { name: customer ? "详情" : "编辑" }));
        if (customer) await ui.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "编辑" }));
        return within(await screen.findByRole("dialog", { name: new RegExp(code) }));
      };
      const first = await edit(1);
      expect(first.getByLabelText("手机号")).toHaveValue(customer ? "138" : "136");
      await ui.click(first.getByRole("button", { name: /Close|关闭/ }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const second = await edit(2);
      expect(second.getByLabelText(customer ? "名字" : "名称")).toHaveValue(current.display_name);
      expect(second.getByLabelText("手机号")).toHaveValue(current.phone);
      expect(second.getByLabelText(customer ? "客户备注" : "备注")).toHaveValue(current.note);
      if (customer) expect(second.queryByText("优质")).toBeNull();
      await ui.click(second.getByRole("button", { name: "保存" }));
      await waitFor(() => expect(customer ? customersApi.patch : counterpartiesApi.patch)
        .toHaveBeenCalledWith(current.id, expect.objectContaining({
          display_name: current.display_name, phone: current.phone, expected_revision: current.revision,
        })));
    });

    it.each(["客户", "合作方"])("%s放弃新建后再次建档不保留上次输入", async (kind) => {
      renderLight(<CustomersPage />, { user: "admin" });
      if (kind === "合作方") await ui.click(await screen.findByRole("tab", { name: /合作方/ }));
      const open = async () => {
        const button = await screen.findByRole("button", { name: "新建" + kind });
        await waitFor(() => expect(button).toBeEnabled());
        await ui.click(button);
        return within(await screen.findByRole("dialog"));
      };
      const label = kind === "客户" ? "名字" : "名称";
      const modal = await open();
      await ui.type(modal.getByLabelText(label), "待建档");
      await ui.type(modal.getByLabelText("手机号"), "13000000000");
      await ui.click(modal.getByRole("button", { name: /Close|关闭/ }));
      await ui.click(await screen.findByRole("button", { name: "放弃修改" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      const next = await open();
      expect(next.getByLabelText(label)).toHaveValue("");
      expect(next.getByLabelText("手机号")).toHaveValue("");
    });

    it("H5 新建合作方可以从底部建档按钮提交当前表单", async () => {
      const media = window.matchMedia("(max-width: 640px)");
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...media, media: query, matches: query.includes("(max-width: 640px)"),
      }));
      vi.mocked(counterpartiesApi.create).mockResolvedValueOnce(counterparties[0] as never);
      renderLight(<CustomersPage />, { user: "admin" });
      await ui.click(await screen.findByRole("tab", { name: /合作方/ }));
      const openForm = await within(screen.getByRole("tabpanel")).findByRole("button", { name: "新建" });
      await waitFor(() => expect(openForm).toBeEnabled());
      await ui.click(openForm);
      const modal = await screen.findByRole("dialog");
      await ui.type(within(modal).getByLabelText("名称"), "新建合作方草稿");
      expect(modal.querySelector(".ant-modal-footer")).toBeNull();
      expect(modal.closest(".h5-sheet-adaptive")).toBeInTheDocument();
      const submit = within(modal).getByRole("button", { name: "建档" });
      expect(submit.closest("form")).toBe(within(modal).getByLabelText("名称").closest("form"));
      await ui.click(submit);
      await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ display_name: "新建合作方草稿" }), expect.any(String),
      ));
    });

    it("客户建档请求未完成时不能重复提交", async () => {
      let finish!: (value: Awaited<ReturnType<typeof customersApi.create>>) => void;
      const pending = new Promise<Awaited<ReturnType<typeof customersApi.create>>>((resolve) => { finish = resolve; });
      vi.mocked(customersApi.create).mockReturnValueOnce(pending);
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getByRole("button", { name: "新建客户" }));
      const modal = await screen.findByRole("dialog");
      await ui.type(within(modal).getByLabelText("名字"), "测试客户");
      const button = within(modal).getByRole("button", { name: "建档" });
      await ui.click(button);
      await waitFor(() => expect(customersApi.create).toHaveBeenCalledTimes(1));
      expect(within(modal).getByLabelText("名字")).toBeDisabled();
      expect(within(modal).queryByRole("button", { name: "Close" })).toBeNull();
      await ui.keyboard("{Escape}");
      expect(modal).toBeVisible();
      await ui.click(button);
      expect(customersApi.create).toHaveBeenCalledTimes(1);
      await act(async () => { finish({ customer: customers[0], duplicate_candidates: [] } as never); await pending; });
    });

    it("合作方建档请求未完成时不能重复提交", async () => {
      let finish!: (value: Awaited<ReturnType<typeof counterpartiesApi.create>>) => void;
      const pending = new Promise<Awaited<ReturnType<typeof counterpartiesApi.create>>>((resolve) => { finish = resolve; });
      vi.mocked(counterpartiesApi.create).mockReturnValueOnce(pending);
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getByRole("tab", { name: /合作方/ }));
      await ui.click(await screen.findByRole("button", { name: "新建合作方" }));
      const modal = await screen.findByRole("dialog");
      await ui.type(within(modal).getByLabelText("名称"), "测试合作方");
      const button = within(modal).getByRole("button", { name: "建档" });
      await ui.click(button);
      await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledTimes(1));
      expect(within(modal).getByLabelText("名称")).toBeDisabled();
      expect(within(modal).queryByRole("button", { name: "Close" })).toBeNull();
      await ui.keyboard("{Escape}");
      expect(modal).toBeVisible();
      await ui.click(button);
      expect(counterpartiesApi.create).toHaveBeenCalledTimes(1);
      await act(async () => { finish(counterparties[0] as never); await pending; });
    });

    it.each(["客户", "合作方"])("%s编辑保存期间不能关闭弹窗", async (kind) => {
      let finish!: (value: never) => void;
      const pending = new Promise<never>((resolve) => { finish = resolve; });
      if (kind === "客户") vi.mocked(customersApi.patch).mockReturnValueOnce(pending);
      else {
        vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
        vi.mocked(counterpartiesApi.patch).mockReturnValueOnce(pending);
      }
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      if (kind === "客户") {
        await ui.click((await screen.findAllByRole("button", { name: /详情/ }))[0]);
        await ui.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /编辑/ }));
      } else {
        await ui.click(screen.getByRole("tab", { name: /合作方/ }));
        await screen.findByText("CP-0001");
        await ui.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "编辑" }));
      }
      const title = kind === "客户" ? "编辑客户 · CUS-0001" : "编辑合作方 · CP-0001";
      const modal = (await screen.findByText(title)).closest("[role=dialog]") as HTMLElement;
      await ui.click(within(modal).getByRole("button", { name: "保存" }));
      const request = kind === "客户" ? customersApi.patch : counterpartiesApi.patch;
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      expect(within(modal).getByLabelText(kind === "客户" ? "名字" : "名称")).toBeDisabled();
      expect(within(modal).queryByRole("button", { name: "Close" })).toBeNull();
      await ui.keyboard("{Escape}");
      expect(modal).toBeVisible();
      await act(async () => { finish({} as never); await pending; });
    });
    it("新建客户失败在弹窗显示原因", async () => {
      vi.mocked(customersApi.create).mockRejectedValueOnce(new Error("客户建档失败"));
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getByRole("button", { name: "新建客户" }));
      const modal = await screen.findByRole("dialog");
      await ui.type(within(modal).getByLabelText("名字"), "待建客户");
      await ui.click(within(modal).getByRole("button", { name: "建档" }));
      expect(await within(modal).findByText(/客户建档失败/)).toBeVisible();
      expect(within(modal).getByLabelText("名字")).toHaveValue("待建客户");
    });

    it("新建合作方失败在弹窗显示原因", async () => {
      vi.mocked(counterpartiesApi.create).mockRejectedValueOnce(new Error("合作方建档失败"));
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getByRole("tab", { name: /合作方/ }));
      await ui.click(await screen.findByRole("button", { name: "新建合作方" }));
      const modal = await screen.findByRole("dialog");
      await ui.type(within(modal).getByLabelText("名称"), "待建合作方");
      await ui.click(within(modal).getByRole("button", { name: "建档" }));
      expect(await within(modal).findByText(/合作方建档失败/)).toBeVisible();
      expect(within(modal).getByLabelText("名称")).toHaveValue("待建合作方");
    });
    it("客户编辑失败在弹窗显示原因并可重试", async () => {
      vi.mocked(customersApi.patch).mockRejectedValueOnce(new Error("客户保存失败"));
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click((await screen.findAllByRole("button", { name: /详情/ }))[0]);
      await ui.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /编辑/ }));
      const modal = (await screen.findByText("编辑客户 · CUS-0001")).closest(".ant-modal-content") as HTMLElement;
      await ui.clear(within(modal).getByLabelText("名字"));
      await ui.type(within(modal).getByLabelText("名字"), "新名字");
      await ui.click(within(modal).getByRole("button", { name: "保存" }));
      expect(await within(modal).findByText(/客户保存失败/)).toBeVisible();
      expect(within(modal).getByLabelText("名字")).toHaveValue("新名字");
      await ui.click(within(modal).getByRole("button", { name: "保存" }));
      await waitFor(() => expect(customersApi.patch).toHaveBeenCalledTimes(2));
      expect(customersApi.patch).toHaveBeenLastCalledWith(1, expect.objectContaining({ display_name: "新名字" }));
    });

    it("合作方编辑失败在弹窗显示原因并可重试", async () => {
      vi.mocked(counterpartiesApi.patch).mockRejectedValueOnce(new Error("合作方保存失败"));
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getByRole("tab", { name: /合作方/ }));
      await ui.click(within(await screen.findByRole("tabpanel")).getByRole("button", { name: "编辑" }));
      const modal = (await screen.findByText("编辑合作方 · CP-0001")).closest(".ant-modal-content") as HTMLElement;
      await ui.clear(within(modal).getByLabelText("名称"));
      await ui.type(within(modal).getByLabelText("名称"), "合作方新名称");
      await ui.click(within(modal).getByRole("button", { name: "保存" }));
      expect(await within(modal).findByText(/合作方保存失败/)).toBeVisible();
      expect(within(modal).getByLabelText("名称")).toHaveValue("合作方新名称");
      await ui.click(within(modal).getByRole("button", { name: "保存" }));
      await waitFor(() => expect(counterpartiesApi.patch).toHaveBeenCalledTimes(2));
      expect(counterpartiesApi.patch).toHaveBeenLastCalledWith(11, expect.objectContaining({ display_name: "合作方新名称" }));
    });
    it("拉黑 ACTIVE 客户：确认后调用 setStatus(DISABLED) 并提示", async () => {
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
      await ui.click(await screen.findByRole("button", { name: /拉\s*黑/ }));
      const confirm = await screen.findByRole("button", { name: /确\s*定|确\s*认/ });
      await ui.click(confirm);
      await waitFor(() => expect(vi.mocked(customersApi.setStatus)).toHaveBeenCalledWith(1, "DISABLED", "source"));
    });

    it("合并提交期间保留当前弹窗和草稿", async () => {
      let finish!: () => void;
      const pending = new Promise<Awaited<ReturnType<typeof customersApi.merge>>>((resolve) => { finish = () => resolve(undefined as never); });
      vi.mocked(customersApi.merge).mockReturnValueOnce(pending);
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[0]);
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      const modal = await screen.findByRole("dialog");
      await ui.click(modal.querySelector(".ant-select-selector") as Element);
      await ui.click(await screen.findByText("CUS-0002 李四", { selector: ".ant-select-item-option-content" }));
      await ui.type(within(modal).getByLabelText("合并原因"), "重复建档");
      await ui.click(within(modal).getByRole("button", { name: /确认合并/ }));
      try {
        await waitFor(() => expect(customersApi.merge).toHaveBeenCalledWith(1, 2, "重复建档", { expected_source_revision: "source", expected_target_revision: "target" }));
        expect(within(modal).getByLabelText("合并原因")).toBeDisabled();
        expect(within(modal).getByRole("button", { name: "取消" })).toBeDisabled();
        expect(modal.querySelector(".ant-modal-close")).toBeNull();
      } finally {
        await act(async () => { finish(); await pending; });
      }
      await waitFor(() => expect(customersApi.page).toHaveBeenCalledTimes(2));
      await ui.click(screen.getAllByRole("button", { name: "更多客户操作" })[1]);
      await ui.click(await screen.findByRole("button", { name: "合并" }));
      expect(await screen.findByText("合并客户 · CUS-0002")).toBeInTheDocument();
      expect(screen.getByLabelText("合并原因")).toHaveValue("");
    });



    async function openCustomerDetail(customerNo: string) {
      const number = await screen.findByText(customerNo, {}, { timeout: 10_000 });
      const row = number.closest("tr")!;
      await ui.click(within(row).getByRole("button", { name: "详情" }));
      return within(await screen.findByRole("dialog"));
    }

    it("客户详情和编辑只读展示多个微信 UID，修改微信号不会提交 UID", async () => {
      const uids = ["wxid_first", "wxid_second"];
      vi.mocked(customersApi.detail).mockResolvedValueOnce(customerDetail({ ...customers[0], wechat_uids: uids }));
      renderLight(<CustomersPage />, { user: "admin" });
      const drawer = await openCustomerDetail("CUS-0001");
      expect(await drawer.findByText("微信 UID")).toBeVisible();
      for (const uid of uids) expect(drawer.getByText(uid)).toBeVisible();
      await ui.click(drawer.getByRole("button", { name: "编辑" }));
      const modal = within((await screen.findByText("编辑客户 · CUS-0001")).closest(".ant-modal-content") as HTMLElement);
      expect(modal.getByText("微信 UID")).toBeVisible();
      expect(modal.queryByRole("textbox", { name: "微信 UID" })).toBeNull();
      for (const uid of uids) expect(modal.getByText(uid)).toBeVisible();
      const wechat = modal.getByLabelText("微信号");
      expect(wechat).toHaveValue("z");
      const phone = modal.getByLabelText("手机号");
      expect(phone).toHaveValue(customers[0].phone);
      await ui.clear(phone);
      await ui.clear(wechat);
      await ui.type(wechat, "new_id");
      await ui.click(modal.getByRole("button", { name: "保存" }));
      await waitFor(() => expect(customersApi.patch).toHaveBeenCalledTimes(1));
      const [, payload] = vi.mocked(customersApi.patch).mock.calls[0];
      expect(payload.wechat).toBe("new_id");
      expect(payload.phone).toBe("");
      expect(payload).not.toHaveProperty("wechat_uids");
      expect(payload.extra_values).not.toHaveProperty("wechat_uids");
    });

    it("无微信查看权限时，客户详情和编辑隐藏微信 UID 并保留微信号", async () => {
      const profile = vi.spyOn(sessionApi, "currentUser").mockResolvedValue({
        id: 1, username: "operator", role: "operator", display_name: "经办人", permissions: ["customer.read", "customer.contact.read", "customer.update"],
      });
      try {
        vi.mocked(customersApi.detail).mockResolvedValueOnce(customerDetail({ ...customers[0], wechat_uids: ["wxid_hidden"] }));
        renderLight(<CustomersPage />, { user: "operator", syncDevUser: true });
        const drawer = await openCustomerDetail("CUS-0001");
        expect(await drawer.findByText("z")).toBeVisible();
        expect(drawer.queryByText(/微信 UID|wxid_hidden/)).toBeNull();
        await ui.click(drawer.getByRole("button", { name: "编辑" }));
        expect(await screen.findByLabelText("微信号")).toHaveValue("z");
        expect(screen.queryByText(/微信 UID|wxid_hidden/)).toBeNull();
      } finally {
        profile.mockRestore();
      }
    });





    it("FE-259：合作方拉黑使用后端 active 语义并调用状态接口", async () => {
      renderLight(<CustomersPage />, { user: "admin" });
      await screen.findByText("CUS-0001");
      await ui.click(screen.getByRole("tab", { name: /合作方/ }));
      const panel = await screen.findByRole("tabpanel");
      await ui.click(within(panel).getByRole("button", { name: /拉\s*黑/ }));
      const confirm = await screen.findByRole("button", { name: /确\s*定|确\s*认/ });
      await ui.click(confirm);
      await waitFor(() => expect(vi.mocked(counterpartiesApi.setStatus)).toHaveBeenCalledWith(11, false, "party1"));
    });
  });

  it.each(["页面卸载", "文件为空"])("客户导出遇到%s时不下载文件", async (scenario) => {
    let finish!: (blob: Blob) => void;
    const pending = new Promise<Blob>((resolve) => { finish = resolve; });
    vi.mocked(customersApi.exportCsv).mockReturnValueOnce(pending);
    const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:customer");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const error = vi.spyOn(appMessage, "error");
    try {
      const view = renderLight(<CustomersPage />, { user: "admin" });
      const button = await screen.findByRole("button", { name: "导出客户数据" });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      expect(customersApi.exportCsv).toHaveBeenCalledTimes(1);
      if (scenario === "页面卸载") view.unmount();
      await act(async () => { finish(new Blob(scenario === "文件为空" ? [] : ["csv"])); await pending; });
      expect(url).not.toHaveBeenCalled();
      if (scenario === "文件为空") expect(error).toHaveBeenCalledWith("导出文件为空，请重试");
    } finally {
      url.mockRestore();
      click.mockRestore();
      error.mockRestore();
    }
  });

  it("客户 CSV 导出遵循当前筛选和排序，并给出成功反馈", async () => {
    vi.mocked(customerRows).mockResolvedValueOnce([
      { id: 1, customer_no: "CUS-0001", display_name: "测试客户", status: "ACTIVE" },
    ] as never);
    vi.mocked(customersApi.exportCsv).mockResolvedValueOnce(new Blob(["csv"]) as never);
    const createObjectURLSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:customer");
    const revokeObjectURLSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    const successSpy = vi.spyOn(appMessage, "success");
    const keeper = userEvent.setup({ pointerEventsCheck: 0 });
    renderLight(<CustomersPage />, { user: "admin" });

    await screen.findByText("CUS-0001");
    expect(screen.getByRole("button", { name: "导出客户数据" }).closest(".customer-list-filters")).not.toBeNull();
    await keeper.type(screen.getByRole("searchbox", { name: "搜索客户" }), "测试{enter}");
    await waitFor(() => expect(customersApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "测试" }), { signal: expect.any(AbortSignal) }));
    await waitFor(() => expect(customersApi.summary).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: "测试" }), { signal: expect.any(AbortSignal) }));
    await keeper.click(screen.getByRole("button", { name: "最旧在前" }));
    await keeper.click(screen.getByRole("button", { name: "导出客户数据" }));
    await waitFor(() => expect(successSpy).toHaveBeenCalledWith("客户数据已导出"));
    expect(customersApi.exportCsv).toHaveBeenCalledWith(expect.objectContaining({ keyword: "测试", sort_desc: false }));
    createObjectURLSpy.mockRestore();
    revokeObjectURLSpy.mockRestore();
    clickSpy.mockRestore();
    successSpy.mockRestore();
  });
});

// —— 原 CustomersPage.write.test.tsx ——
// 同一页面、同一份 jsdom+antd 启动；保留独立 fixture 作用域，避免与上面的展示/行内动作数据互相污染。
