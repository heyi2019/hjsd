import { orderCashflowDetails } from "@fixtures/shared/api/api-responses";
import { useState } from "react";
import { useOrderEditorFocus } from "@/business/shared/order_detail/editing/useOrderEditorFocus";
import { act, screen, waitFor } from "@testing-library/react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderLight } from "@fixtures/shared/render";
import { accounts, setupInventoryWrite } from "@fixtures/business/inventory/inventoryWriteSetup";
import { useOrderDetailEditor } from "@/business/shared/order_detail/editing/use-order-detail-editor";
import { FieldConfigScope } from "@/shared/forms/configurable-field/context";
import { BusinessRegistrationForm, ErrorBanner } from "@/shared/ui";
import type { Account } from "@/shared/api/types/accounts";
import { orderCashflowsApi } from "@/shared/api/orderCashflows.api";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { employeesApi } from "@/shared/api/org.api";

vi.mock("@/shared/api/cashflows.api");
vi.mock("@/shared/api/orderCashflows.api");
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

let ui: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  ui = setupInventoryWrite();
  vi.mocked(orderCashflowsApi.listDetails).mockResolvedValue(orderCashflowDetails([{ id: 1, flow_no: "CF0001", kind: "MANUAL", rebate_id: null, note: "手续费", direction: "OUT", amount: "100.00", created_at: "2026-10-15T10:20:00", operator_user_ids: [1], operator: "admin" }], { count_out: 1, total_out: "100.00" }));
});

describe("InventoryPanel：写入与长路径", () => {
  it("桌面库存退出行内编辑时还原入口焦点和打开前的纵向位置", async () => {
    function Harness() {
      const [editing, setEditing] = useState(false);
      const focus = useOrderEditorFocus(false, editing ? "21:1" : null, false, async () => setEditing(true));
      return editing ? <div ref={focus.editorRegion}>
        <input aria-label="编辑字段" />
        <button onClick={() => setEditing(false)}>取消</button>
      </div> : <button id={focus.triggerId("21:1")} onClick={focus.openFromRow}>编辑</button>;
    }
    const root = document.scrollingElement ?? document.documentElement;
    const start = root.scrollTop;
    try {
      renderLight(<Harness />, { user: "admin" });
      root.scrollTop = 176;
      await ui.click(screen.getByRole("button", { name: "编辑" }));
      root.scrollTop = 396;
      await ui.click(screen.getByRole("button", { name: "取消" }));
      expect(screen.getByRole("button", { name: "编辑" })).toHaveFocus();
      expect(root.scrollTop).toBe(176);
    } finally {
      root.scrollTop = start;
    }
  });

  it("切换编辑账号时，先前加载完成不能将编辑行与账号草稿错配", async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    vi.mocked(employeesApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    function EditorProbe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: vi.fn() });
      return <><Form form={editor.invEditExtraForm} /><button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑甲</button>
        <button onClick={() => void editor.openEditor(accounts[1] as Account)}>编辑乙</button>
        <span>{`编辑行:${editor.inlineEditId ?? "无"},草稿:${editor.editingAccount?.id ?? "无"}`}</span></>;
    }
    renderLight(<EditorProbe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑甲" }));
    await ui.click(screen.getByRole("button", { name: "编辑乙" }));
    await screen.findByText("编辑行:2,草稿:2");
    await act(async () => resolveFirst([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]));
    expect(screen.getByText("编辑行:2,草稿:2")).toBeInTheDocument();
  });

  it("取消等待中的详情编辑后，迟到的加载结果不能重新打开编辑", async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof employeesApi.list>>) => void;
    vi.mocked(employeesApi.list).mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    function EditorProbe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: vi.fn() });
      return <><Form form={editor.invEditExtraForm} /><button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        <button onClick={editor.cancelInlineEdit}>取消</button>
        <span>{`编辑行:${editor.inlineEditId ?? "无"},草稿:${editor.editingAccount?.id ?? "无"}`}</span></>;
    }
    renderLight(<EditorProbe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await act(async () => resolveFirst([{ id: 1, username: "admin", display_name: "管理员", is_active: true }]));
    expect(screen.getByText("编辑行:无,草稿:无")).toBeInTheDocument();
  });

  it.each([
    ["执行金额", ""], ["执行金额", "10000000000000000.00"],
  ])("%s输入 %s 时保存前拦截", async (_kind, amount) => {
    const event = { id: 7, event_type: "BUY", amount: "100.00", note: null, occurred_at: "2026-10-01T10:00:00" } as never;
    const detail = { account: accounts[0], orders: [{ events: [event] }], detail_view: { finance_rows: [{ flow_no: "CF7", amount: "100.00", occurred_at: "", note: "" }] } } as never;
    function Probe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: vi.fn() });
      return <><Form form={editor.invEditExtraForm} /><ErrorBanner error={editor.saveError} /><button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        <button onClick={() => editor.updateEventDraft(event, { amount })}>修改金额</button>
        <button onClick={() => void editor.saveInline()}>保存</button><span>{editor.editingAccount ? "编辑中" : "未编辑"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑中");
    await ui.click(screen.getByRole("button", { name: "修改金额" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("请填写有效的金额");
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
  });

  it("修改入库执行时间只提交事件，由后端同步关联流水", async () => {
    const event = { id: 7, event_type: "BUY", amount: "100.00", note: null, occurred_at: "2026-10-01T10:00:00", form_extra: {} } as never;
    const detail = { account: accounts[0], orders: [{ active_consignments: [], order_id: 21, events: [event] }], detail_view: { finance_rows: [
      { flow_no: "CF7", event_id: 7, direction: "支出", amount: "100.00", occurred_at: "2026-10-01T10:00:00", note: "原备注" },
    ] } } as never;
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(detail);
    function Probe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: vi.fn() });
      return <><Form form={editor.invEditExtraForm} /><button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        <button onClick={() => editor.updateEventDraft(event, { occurred_at: "2026-10-02T11:30:00" })}>修改时间</button>
        <button onClick={() => void editor.saveInline()}>保存</button><span>{editor.inlineEditId ? "编辑中" : "未编辑"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑中");
    await ui.click(screen.getByRole("button", { name: "修改时间" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(21, expect.objectContaining({
      events: [expect.objectContaining({ id: 7, occurred_at: "2026-10-02T11:30:00" })], cashflows: [],
    })));
  });

  it("详情只提交实际修改的账号字段，并携带这些字段的原值用于并发检查", async () => {
    const account = { ...accounts[0], note: "旧备注" } as Account;
    const detail = { account, orders: [], detail_view: { finance_rows: [] } } as never;
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(detail);
    function Probe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: vi.fn() });
      return <><Form form={editor.invEditExtraForm} /><button onClick={() => void editor.openEditor(account)}>编辑</button>
        <button onClick={() => editor.updateEditingAccount({ note: "新备注" })}>修改备注</button>
        <button onClick={() => void editor.saveInline()}>保存</button>
        <span>{`编辑:${editor.inlineEditId ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑:1");
    await ui.click(screen.getByRole("button", { name: "修改备注" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(21, expect.objectContaining({
      profile: { note: "新备注", form_extra: {} },
      expected_profile: { note: "旧备注", form_extra: {} },
    })));
  });

  it.each(["保存成功", "保存失败"])("%s前不能切换或取消当前编辑，避免丢失草稿", async (saveResult) => {
    let resolveSave!: (value: { ok: boolean }) => void;
    let rejectSave!: (error: Error) => void;
    vi.mocked(ordersApi.updateExecution).mockReturnValueOnce(new Promise((resolve, reject) => { resolveSave = resolve; rejectSave = reject; }));
    vi.mocked(ordersApi.executionDetail).mockResolvedValueOnce({ account: accounts[0], orders: [] } as never);
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    const onSaved = vi.fn();
    const onRefreshFailed = vi.fn();
    function EditorProbe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved, onRefreshFailed });
      return <><Form form={editor.invEditExtraForm} /><button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑甲</button>
        <button onClick={() => void editor.openEditor(accounts[1] as Account)}>编辑乙</button>
        <button onClick={() => editor.updateEditingAccount({ account_description: "甲的新草稿" })}>修改甲</button>
        <button onClick={editor.cancelInlineEdit}>取消</button>
        <button onClick={() => void editor.saveInline()}>保存</button>
        <span>{`编辑行:${editor.inlineEditId ?? "无"},草稿:${editor.editingAccount?.account_description ?? "无"}`}</span></>;
    }
    renderLight(<EditorProbe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑甲" }));
    await screen.findByText("编辑行:1,草稿:高段位账号");
    await ui.click(screen.getByRole("button", { name: "修改甲" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("button", { name: "编辑乙" }));
    await ui.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByText("编辑行:1,草稿:甲的新草稿")).toBeInTheDocument();
    await act(async () => { if (saveResult === "保存失败") rejectSave(new Error("保存失败")); else resolveSave({ ok: true }); });
    if (saveResult === "保存失败") expect(screen.getByText("编辑行:1,草稿:甲的新草稿")).toBeInTheDocument();
    else await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    await ui.click(screen.getByRole("button", { name: "编辑乙" }));
    await screen.findByText("编辑行:2,草稿:无");
  });
  it("详情编辑的字段配置未加载时禁止直接保存", async () => {
    vi.mocked(orderFormFieldsApi.list).mockRejectedValueOnce(new Error("配置读取失败"));
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    function EditorProbe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: vi.fn() });
      return <><button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        {editor.editingAccount ? <><BusinessRegistrationForm form={editor.invEditExtraForm}><FieldConfigScope scope="INVEDIT" active><span>详情编辑</span></FieldConfigScope></BusinessRegistrationForm>
          <button onClick={() => void editor.saveInline()}>保存</button></> : null}</>;
    }
    renderLight(<EditorProbe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText(/字段配置加载失败/);
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(ordersApi.updateExecution).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.queryByText(/字段配置加载失败/)).not.toBeInTheDocument());
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
  });
  it("详情保存后回读其他账号时作废旧缓存", async () => {
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    const saved = vi.fn();
    const refreshFailed = vi.fn();
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: accounts[1], orders: [] } as never);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    function Probe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: saved, onRefreshFailed: refreshFailed });
      return <><Form form={editor.invEditExtraForm} />
        <button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        <button onClick={() => void editor.saveInline()}>保存</button>
        <span>{editor.inlineEditId == null ? "未编辑" : "编辑中"}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑中");
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(refreshFailed).toHaveBeenCalledWith(1, 21));
    expect(saved).not.toHaveBeenCalled();
    expect(screen.getByText("未编辑")).toBeInTheDocument();
  });
  it("详情保存成功但刷新失败时清除已保存草稿并作废旧详情", async () => {
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    const refreshFailed = vi.fn();
    vi.mocked(ordersApi.updateExecution).mockResolvedValue({ ok: true });
    vi.mocked(ordersApi.executionDetail).mockRejectedValue(new Error("刷新失败"));
    function EditorProbe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: refreshFailed });
      return <>
        <Form form={editor.invEditExtraForm} />
        <button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        <button onClick={() => editor.addOperationDraft("DESCRIPTION")}>新增描述</button>
        <button onClick={() => editor.updateOperationDraft(Object.keys(editor.operationDrafts)[0], { occurred_at: "2026-11-20T10:00:00" })}>填写时间</button>
        <button onClick={() => void editor.saveInline()}>保存</button>
        <span>{editor.inlineEditId == null ? "未编辑" : "编辑中"}</span>
        <span>{Object.keys(editor.operationDrafts).length}</span>
      </>;
    }
    renderLight(<EditorProbe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑中");
    await ui.click(screen.getByRole("button", { name: "新增描述" }));
    await ui.click(screen.getByRole("button", { name: "填写时间" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(refreshFailed).toHaveBeenCalledWith(1, 21));
    expect(screen.getByText("未编辑")).toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument();
    await ui.click(screen.getByRole("button", { name: "保存" }));
    expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1);
  });
  it("详情写入失败时保留草稿供重试", async () => {
    const detail = { account: accounts[0], orders: [], detail_view: { finance_rows: [] } } as never;
    const refreshFailed = vi.fn();
    vi.mocked(ordersApi.updateExecution).mockRejectedValueOnce(new Error("保存失败"));
    function EditorProbe() {
      const editor = useOrderDetailEditor({ getExecutionDetail: () => detail, onSaved: vi.fn(), onRefreshFailed: refreshFailed });
      return <>
        <Form form={editor.invEditExtraForm} />
        <ErrorBanner error={editor.saveError} />
        <button onClick={() => void editor.openEditor(accounts[0] as Account)}>编辑</button>
        <button onClick={editor.cancelInlineEdit}>取消</button>
        <button onClick={() => editor.updateEditingAccount({ account_description: "修改的描述" })}>修改</button>
        <button onClick={() => void editor.saveInline()}>保存</button>
        <span>{editor.editingAccount?.account_description ?? "无草稿"}</span>
      </>;
    }
    renderLight(<EditorProbe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await ui.click(screen.getByRole("button", { name: "修改" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    expect(screen.getByText("修改的描述")).toBeInTheDocument();
    expect(refreshFailed).not.toHaveBeenCalled();
    await ui.click(screen.getByRole("button", { name: "取消" }));
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
