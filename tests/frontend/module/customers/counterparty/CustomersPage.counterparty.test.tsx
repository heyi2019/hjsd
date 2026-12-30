import { appMessage } from "@/shared/ui/appFeedback";
import { counterparties } from "@fixtures/customers/customersPageSetup";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { CustomersPage } from "@/customers/CustomersPage";

import { counterpartiesApi } from "@/shared/api/counterparties.api";
import { optionSetsApi } from "@/shared/api/options.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { optionSet, pageResponse } from "@fixtures/shared/api/api-responses";
import { notifyReferenceDataChanged } from "@/shared/state/referenceDataEvents";
vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/counterparties.api");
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


describe("CustomersPage：客户档案", () => {
  it("合作方成单明细区分尚未核算、无权查看和已核算的零利润", async () => {
    const order = { order_type: "HS", trade_date: "2026-12-25", roles: ["SUPPLIER"], profit: "0.00" };
    vi.mocked(counterpartiesApi.get).mockResolvedValue({
      ...counterparties[0],
      orders: [
        { ...order, order_id: 1, order_no: "HS0001", status: "ACTIVE", profit_recognized: false },
        { ...order, order_id: 2, order_no: "HS0002", status: "COMPLETED", profit_recognized: true },
        { ...order, order_id: 3, order_no: "HS0003", status: "COMPLETED", profit_recognized: true, profit: null },
      ],
    });
    await act(async () => {
      renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    });
    await waitFor(() => expect(counterpartiesApi.get).toHaveBeenCalledWith(11, false, expect.any(AbortSignal)), { timeout: 15_000 });
    const drawer = within(await screen.findByRole("dialog"));
    await drawer.findByText("HS0001");
    const row = (number: string) => within(drawer.getByText(number).closest("tr")!);
    expect(row("HS0001").getByText("—")).toBeVisible();
    expect(row("HS0002").getByText("0.00")).toBeVisible();
    expect(row("HS0003").getByText("—")).toBeVisible();
  });

  it("合作方合并排除自身，提交后来源只显示已合并和详情", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const source = { ...counterparties[0], revision: "source" };
    const target = { ...source, revision: "target", id: 12, display_name: "同行乙", counterparty_no: "CP-0002", contact_hint: "尾号1234" };
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([source]));
    vi.mocked(counterpartiesApi.options).mockResolvedValue([source, target]);
    vi.mocked(counterpartiesApi.merge).mockResolvedValue(target);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const status = await screen.findByRole("combobox", { name: "合作方状态" });
    expect(status.closest(".ant-select")).toHaveTextContent("全部状态");
    await user.click(await screen.findByRole("button", { name: /^合\s*并$/ }));
    const dialog = await screen.findByRole("dialog", { name: /合并合作方/ });
    await user.click(within(dialog).getByLabelText("目标合作方"));
    const option = await screen.findByText("CP-0002 同行乙 · 尾号1234", { selector: ".ant-select-item-option-content" });
    expect(counterpartiesApi.options).toHaveBeenCalledWith("PEER", "", false, true);
    expect(screen.queryByText("CP-0001 同行甲", { selector: ".ant-select-item-option-content" })).toBeNull();
    await user.click(option);
    expect(within(dialog).getByRole("status")).toHaveTextContent("并入 CP-0002 同行乙，保留 CP-0002 同行乙");
    await user.type(within(dialog).getByLabelText("合并原因"), "重复建档");
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([{ ...source, status: "MERGED", merged_into_id: 12 }]));
    await user.click(within(dialog).getByRole("button", { name: "确认合并" }));
    await waitFor(() => expect(counterpartiesApi.merge).toHaveBeenCalledWith(11, 12, "重复建档", { expected_source_revision: "source", expected_target_revision: "target" }));
    const row = (await screen.findByText("已合并")).closest("tr")!;
    expect(within(row).getAllByRole("button")).toHaveLength(1);
    expect(within(row).getByRole("button", { name: /详\s*情/ })).toBeVisible();
  });

  it("离开合作方后普通进入不会弹出旧详情，重新深链仍可打开", async () => {
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(counterparties[0]);
    const view = renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    expect(await screen.findByText("合作方档案 · CP-0001")).toBeVisible();
    view.rerender(<CustomersPage active={false} />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.rerender(<CustomersPage />);
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<CustomersPage focusCounterpartyId={11} />);
    expect(await screen.findByText("合作方档案 · CP-0001")).toBeVisible();
  });
  it("合作方建档提交后退出页面，旧请求完成时不再提示建档成功", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let finish!: () => void;
    const pending = new Promise<never>((resolve) => { finish = () => resolve({ id: 12 } as never); });
    vi.mocked(counterpartiesApi.create).mockReturnValueOnce(pending);
    const success = vi.spyOn(appMessage, "success");
    try {
      const view = renderLight(<CustomersPage />, { user: "admin" });
      await user.click(screen.getByRole("tab", { name: /合作方/ }));
      await user.click(await screen.findByRole("button", { name: "新建合作方" }));
      const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
      await user.type(within(dialog).getByLabelText("名称"), "合作方乙");
      await user.click(within(dialog).getByRole("button", { name: "建档" }));
      await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledTimes(1));
      view.unmount();
      await act(async () => { finish(); await pending; });
      expect(success).not.toHaveBeenCalledWith("合作方已建档");
    } finally {
      success.mockRestore();
    }
  });

  it("新建合作方时可选择并保存来源", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PEER", label: "同行" }] }),
      optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "REF", label: "朋友介绍" }] }),
    ] });
    act(() => notifyReferenceDataChanged("optionSets"));
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("button", { name: "新建合作方" }));
    const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
    await user.type(within(dialog).getByLabelText("名称"), "合作方乙");
    expect(within(dialog).queryByLabelText("QQ")).toBeNull();
    await user.type(within(dialog).getByLabelText("手机号"), "13800000006");
    await user.click(within(dialog).getByLabelText("合作方来源"));
    await user.click(await screen.findByText("朋友介绍", { selector: ".ant-select-item-option-content" }));
    await user.click(within(dialog).getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({ source: "REF", phone: "13800000006" }), expect.any(String)));
  });

  it("合作方来源在详情显示名称并可修改", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PEER", label: "同行" }, { value: "SUPPLIER", label: "供货方" }] }),
      optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "REF", label: "朋友介绍" }, { value: "WEB", label: "网络" }] }),
    ] });
    act(() => notifyReferenceDataChanged("optionSets"));
    const row = { ...counterparties[0], source: "REF" };
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([row]));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(row);
    vi.mocked(counterpartiesApi.patch).mockResolvedValue(row);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("link", { name: "CP-0001" }));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("朋友介绍")).toBeVisible();
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));
    const dialog = await screen.findByRole("dialog", { name: /编辑合作方/ });
    expect(within(dialog).getByLabelText("合作方来源").closest(".ant-select")).toHaveTextContent("朋友介绍");
    expect(within(dialog).getByLabelText("类型").closest(".ant-select")).toHaveTextContent("同行");
    await user.click(within(dialog).getByLabelText("类型"));
    await user.click(await screen.findByText("供货方", { selector: ".ant-select-item-option-content" }));
    await user.click(within(dialog).getByLabelText("合作方来源"));
    await user.click(await screen.findByText("网络", { selector: ".ant-select-item-option-content" }));
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(counterpartiesApi.patch).toHaveBeenCalledWith(11, expect.objectContaining({ source: "WEB", type: "SUPPLIER" })));
  });

  it("编辑时保留已删除的历史来源，且不能重新选择", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [
      optionSet({ code: "COUNTERPARTY_TYPE", options: [{ value: "PEER", label: "同行" }] }),
      optionSet({ code: "SUPPLIER_SOURCE", options: [{ value: "WEB", label: "网络" }] }),
      optionSet({ code: "OPTION_ITEM_ARCHIVE", options: [{ value: "SUPPLIER_SOURCE:OLD", label: "旧来源" }] }),
    ] });
    act(() => notifyReferenceDataChanged("optionSets"));
    const row = { ...counterparties[0], source: "OLD" };
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([row]));
    vi.mocked(counterpartiesApi.get).mockResolvedValue(row);
    vi.mocked(counterpartiesApi.patch).mockResolvedValue(row);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("link", { name: "CP-0001" }));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("旧来源")).toBeVisible();
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));
    const dialog = await screen.findByRole("dialog", { name: /编辑合作方/ });
    expect(within(dialog).getByLabelText("合作方来源").closest(".ant-select")).toHaveTextContent("旧来源");
    await user.click(within(dialog).getByLabelText("合作方来源"));
    expect((await screen.findByText("旧来源", { selector: ".ant-select-item-option-content" })).closest(".ant-select-item-option")).toHaveClass("ant-select-item-option-disabled");
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(counterpartiesApi.patch).toHaveBeenCalledWith(11, expect.objectContaining({ source: "OLD" })));
  });
  it("合作方末页拉黑后回到仍有数据的页", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let changed = false;
    const last = { ...counterparties[0], id: 12, revision: "last-revision", counterparty_no: "CP-LAST" };
    vi.mocked(counterpartiesApi.page).mockImplementation(async (params) => {
      const offset = params?.offset ?? 0;
      return pageResponse(offset ? (changed ? [] : [last]) : [counterparties[0]], { total: changed ? 10 : 11, offset, limit: 10 });
    });
    vi.mocked(counterpartiesApi.setStatus).mockImplementation(async () => { changed = true; return last; });
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await screen.findByText("CP-0001");
    await user.click(screen.getByTitle("2"));
    const row = (await screen.findByText("CP-LAST")).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: /拉\s*黑/ }));
    await user.click(await screen.findByRole("button", { name: /确\s*定|确\s*认/ }));
    await waitFor(() => expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }), { signal: expect.any(AbortSignal) }));
    expect(counterpartiesApi.setStatus).toHaveBeenCalledWith(12, false, "last-revision");
    expect(await screen.findByText("CP-0001")).toBeVisible();
  });

  it("合作方新增统计异常时保留档案并可重新读取数量", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page)
      .mockResolvedValueOnce({ ...pageResponse(counterparties), month_count: 0, today_count: 1 })
      .mockResolvedValueOnce({ ...pageResponse(counterparties), month_count: 1, today_count: 0 });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    expect(await screen.findByText(/合作方新增统计异常/)).toBeVisible();
    expect(screen.getByText("CP-0001")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getAllByText("今日新增")[1].closest(".ui-stat")).toHaveTextContent("0"));
    expect(screen.queryByText(/合作方新增统计异常/)).toBeNull();
  });

  it("合作方首屏失败后显示不可用并可重试", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockRejectedValueOnce(new Error("合作方读取失败"));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    expect(await screen.findByText(/合作方读取失败/)).toBeVisible();
    expect(screen.queryByText("合作方数据不可用，请点击重新加载")).not.toBeInTheDocument();
    vi.mocked(counterpartiesApi.page).mockResolvedValueOnce(pageResponse(counterparties));
    await user.click(screen.getByRole("button", { name: "重新加载" }));
    expect(await screen.findByText("CP-0001")).toBeInTheDocument();
  });
  it("合作方详情失败时保留列表，并可在详情内重试", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockRejectedValueOnce(new Error("合作方详情读取失败")).mockResolvedValueOnce(counterparties[0] as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(await screen.findByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByText("CP-0001"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/合作方详情读取失败/)).toBeVisible();
    expect(screen.queryByText("合作方数据不可用，请点击重新加载")).not.toBeInTheDocument();
    await user.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("李经理")).toBeVisible();
  });
  it("合作方详情数据缺失时在抽屉提示并可重试", async () => {
    vi.mocked(counterpartiesApi.get).mockResolvedValueOnce(null as never).mockResolvedValueOnce(counterparties[0] as never);
    renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText("合作方详情数据不完整，请重新加载")).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("李经理")).toBeVisible();
  });
  it("深链打开合作方详情失败后仍可在抽屉中重试", async () => {
    vi.mocked(counterpartiesApi.get).mockRejectedValueOnce(new Error("合作方详情读取失败")).mockResolvedValueOnce(counterparties[0] as never);
    renderLight(<CustomersPage focusCounterpartyId={11} />, { user: "admin" });
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/合作方详情读取失败/)).toBeVisible();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("李经理")).toBeVisible();
    expect(counterpartiesApi.get).toHaveBeenLastCalledWith(11, false, expect.any(AbortSignal));
  });
  it("合作方翻页加载下一页，切换周期只请求第一页", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockImplementation(async (params) => pageResponse(
      [{ ...counterparties[0], counterparty_no: params?.offset === 10 ? "CP-PAGE2" : "CP-0001" }],
      { total: 11, limit: params?.limit ?? 10, offset: params?.offset ?? 0 },
    ));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await screen.findByText("CP-0001");
    await user.click(screen.getByTitle("2"));
    expect(await screen.findByText("CP-PAGE2")).toBeInTheDocument();
    expect(counterpartiesApi.page).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 10, offset: 10 }), { signal: expect.any(AbortSignal) });
    vi.mocked(counterpartiesApi.page).mockClear();
    await user.click(screen.getByRole("button", { name: "上期" }));
    await screen.findByText("CP-0001");
    expect(counterpartiesApi.page).toHaveBeenCalledTimes(1);
    expect(counterpartiesApi.page).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }), { signal: expect.any(AbortSignal) });
  });

  it("关闭并打开另一合作方后，迟到的详情不能覆盖当前档案", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const second = { ...counterparties[0], id: 12, counterparty_no: "CP-0002", display_name: "同行乙", contact_name: "乙联系人" };
    let finishFirst!: (value: Awaited<ReturnType<typeof counterpartiesApi.get>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof counterpartiesApi.get>>>((resolve) => { finishFirst = resolve; });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse([counterparties[0], second]));
    vi.mocked(counterpartiesApi.get).mockImplementation((id) => id === 11 ? first : Promise.resolve(second));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("link", { name: "CP-0001" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("link", { name: "CP-0002" }));
    expect(await screen.findByText("乙联系人")).toBeInTheDocument();
    await act(async () => { finishFirst(counterparties[0]); await first; });
    const drawer = screen.getByRole("dialog");
    expect(within(drawer).getByText("乙联系人")).toBeInTheDocument();
    expect(within(drawer).queryByText("李经理")).not.toBeInTheDocument();
  });

  it("合作方建档使用配置的默认类型", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "COUNTERPARTY_TYPE", editable: false, options: [{ value: "PEER", label: "同行" }, { value: "PLATFORM", label: "平台", is_default: true }],
    })] });
    act(() => notifyReferenceDataChanged("optionSets"));
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByRole("button", { name: "新建合作方" }));
    const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
    await user.type(within(dialog).getByLabelText("名称"), "测试平台");
    await user.click(within(dialog).getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({ type: "PLATFORM" }), expect.any(String)));
  });

  it("打开合作方建档不重复加载字段配置", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await waitFor(() => expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "新建合作方" }));
    const dialog = await screen.findByRole("dialog", { name: "新建合作方" });
    vi.mocked(optionSetsApi.list).mockResolvedValue({ items: [optionSet({
      code: "COUNTERPARTY_TYPE", editable: false, options: [{ value: "PEER", label: "同行商户" }],
    })] });
    act(() => notifyReferenceDataChanged("optionSets"));
    await user.click(within(dialog).getByRole("combobox", { name: "类型" }));
    expect(await screen.findByText("同行商户", { selector: ".ant-select-item-option-content" })).toBeVisible();
    await screen.findByLabelText("名称");
    expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1);
    await user.click(within(dialog).getByRole("button", { name: /^(取消|Cancel)$/ }));
    await user.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑合作方 · CP-0001");
    expect(vi.mocked(orderFormFieldsApi.list).mock.calls.filter(([scope]) => scope === "COUNTERPARTY")).toHaveLength(1);
  });

  it("合作方字段配置失败后必须重新加载，不能丢弃已填写的扩展字段", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let calls = 0;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => {
      if (scope !== "COUNTERPARTY") return [];
      calls += 1;
      if (calls === 1) throw new Error("字段配置暂不可用");
      return [{ id: 202, order_type_code: scope, field_key: "new_custom_field", label: "合作方新字段", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true }] as never;
    });
    vi.mocked(counterpartiesApi.create).mockResolvedValue({ id: 12 } as never);
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await waitFor(() => expect(calls).toBe(1));
    await user.click(screen.getByRole("button", { name: /新建合作方$/ }));
    expect(await screen.findByText(/字段配置暂不可用/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "建档" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "建档" })).toBeEnabled());
    await user.type(screen.getByLabelText("名称"), "新合作方");
    await user.type(await screen.findByLabelText("合作方新字段"), "保留字段值");
    await user.click(screen.getByRole("button", { name: "建档" }));
    await waitFor(() => expect(counterpartiesApi.create).toHaveBeenCalledWith(expect.objectContaining({
      extra_values: { new_custom_field: "保留字段值" },
    }), expect.any(String)));
  });

  it("合作方详情按配置显示扩展选项名称并保留未知值", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => scope === "COUNTERPARTY" ? [{
      id: 202, order_type_code: scope, field_key: "category", label: "分类", field_type: "MULTI_SELECT",
      options: [{ value: "option_1", label: "平台服务" }], required: false, is_active: true,
      sort_order: 1, locked: false, is_custom: true,
    }] as never : []);
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ ...counterparties[0], extra_values: { category: ["option_1", "old_option"] } });
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    await user.click(within(panel).getByRole("button", { name: /详情/ }));
    expect(await within(await screen.findByRole("dialog")).findByText("平台服务、old_option")).toBeInTheDocument();
  });

  it("合作方详情字段配置失败时可重试，不误报历史字段已删除", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let failed = true;
    vi.mocked(orderFormFieldsApi.list).mockImplementation(async (scope) => {
      if (scope !== "COUNTERPARTY") return [];
      if (failed) throw new Error("配置暂不可用");
      return [{ id: 202, order_type_code: scope, field_key: "category", label: "分类", field_type: "TEXT", options: null, required: false, is_active: true, sort_order: 1, locked: false, is_custom: true }] as never;
    });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ ...counterparties[0], extra_values: { category: "平台服务" } });
    renderLight(<CustomersPage />, { user: "admin" });
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    await user.click(await screen.findByText("CP-0001"));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findByText(/字段配置加载失败/)).toBeInTheDocument();
    expect(within(drawer).queryByText(/已删除|未配置扩展字段/)).not.toBeInTheDocument();
    failed = false;
    await user.click(within(drawer).getByRole("button", { name: "重新加载" }));
    expect(await within(drawer).findByText("平台服务")).toBeInTheDocument();
  });

  it("合作方详情编辑使用最新资料而非旧列表行", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    vi.mocked(counterpartiesApi.page).mockResolvedValue(pageResponse(counterparties));
    vi.mocked(counterpartiesApi.get).mockResolvedValue({ ...counterparties[0], display_name: "最新合作方名称" });
    renderLight(<CustomersPage />, { user: "admin" });
    await screen.findByText("CUS-0001");
    await user.click(screen.getByRole("tab", { name: /合作方/ }));
    const panel = await screen.findByRole("tabpanel");
    await user.click(within(panel).getByRole("button", { name: /详情/ }));
    const drawer = await screen.findByRole("dialog");
    await within(drawer).findByText("最新合作方名称");
    await user.click(within(drawer).getByRole("button", { name: /编辑/ }));
    const modal = await screen.findByRole("dialog", { name: /编辑合作方/ });
    expect(within(modal).getByLabelText("名称")).toHaveValue("最新合作方名称");
  });

});
