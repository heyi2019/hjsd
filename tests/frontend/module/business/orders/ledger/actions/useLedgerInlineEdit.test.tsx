import { act, screen, waitFor } from "@testing-library/react";
import { Form } from "antd";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useLedgerInlineEdit } from "@/business/orders/ledger/actions/useLedgerInlineEdit";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { orderFormFieldsApi } from "@/shared/api/orders-api/order-form-fields";
import { employeesApi } from "@/shared/api/org.api";
import type { Order } from "@/shared/api/types/orders";
import { appMessage as message } from "@/shared/ui/appFeedback";
import { renderLight } from "@fixtures/shared/render";
import { seedOrderFormFields } from "@fixtures/shared/seeds/orderFormFieldsSeed";

vi.mock("@/shared/api/orders-api/orders");
vi.mock("@/shared/api/orders-api/order-types");
vi.mock("@/shared/api/orders-api/order-form-fields");
vi.mock("@/shared/api/orders-api/list-columns");
vi.mock("@/shared/api/org.api");
vi.mock("@/shared/api/pools.api");
vi.mock("@/shared/api/customers.api");
vi.mock("@/shared/api/options.api");

const order1: Order = { id: 1, order_no: "HS-2026-0001", order_type: "HS", trade_date: "2026-10-01", status: "ACTIVE", business_mode: "SELF", account_id: 5 };
let ui: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  seedOrderFormFields();
  vi.mocked(orderFormFieldsApi.listSectionLabels).mockResolvedValue({});
  ui = userEvent.setup({ pointerEventsCheck: 0 });
  vi.mocked(employeesApi.list).mockResolvedValue([]);
  vi.spyOn(message, "error").mockImplementation((() => undefined) as never);
});

describe("useLedgerInlineEdit", () => {
  it.each(["展开", "编辑"])("%s订单时拒绝其他账号的详情", async (action) => {
    vi.mocked(ordersApi.executionDetail).mockResolvedValue({ account: { id: 999 }, orders: [] } as never);
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} />
        <button onClick={() => action === "展开" ? ledger.handleLedgerExpand(true, order1) : void ledger.openLedgerEditor(order1)}>{action}</button>
        <span>{`缓存:${Object.keys(ledger.ledgerOrderDetails).length},编辑:${ledger.inlineEditId ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(message.error).toHaveBeenCalledWith("账号详情与当前订单不一致，请刷新后重试"));
    expect(screen.getByText("缓存:0,编辑:无")).toBeInTheDocument();
  });
  it.each(["保存", "回读"])("在%s期间离开台账后，原订单只提交一次且不再更新页面", async (stage) => {
    const snapshot = { account: { id: 5, source_order_id: 1 }, orders: [], detail_view: { finance_rows: [] } } as never;
    const saved = vi.fn();
    let finish!: () => void;
    const pending = new Promise<never>((resolve) => { finish = () => resolve(snapshot); });
    const read = vi.mocked(ordersApi.executionDetail).mockClear().mockResolvedValue(snapshot);
    const write = vi.mocked(ordersApi.updateExecution).mockClear().mockResolvedValue(snapshot);
    function Probe() {
      const ledger = useLedgerInlineEdit({ onDetailSaved: saved });
      return <><Form form={ledger.invEditExtraForm} />
        <button onClick={() => void ledger.openLedgerEditor(order1)}>编辑</button>
        {ledger.inlineEditId && <button onClick={() => { void ledger.saveInline(); void ledger.saveInline(); }}>连续保存</button>}
      </>;
    }
    const view = renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByText("编辑"));
    const save = await screen.findByText("连续保存");
    read.mockClear();
    if (stage === "保存") write.mockReturnValueOnce(pending);
    else read.mockReturnValueOnce(pending);
    await ui.click(save);
    await waitFor(() => expect(stage === "保存" ? write : read).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => { finish(); await pending; });
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(stage === "保存" ? 0 : 1);
    expect(saved).not.toHaveBeenCalled();
  });

  it("参与方增删往返后不提交没有变化的角色", async () => {
    const selected = { ...order1, id: 1, account_id: 1 };
    const snapshot = { account: { id: 1, source_order_id: 1 }, orders: [], detail_view: { finance_rows: [] } } as never;
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(snapshot);
    vi.mocked(ordersApi.updateExecution).mockRejectedValueOnce(new Error("保存失败"));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} /><button onClick={() => void ledger.openLedgerEditor(selected)}>编辑</button>
        <button onClick={() => ledger.updatePartyDraft(1, { entity_type: "customer", entity_id: 3, role: "SELLER", operation: "remove" })}>移除原客户</button>
        <button onClick={() => ledger.updatePartyDraft(1, { entity_type: "customer", entity_id: 3, role: "SELLER" })}>恢复原客户</button>
        <button onClick={() => ledger.updatePartyDraft(1, { entity_type: "customer", entity_id: 4, role: "BUYER" })}>添加新客户</button>
        <button onClick={() => ledger.updatePartyDraft(1, { entity_type: "customer", entity_id: 4, role: "BUYER", operation: "remove" })}>撤销新客户</button>
        <button onClick={() => void ledger.saveInline()}>保存</button><span>{`编辑:${ledger.inlineEditId ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑:1");
    for (const name of ["移除原客户", "恢复原客户", "添加新客户", "撤销新客户", "保存"]) await ui.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(1, expect.objectContaining({ parties: [] })));
  });
  it("保存参与方草稿时不把显示名称提交给后端", async () => {
    const selected = { ...order1, id: 1, account_id: 1 };
    const snapshot = { account: { id: 1, source_order_id: 1 }, orders: [], detail_view: { finance_rows: [] } } as never;
    vi.mocked(ordersApi.executionDetail).mockResolvedValue(snapshot);
    vi.mocked(ordersApi.updateExecution).mockRejectedValueOnce(new Error("保存失败"));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} /><button onClick={() => void ledger.openLedgerEditor(selected)}>编辑</button>
        <button onClick={() => ledger.updatePartyDraft(1, { entity_type: "customer", entity_id: 3, role: "SELLER", display_name: "新客户" })}>添加客户</button>
        <button onClick={() => void ledger.saveInline()}>保存</button><span>{`编辑:${ledger.inlineEditId ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await screen.findByText("编辑:1");
    await ui.click(screen.getByRole("button", { name: "添加客户" }));
    await ui.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledWith(1, expect.objectContaining({ parties: [{ order_id: 1, entity_type: "customer", entity_id: 3, role: "SELLER" }] })));
  });
  it("订单预览使用缩略图，进入编辑前重新读取原图", async () => {
    const original = "data:image/png;base64,original";
    const preview = "data:image/jpeg;base64,thumbnail";
    const selected = { ...order1, id: 1, account_id: 1 };
    let resolveOld!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { resolveOld = resolve; });
    const detail = (description: string, isPreview: boolean) => ({
      account: { id: 1, source_order_id: 1, account_description: description, account_images: [isPreview ? preview : original] },
      image_previews: isPreview,
      orders: [],
    }) as never;
    vi.mocked(ordersApi.executionDetail)
      .mockResolvedValueOnce(detail("原预览", true))
      .mockReturnValueOnce(oldRequest)
      .mockResolvedValueOnce(detail("最新预览", true))
      .mockResolvedValueOnce(detail("最新详情", false));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} /><button onClick={() => void ledger.loadLedgerDetail({ id: 1, account_id: 1 })}>展开</button>
        <button onClick={() => void ledger.openLedgerEditor(selected)}>编辑</button>
        <button onClick={() => void ledger.loadLedgerDetail({ id: 1, account_id: 1 }, true)}>刷新</button>
        <span>{`预览:${ledger.ledgerOrderDetails[1]?.account.account_images?.[0] ?? "无"}`}</span>
        <span>{`详情:${ledger.ledgerOrderDetails[1]?.account.account_description ?? "无"}`}</span>
        <span>{`草稿:${ledger.editingAccount?.account_description ?? "无"},图片:${ledger.editingAccount?.account_images?.[0] ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "展开" }));
    await screen.findByText(`预览:${preview}`);
    await ui.click(screen.getByRole("button", { name: "编辑" }));
    await waitFor(() => expect(ordersApi.executionDetail).toHaveBeenCalledTimes(2));
    // 原图请求在刷新后返回时，不能把旧详情带入编辑草稿。
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText("详情:最新预览");
    await act(async () => resolveOld(detail("过期详情", false)));
    await screen.findByText(`草稿:最新详情,图片:${original}`);
    expect(screen.getByText("详情:最新详情")).toBeInTheDocument();
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { imagePreviews: true });
    expect(ordersApi.executionDetail).toHaveBeenCalledWith(1, { fresh: true });
  });
  it("订单保存失败后，之前等待加载的其他订单不能覆盖当前草稿", async () => {
    let resolveSecond!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const second = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { resolveSecond = resolve; });
    const firstOrder = { ...order1, id: 1, account_id: 1 };
    const secondOrder = { ...order1, id: 2, account_id: 2 };
    const snapshot = (id: number) => ({ account: { id, source_order_id: id }, orders: [], detail_view: { finance_rows: [] } }) as never;
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 2 ? second : Promise.resolve(snapshot(1)));
    vi.mocked(ordersApi.updateExecution).mockRejectedValueOnce(new Error("保存失败"));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} /><button onClick={() => void ledger.openLedgerEditor(firstOrder)}>编辑甲</button>
        <button onClick={() => void ledger.openLedgerEditor(secondOrder)}>编辑乙</button>
        <button onClick={() => ledger.updateEditingAccount({ account_description: "甲的草稿" })}>修改甲</button>
        <button onClick={() => void ledger.saveInline()}>保存甲</button>
        <span>{`编辑:${ledger.inlineEditId ?? "无"},草稿:${ledger.editingAccount?.account_description ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑甲" }));
    await screen.findByText("编辑:1,草稿:无");
    await ui.click(screen.getByRole("button", { name: "修改甲" }));
    await ui.click(screen.getByRole("button", { name: "编辑乙" }));
    await ui.click(screen.getByRole("button", { name: "保存甲" }));
    await waitFor(() => expect(ordersApi.updateExecution).toHaveBeenCalledTimes(1));
    await act(async () => resolveSecond(snapshot(2)));
    expect(screen.getByText("编辑:1,草稿:甲的草稿")).toBeInTheDocument();
  });
  it("订单台账连续编辑不同行时，只打开最后选择的订单", async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { resolveFirst = resolve; });
    const firstOrder = { ...order1, id: 1, account_id: 1 };
    const secondOrder = { ...order1, id: 2, account_id: 2 };
    const snapshot = (id: number) => ({ account: { id, source_order_id: id }, orders: [] }) as never;
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 1 ? first : Promise.resolve(snapshot(2)));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} /><button onClick={() => void ledger.openLedgerEditor(firstOrder)}>编辑甲</button>
        <button onClick={() => void ledger.openLedgerEditor(secondOrder)}>编辑乙</button>
        <span>{`展开:${ledger.expandedOrderIds.join(",")},编辑:${ledger.inlineEditId ?? "无"},草稿:${ledger.editingAccount?.id ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑甲" }));
    await ui.click(screen.getByRole("button", { name: "编辑乙" }));
    await screen.findByText("展开:2,编辑:2,草稿:2");
    await act(async () => resolveFirst(snapshot(1)));
    expect(screen.getByText("展开:2,编辑:2,草稿:2")).toBeInTheDocument();
  });

  it("订单台账切换展开行后，待加载的编辑不能抢回展开状态", async () => {
    let resolveFirst!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    const first = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve) => { resolveFirst = resolve; });
    const firstOrder = { ...order1, id: 1, account_id: 1 };
    const secondOrder = { ...order1, id: 2, account_id: 2 };
    const snapshot = (id: number) => ({ account: { id, source_order_id: id }, orders: [] }) as never;
    vi.mocked(ordersApi.executionDetail).mockImplementation((id) => id === 1 ? first : Promise.resolve(snapshot(2)));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><Form form={ledger.invEditExtraForm} /><button onClick={() => void ledger.openLedgerEditor(firstOrder)}>编辑甲</button>
        <button onClick={() => ledger.handleLedgerExpand(true, secondOrder)}>展开乙</button>
        <span>{`展开:${ledger.expandedOrderIds.join(",")},编辑:${ledger.inlineEditId ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "编辑甲" }));
    await ui.click(screen.getByRole("button", { name: "展开乙" }));
    await screen.findByText("展开:2,编辑:无");
    await act(async () => resolveFirst(snapshot(1)));
    expect(screen.getByText("展开:2,编辑:无")).toBeInTheDocument();
  });
  it.each(["success", "failure"])("订单详情强制刷新后忽略更早请求的%s结果", async (oldResult) => {
    let resolveOld!: (value: Awaited<ReturnType<typeof ordersApi.executionDetail>>) => void;
    let rejectOld!: (error: Error) => void;
    const oldRequest = new Promise<Awaited<ReturnType<typeof ordersApi.executionDetail>>>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const detail = (description: string) => ({ account: { id: 1, account_description: description }, orders: [] }) as never;
    vi.mocked(ordersApi.executionDetail).mockReturnValueOnce(oldRequest).mockResolvedValueOnce(detail("最新详情"));
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><button onClick={() => void ledger.loadLedgerDetail({ id: 1, account_id: 1 })}>读取</button>
        <button onClick={() => void ledger.loadLedgerDetail({ id: 1, account_id: 1 }, true)}>刷新</button>
        <span>{ledger.ledgerOrderDetails[1]?.account.account_description}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "读取" }));
    await ui.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("最新详情")).toBeInTheDocument();
    await act(async () => { if (oldResult === "failure") rejectOld(new Error("过时请求失败")); else resolveOld(detail("过时详情")); });
    expect(screen.getByText("最新详情")).toBeInTheDocument();
    expect(screen.queryByText("过时详情")).not.toBeInTheDocument();
    expect(message.error).not.toHaveBeenCalled();
  });
  it("详情刷新失败后丢弃旧缓存，且不收起后来展开的其他订单", async () => {
    let firstCalls = 0;
    const snapshot = (id: number, description: string) => ({ account: { id, account_description: description }, orders: [] }) as never;
    vi.mocked(ordersApi.executionDetail).mockImplementation(async (id) => {
      if (id !== 1) return snapshot(2, "订单乙");
      firstCalls += 1;
      if (firstCalls === 2) throw new Error("刷新失败");
      return snapshot(1, firstCalls === 1 ? "旧详情" : "重试详情");
    });
    function Probe() {
      const ledger = useLedgerInlineEdit();
      return <><button onClick={() => ledger.handleLedgerExpand(true, { ...order1, id: 1, account_id: 1 })}>展开甲</button>
        <button onClick={() => ledger.handleLedgerExpand(true, { ...order1, id: 2, account_id: 2 })}>展开乙</button>
        <button onClick={() => void ledger.refreshCachedLedgerDetail(1)}>刷新甲</button>
        <span>{`展开:${ledger.expandedOrderIds.join(",")},甲:${ledger.ledgerOrderDetails[1]?.account.account_description ?? "无"}`}</span></>;
    }
    renderLight(<Probe />, { user: "admin" });
    await ui.click(screen.getByRole("button", { name: "展开甲" }));
    await screen.findByText("展开:1,甲:旧详情");
    await ui.click(screen.getByRole("button", { name: "展开乙" }));
    await screen.findByText("展开:2,甲:旧详情");
    await ui.click(screen.getByRole("button", { name: "刷新甲" }));
    await screen.findByText("展开:2,甲:无");
    await ui.click(screen.getByRole("button", { name: "展开甲" }));
    await screen.findByText("展开:1,甲:重试详情");
  });
});
