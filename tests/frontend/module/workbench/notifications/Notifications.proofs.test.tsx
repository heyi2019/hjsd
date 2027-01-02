import "./notificationFixtures";
import { fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { renderLightWithPeriod as renderLight } from "@fixtures/shared/render";
import { clearApiCache } from "@/shared/api/client";
import { proofChecksApi } from "@/shared/api/proofChecks.api";
import { WorkbenchPage } from "@/workbench/WorkbenchPage";
import { workbenchSummary } from "@fixtures/shared/api/api-responses";
import { prepareSummaryEntry, summaryEntry } from "@/workbench/overview/summaryEntry";
import { inboxHeadStart, pendingInboxRead, prepareInboxEntry, readInboxPage } from "@/workbench/notifications/inboxEntry";
import { useProofReminders } from "@/workbench/notifications/useProofReminders";
import { Notifications } from "@/workbench/notifications/Notifications";
import { workbenchApi } from "@/shared/api/workbench.api";
import { notificationsApi } from "@/shared/api/notifications.api";
import { appMessage } from "@/shared/ui/appFeedback";

const proofPage = {
  total: 2,
  items: ["HS0069", "TH0067"].map((order_no, index) => ({
    order_no, flow_no: "ZC0043" + (8 + index), amount: "100", occurred_on: "2026-12-31", pool_id: 4,
    pool_name: "测试账户", ledger_type: "BUSINESS" as const, order_id: index + 1, account_id: index + 1,
    proof_files: index ? [] : ["20.00", "55.00", "50.00"].map((amount, id) => ({ id, file_name: "图", amounts: [amount] })),
    proof_amount: index ? null : "125.00", difference: index ? null : "25.00",
    issues: [index ? "missing" as const : "mismatch" as const], version: "v1", notified: false,
    reviewed_by: null, reviewed_at: null, reason: null,
  })),
};

it("凭证异常逐笔展示，点击正文直达核对，不显示重复操作文字", async () => {
  const navigate = vi.fn();
  const view = renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText("去核对")).not.toBeInTheDocument();
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce(proofPage);
  view.rerender(<Notifications key="new" onPartyNavigate={navigate} />);
  const actions = await screen.findAllByRole("button", { name: /ZC0043[89]/ });
  expect(screen.queryByText("去核对")).toBeNull();
  expect(actions).toHaveLength(2);
  expect(screen.getByText("图3 50.00")).toBeVisible();
  expect(screen.getByText("差额 +25.00")).toBeVisible();
  expect(screen.getByText("凭证合计 125.00")).toBeVisible();
  expect(screen.getByText(/TH0067 · ZC00439 · 缺少凭证/)).toBeVisible();
  expect(screen.getByText("测试账户")).toBeVisible();
  expect(screen.getAllByText("流水日期 2026-12-31")).toHaveLength(2);
  expect(screen.getAllByText("未读")).toHaveLength(2);
  fireEvent.click(actions[0]);
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  expect(screen.getByText("已读")).toBeVisible();
  expect(screen.getByText("未读")).toBeVisible();
  fireEvent.click(actions[1]);
  await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
  expect(proofChecksApi.markRead).toHaveBeenCalledTimes(2);
  expect(screen.getAllByText("已读")).toHaveLength(2);
  expect(screen.getByText(/TH0067 · ZC00439/)).toBeInTheDocument();
  expect(navigate).toHaveBeenNthCalledWith(1, "/funds?tab=reconciliations&proof=ZC00438");
  expect(navigate).toHaveBeenNthCalledWith(2, "/funds?tab=reconciliations&proof=ZC00439");
});

it("凭证消息正文保存失败留在原位，重试成功才进入单笔核对，手机回前台刷新已读", async () => {
  const navigate = vi.fn();
  const feedback = vi.spyOn(appMessage, "error").mockImplementation(() => undefined as never);
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce(proofPage);
  vi.mocked(proofChecksApi.markRead).mockRejectedValueOnce(new Error("offline"));
  renderLight(<Notifications mobile onPartyNavigate={navigate} />, { user: "admin" });
  fireEvent.click(await screen.findByText(/TH0067 · ZC00439/));
  const retry = await screen.findByText("重试");
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getAllByText("未读")).toHaveLength(2);
  fireEvent.click(retry);
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/funds?tab=reconciliations&proof=ZC00439"));
  expect(screen.getByText("已读")).toBeVisible();
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce({ ...proofPage,
    items: proofPage.items.map(row => ({ ...row, read_at: "2026-12-31T17:51:00" })) });
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(screen.getAllByText("已读")).toHaveLength(2));
  feedback.mockRestore();
});

it("业务经办人可读本人凭证异常，点击只记个人已读并定位流水", async () => {
  const navigate = vi.fn();
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce(proofPage);
  renderLight(<Notifications onPartyNavigate={navigate} />, { user: "operator" });
  fireEvent.click(await screen.findByRole("button", { name: /ZC00438/ }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/funds?tab=reconciliations&proof=ZC00438"));
  expect(proofChecksApi.markRead).toHaveBeenCalledTimes(1);
  expect(proofChecksApi.process).not.toHaveBeenCalled();
});

it("经营查看人无核实权限时工作台不查询凭证异常笔数", async () => {
  renderLight(<WorkbenchPage onWorkbenchNavigate={vi.fn()} />, { user: "viewer" });
  await waitFor(() => expect(workbenchApi.summary).toHaveBeenCalled());
  await act(async () => { await Promise.resolve(); });
  expect(proofChecksApi.list).not.toHaveBeenCalled();
  expect(screen.queryByText("去核对")).not.toBeInTheDocument();
});

it("凭证异常计数失败时不展示旧提醒，重新进入可恢复", async () => {
  const navigate = vi.fn();
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce(proofPage).mockRejectedValueOnce(new Error("不可用")).mockResolvedValueOnce({items: proofPage.items.slice(0, 1), total: 1});
  const view = renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  expect(await screen.findByText(/TH0067 · ZC00439/)).toBeInTheDocument();
  view.rerender(<Notifications key="failed" onPartyNavigate={navigate} />);
  await act(async () => { await Promise.resolve(); });
  expect(screen.queryByText("去核对")).not.toBeInTheDocument();
  view.rerender(<Notifications key="retry" onPartyNavigate={navigate} />);
  expect(await screen.findByText(/HS0069 · ZC00438/)).toBeInTheDocument();
});

it("首页凭证核实通知已读后保留，跳转仅定位对应流水", async () => {
  const navigate = vi.fn();
  vi.mocked(notificationsApi.list).mockResolvedValue({ items: [{
    id: 75, notification_type: "PROOF_NOTIFY", title: "支付凭证待核实", message: "核实流水 SR00015",
    entity_type: "cashflow", entity_id: "SR00015", created_at: "2026-12-01T12:30:00", read_at: null,
  }], next_cursor: null });
  renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  fireEvent.click(await screen.findByText("核实流水 SR00015"));
  fireEvent.click(await screen.findByText("查看凭证核对"));
  expect(navigate).toHaveBeenCalledWith("/funds?tab=reconciliations&proof=SR00015");
  expect(await screen.findByText("已读")).toBeInTheDocument();
});

it("消息行只显示阅读状态，双操作在详情选择，已核对记录仍可查看", async () => {
  const base = { read_at: "2026-12-01T00:00:00", title: "提醒", message: "业务提醒" };
  vi.mocked(notificationsApi.list).mockImplementation(async ({ category }) => ({
    items: category === "contract" ? [
      { ...base, id: 71, entity_id: "7", entity_type: "installment_schedule", contract_no: "HS0071-FQ", notification_type: "INSTALLMENT_DUE" },
      { ...base, id: 72, entity_id: "8", entity_type: "installment_schedule", contract_no: "HS0072-FQ", notification_type: "INSTALLMENT_DUE", completed_label: "已收款" },
    ] : category === "inventory" ? [
      { ...base, id: 73, entity_id: "9", entity_type: "account", inventory_order_id: 32, notification_type: "INVENTORY_AGING" },
      { ...base, id: 74, entity_id: "10", entity_type: "account", inventory_order_id: 33, notification_type: "INVENTORY_AGING", completed_label: "已售出" },
    ] : category === "funds" ? [
      { ...base, id: 75, entity_id: "11", entity_type: "deposit", deposit_ledger: "BUSINESS", notification_type: "DEPOSIT_OUTSTANDING" },
      { ...base, id: 76, entity_id: "12", entity_type: "deposit", deposit_ledger: "STUDIO", notification_type: "DEPOSIT_OUTSTANDING", completed_label: "已退回" },
    ] : [], next_cursor: null,
  }));
  const navigate = vi.fn();
  vi.mocked(proofChecksApi.list).mockImplementation(async ({ reviewed }) => reviewed
    ? { items: [{ ...proofPage.items[0], reviewed_at: "2026-12-31T00:00:00" }], total: 1 } : { items: [], total: 0 });
  renderLight(<Notifications onPartyNavigate={navigate} />, { user: "admin" });
  for (const [tab, done, actions] of [
    ["合约消息", "已收款", ["去收款", "去跟进"]],
    ["库存消息", "已售出", ["去上架", "查看库存"]],
    ["资金消息", "已退回", ["去退押金"]],
  ] as const) {
    fireEvent.click(screen.getByRole("tab", { name: tab }));
    const rows = await screen.findAllByRole("button", { name: /业务提醒/ });
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(within(row).getAllByText("已读")).toHaveLength(1);
    expect(screen.queryByText(done)).toBeNull();
    for (const label of actions) expect(screen.queryByText(label)).toBeNull();
    if (actions.length > 1) {
      fireEvent.click(rows[0]);
      const dialog = within(await screen.findByRole("dialog"));
      for (const label of actions) expect(dialog.getByText(label)).toBeVisible();
      fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    } else expect(rows[0]).toHaveAttribute("aria-description", actions[0]);
  }
  expect(screen.queryByText("已核对")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: /ZC00438/ }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith("/funds?tab=reconciliations&proof=ZC00438&reviewed=1"));
});

it("手机预览合并凭证与普通消息最多三条，已读状态及识别时间可见", async () => {
  vi.mocked(proofChecksApi.list).mockResolvedValue({ ...proofPage, items: proofPage.items.map(row =>
    ({ ...row, scanned_at: "2026-12-31T16:41:00" })) });
  let finish!: (page: Awaited<ReturnType<typeof notificationsApi.list>>) => void;
  vi.mocked(notificationsApi.list).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  renderLight(<Notifications mobile onPartyNavigate={vi.fn()} />, { user: "admin" });
  expect(await screen.findAllByText(/识别时间 2026-12-31 16:41/)).toHaveLength(2);
  expect(screen.queryByRole("status", { name: "正在加载消息" })).toBeNull();
  expect(screen.getByLabelText("正在更新消息")).toBeVisible();
  finish({ next_cursor: null, items: [1, 2, 3].map(id => ({
    id, title: "提醒", message: "普通通知" + id, entity_type: "other", entity_id: String(id), read_at: "2026-12-31T16:30:00",
  })) });
  expect(await screen.findByText("普通通知1")).toBeVisible();
  expect(await screen.findAllByText(/识别时间 2026-12-31 16:41/)).toHaveLength(2);
  expect(screen.queryByText("普通通知2")).toBeNull();
  expect(screen.getByText("已读")).toBeVisible();
  expect(screen.getAllByText("未读")).toHaveLength(2);
});

it("工作台待办计数给首屏汇总让行，消息和待办仅由主列表同步提醒", async () => {
  const original = window.location.href;
  window.history.replaceState(null, "", "#/workbench");
  let finish!: () => void;
  vi.mocked(workbenchApi.summary).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(workbenchSummary()); }));
  let synced!: (result: { created: number }) => void;
  vi.mocked(notificationsApi.syncReminders).mockReturnValueOnce(new Promise(resolve => { synced = resolve; }));
  vi.mocked(notificationsApi.todoCounts)
    .mockResolvedValueOnce({ sale: 0, funds: 0, contract: 1 })
    .mockResolvedValueOnce({ sale: 0, funds: 0, contract: 2 });
  prepareSummaryEntry();
  const view = renderLight(<WorkbenchPage />, { user: "admin" });
  try {
    expect(notificationsApi.todoCounts).not.toHaveBeenCalled();
    await act(async () => finish());
    const button = screen.getByRole("button", { name: "我的待办" });
    await waitFor(() => expect(button).toHaveTextContent("1"));
    fireEvent.click(button);
    const tasks = await screen.findByRole("region", { name: "我的待办" });
    fireEvent.click(within(tasks).getByRole("tab", { name: "合约 1" }));
    expect(notificationsApi.list).toHaveBeenCalledWith(expect.objectContaining({ todo_group: "contract" }));
    expect(notificationsApi.todoCounts).toHaveBeenCalledTimes(1);
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("tab", { name: "售出消息" }));
    await act(async () => synced({ created: 1 }));
    await waitFor(() => expect(button).toHaveTextContent("2"));
    expect(notificationsApi.syncReminders).toHaveBeenCalledTimes(1);
  } finally {
    finish();
    view.unmount();
    summaryEntry.clear();
    window.history.replaceState(null, "", original);
  }
});

it("工作台冷启动凭证查询复用汇总等待窗口，提前完成即读取，超时放行且撤权取消", async () => {
  const original = window.location.href;
  window.history.replaceState(null, "", "#/workbench");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (const mode of ["ready", "timeout", "disabled"] as const) {
      let finish!: () => void;
      vi.mocked(workbenchApi.summary).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(workbenchSummary()); }));
      vi.mocked(proofChecksApi.list).mockClear();
      prepareSummaryEntry();
      const view = renderHook((enabled: boolean) => useProofReminders(enabled, "admin"), { initialProps: true });
      try {
        expect(proofChecksApi.list).not.toHaveBeenCalled();
        if (mode === "disabled") view.rerender(false);
        if (mode === "ready") await act(async () => finish());
        else await act(async () => { await vi.advanceTimersByTimeAsync(150); });
        expect(proofChecksApi.list).toHaveBeenCalledTimes(mode === "disabled" ? 0 : 1);
        await act(async () => { finish(); await vi.advanceTimersByTimeAsync(150); });
        expect(proofChecksApi.list).toHaveBeenCalledTimes(mode === "disabled" ? 0 : 1);
      } finally {
        view.unmount();
        finish();
        summaryEntry.clear();
      }
    }
  } finally {
    vi.useRealTimers();
    window.history.replaceState(null, "", original);
  }
});

it("首批消息交接后凭证仍短暂让行，超时放行且不会二次请求", async () => {
  const original = window.location.href;
  window.history.replaceState(null, "", "#/workbench");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let finish!: () => void;
  vi.mocked(notificationsApi.list).mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ items: [], next_cursor: null });
  }));
  const clear = prepareInboxEntry(true, () => true);
  const pending = readInboxPage(true, "latest");
  const view = renderHook(() => useProofReminders(true, "admin"));
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(349); });
    expect(proofChecksApi.list).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(proofChecksApi.list).toHaveBeenCalledTimes(1);
    // 提醒释放后，后台预取仍应等实际收件箱读取完成。
    const background = pendingInboxRead();
    expect(background).toBeDefined();
    await act(async () => { finish(); await pending; await background; });
    expect(pendingInboxRead()).toBeUndefined();
    expect(proofChecksApi.list).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    clear?.();
    finish();
    vi.useRealTimers();
    window.history.replaceState(null, "", original);
  }
});

it("汇总交接后首批消息等汇总完成，慢网最多让行 300ms", async () => {
  const original = window.location.href;
  window.history.replaceState(null, "", "#/workbench");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    for (const ready of [true, false]) {
      let finish!: () => void;
      vi.mocked(workbenchApi.summary).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(workbenchSummary()); }));
      vi.mocked(notificationsApi.list).mockClear();
      prepareSummaryEntry();
      const summary = summaryEntry.read(() => workbenchApi.summary(undefined));
      const clear = prepareInboxEntry(true, () => true);
      try {
        await vi.advanceTimersByTimeAsync(ready ? 160 : 299);
        expect(notificationsApi.list).not.toHaveBeenCalled();
        if (ready) finish();
        await vi.advanceTimersByTimeAsync(1);
        expect(notificationsApi.list).toHaveBeenCalledTimes(1);
      } finally {
        finish();
        await summary;
        clear?.();
      }
    }
  } finally {
    vi.useRealTimers();
    window.history.replaceState(null, "", original);
  }
});

it("等待汇总的时间不占用收件箱窗口，凭证从消息发出起最多让行 350ms", async () => {
  const original = window.location.href;
  window.history.replaceState(null, "", "#/workbench");
  vi.useFakeTimers();
  let finishSummary!: () => void;
  let finishInbox!: () => void;
  vi.mocked(workbenchApi.summary).mockReturnValueOnce(new Promise(resolve => {
    finishSummary = () => resolve(workbenchSummary());
  }));
  vi.mocked(notificationsApi.list).mockReturnValueOnce(new Promise(resolve => {
    finishInbox = () => resolve({ items: [], next_cursor: null });
  }));
  prepareSummaryEntry();
  const clear = prepareInboxEntry(true, () => true);
  const released = vi.fn();
  try {
    void inboxHeadStart()?.then(released);
    await vi.advanceTimersByTimeAsync(200);
    finishSummary();
    await vi.advanceTimersByTimeAsync(349);
    expect(released).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(released).toHaveBeenCalledTimes(1);
    expect(pendingInboxRead()).toBeDefined();
  } finally {
    finishSummary();
    finishInbox();
    clear?.();
    summaryEntry.clear();
    vi.useRealTimers();
    window.history.replaceState(null, "", original);
  }
});

it("H5 回访保留同范围只读凭证，刷新失败、撤权和切换工作室清除预览", async () => {
  for (const mode of ["failure", "owner", "permission", "write"]) {
    let reject!: () => void;
    vi.mocked(proofChecksApi.list).mockResolvedValueOnce(proofPage).mockReturnValueOnce(
      new Promise((_, fail) => { reject = () => fail(new Error("不可用")); }),
    );
    const view = renderHook(({ active, owner, allowed }) => useProofReminders(allowed, owner, false, !active),
      { initialProps: { active: true, owner: "A", allowed: true } });
    await waitFor(() => expect(view.result.current?.items).toHaveLength(2));
    view.rerender({ active: false, owner: "A", allowed: true });
    expect(view.result.current).toBeUndefined();
    view.rerender({ active: true, owner: "A", allowed: true });
    const preview = view.result.current;
    expect(preview?.isPending(proofPage.items[0])).toBe(true);
    const navigate = vi.fn();
    await preview?.open(proofPage.items[0], navigate);
    expect(navigate).not.toHaveBeenCalled();
    if (mode === "write") clearApiCache();
    if (mode === "failure") await act(async () => { reject(); });
    else view.rerender({ active: true, owner: mode === "owner" ? "B" : "A", allowed: mode !== "permission" });
    expect(view.result.current).toBeUndefined();
    view.unmount();
  }
});

it("H5 工作台返回时凭证保持在普通消息前面，刷新后再允许点击", async () => {
  let finish!: () => void;
  vi.mocked(proofChecksApi.list).mockResolvedValueOnce(proofPage).mockReturnValueOnce(
    new Promise(resolve => { finish = () => resolve(proofPage); }),
  );
  vi.mocked(notificationsApi.list).mockResolvedValue({ next_cursor: null, items: [1, 2, 3].map(id => ({
    id, title: "提醒", message: "普通通知" + id, entity_type: "other", entity_id: String(id), read_at: null,
  })) });
  const navigate = vi.fn();
  const page = (active: boolean) => <Notifications mobile active={active} onPartyNavigate={navigate} />;
  const view = renderLight(page(true), { user: "admin" });
  await screen.findByText(/HS0069 · ZC00438/);
  await screen.findByText("普通通知1");
  view.rerender(page(false));
  view.rerender(page(true));
  const preview = within(screen.getByRole("region", { name: "最新消息" }));
  const proof = () => preview.getByRole("button", { name: /ZC00438/ });
  expect(proof()).toBeDisabled();
  expect(preview.queryByText("普通通知2")).toBeNull();
  expect(proof().compareDocumentPosition(preview.getByText("普通通知1")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => { finish(); });
  expect(proof()).toBeEnabled();
});
