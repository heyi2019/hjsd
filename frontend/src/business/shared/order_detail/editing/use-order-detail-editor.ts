import { Form } from "antd";
import { useRef, useState } from "react";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import { ordersApi } from "../../../../shared/api/orders-api/orders";
import { useSession } from "../../../../shared/state/session";
import type { AccountExecutionDetail, AccountExecutionEvent } from "../../../../shared/api/types/account-execution";
import type { Account } from "../../../../shared/api/types/accounts";
import { normalizeError } from "../../../../shared/api/client";
import { appMessage } from "../../../../shared/ui/appFeedback";
import { useLatestRequest, useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { useAsyncAction } from "../../../../shared/hooks/useAsyncAction";
import { buildEventEdits, buildOperationEventCreates, buildOrderEdits, buildProfileEdits } from "./execution-edit-payload";
import type { EventDraft, OrderDraft, PartyAddition, OrderDetailEditor } from "./editor-types";
import { propagateSharedOrderExtra, sharedOrderIdsForEdit } from "./editor-utils";
import { editedMoneyError } from "./amount-validation";
import { buildManualCashflowEdits } from "./cashflow-drafts";
import { useOperationDrafts } from "./use-operation-drafts";
import { useOrderEditorReferences } from "./use-order-editor-references";
import { assertExecutionAccount } from "../execution-account";

/**
 * 订单详情编辑器状态机：库存中心和订单台账共用同一份订单级编辑状态。
 * 账号资料随强绑定订单一起保存，读取与保存后的回读始终限定为当前订单。
 *
 * 详情缓存由各调用方注入（getExecutionDetail / onSaved），hook 自身不持有列表缓存，
 * 库存中心与订单台账因此可共用同一套编辑状态，同时保留各自的列表筛选口径。
 */
export function useOrderDetailEditor(params: {
  getExecutionDetail: (accountId: number) => AccountExecutionDetail | undefined;
  onSaved: (accountId: number, detail: AccountExecutionDetail) => void;
  onRefreshFailed: (accountId: number, orderId: number) => void;
}): OrderDetailEditor {
  const { getExecutionDetail, onSaved, onRefreshFailed } = params;
  const { username, can } = useSession();
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [inlineEditId, setInlineEditId] = useState<number | null>(null);
  const [eventDrafts, setEventDrafts] = useState<Record<number, EventDraft>>({});
  const [orderDrafts, setOrderDrafts] = useState<Record<number, OrderDraft>>({});
  const [partyDrafts, setPartyDrafts] = useState<Record<number, PartyAddition[]>>({});
  const { employees, pools, employeeError, poolError, ensureEmployees, ensurePools, retryEmployees, retryPools } = useOrderEditorReferences();
  const [invEditExtraForm] = Form.useForm();
  const originalAccount = useRef<Account | null>(null);
  const originalDetail = useRef<AccountExecutionDetail | null>(null);
  const originalAccountExtras = useRef<Record<string, unknown>>({});
  const saveSession = useRequestSession(inlineEditId);
  const saveAction = useAsyncAction();
  const savingAccount = saveAction.pending;
  const { operationDrafts, clearOperationDrafts, updateOperationDraft, addOperationDraft, removeOperationDraft } =
    useOperationDrafts(employees, username, saveAction.isPending);
  const openVersion = useLatestRequest();
  const openingEditor = useRef(false);

  function getOriginalDetail(accountId: number): AccountExecutionDetail | undefined {
    if (!originalDetail.current) {
      const detail = getExecutionDetail(accountId);
      if (detail) originalDetail.current = JSON.parse(JSON.stringify(detail)) as AccountExecutionDetail;
    }
    return originalDetail.current ?? undefined;
  }

  function clearEditor() {
    saveAction.clearError();
    setInlineEditId(null);
    setEditingAccount(null);
    setEventDrafts({});
    clearOperationDrafts();
    setOrderDrafts({});
    setPartyDrafts({});
    originalAccount.current = null;
    originalDetail.current = null;
    originalAccountExtras.current = {};
    invEditExtraForm.resetFields();
  }

  function prepareEditor() {
    // 与详情并行预取，复用 GET 去重。失败时仍由表单按原流程加载和提示。
    void orderFormFieldsApi.list("INVEDIT", true).catch(() => undefined);
    void orderFormFieldsApi.listSectionLabels("INVEDIT").catch(() => undefined);
    return loadEditorReferences();
  }

  async function loadEditorReferences() {
    await Promise.all([ensureEmployees(true), can("order.event.post") ? ensurePools() : undefined]);
  }

  async function openEditor(account: Account, isCurrent?: () => boolean, prepared?: Promise<void>): Promise<boolean> {
    if (saveAction.isPending()) {
      appMessage.warning("当前订单正在保存，请稍候");
      return false;
    }
    const version = openVersion.start();
    saveAction.clearError();
    openingEditor.current = true;
    setInlineEditId(null);
    // 只有能更正流水账户的角色需要下拉选项。普通资料编辑不请求资金账户。
    await (prepared ?? loadEditorReferences());
    if (!openVersion.isCurrent(version)) return false;
    if (isCurrent && !isCurrent()) {
      openingEditor.current = false;
      clearEditor();
      return false;
    }
    openingEditor.current = false;
    setEditingAccount({ ...account });
    setEventDrafts({});
    clearOperationDrafts();
    setOrderDrafts({});
    setPartyDrafts({});
    invEditExtraForm.resetFields();
    originalAccount.current = JSON.parse(JSON.stringify(account)) as Account;
    const detail = getExecutionDetail(account.id);
    originalDetail.current = detail ? JSON.parse(JSON.stringify(detail)) as AccountExecutionDetail : null;
    originalAccountExtras.current = { ...(account.extra_values ?? {}) };
    invEditExtraForm.setFieldsValue({ form_extra: account.extra_values ?? {} });
    setInlineEditId(account.id);
    return true;
  }

  function cancelPendingOpen() {
    openVersion.invalidate();
    if (openingEditor.current) {
      openingEditor.current = false;
      clearEditor();
    }
  }

  function cancelInlineEdit() {
    if (saveAction.isPending()) {
      appMessage.warning("当前订单正在保存，请稍候");
      return;
    }
    const hadEditor = openingEditor.current || originalAccount.current !== null || inlineEditId !== null;
    openingEditor.current = false;
    openVersion.invalidate();
    if (hadEditor) clearEditor();
  }

  function updateEventDraft(event: AccountExecutionEvent, changes: { amount?: string; note?: string | null; occurred_at?: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[] }) {
    if (saveAction.isPending()) return;
    if (editingAccount) getOriginalDetail(editingAccount.id);
    setEventDrafts((current) => ({
      ...current,
      [event.id]: {
        ...(current[event.id] ?? { id: event.id, expected_amount: event.amount, amount: event.amount, note: event.note ?? null, occurred_at: event.occurred_at ?? "", form_extra: event.form_extra ?? {} }),
        ...changes,
      },
    }));
  }

  function updateEditingAccount(changes: Partial<Account>) {
    if (saveAction.isPending()) return;
    setEditingAccount((current) => current ? { ...current, ...changes } : current);
  }

  function updateOrderDraft(orderId: number, changes: Partial<Omit<OrderDraft, "order_id">>) {
    if (saveAction.isPending()) return;
    const detail = editingAccount ? getOriginalDetail(editingAccount.id) : undefined;
    const sharedOrderIds = sharedOrderIdsForEdit(detail, orderId);
    const originalOrders = detail?.orders ?? [];
    const originalOrder = originalOrders.find((order) => order.order_id === orderId);
    setOrderDrafts((current) => {
      const currentDraft = current[orderId] ?? { order_id: orderId, occurred_at: originalOrder?.occurred_at ?? originalOrder?.created_at ?? "", note: originalOrder?.note ?? "", form_extra: {} };
      const next = {
        ...current,
        [orderId]: {
          ...currentDraft,
          ...changes,
          form_extra: { ...currentDraft.form_extra, ...(changes.form_extra ?? {}) },
        },
      };
      const sharedExtra = changes.form_extra ?? {};
      return propagateSharedOrderExtra(next, sharedOrderIds, sharedExtra, originalOrders);
    });
  }

  function updatePartyDraft(orderId: number, addition: PartyAddition) {
    if (saveAction.isPending()) return;
    setPartyDrafts((current) => {
      const existing = current[orderId] ?? [];
      const same = (item: PartyAddition) => item.entity_type === addition.entity_type
        && item.entity_id === addition.entity_id
        && item.role === addition.role;
      const previous = existing.find(same);
      if (previous && (previous.operation ?? "add") === (addition.operation ?? "add")) return current;
      const remaining = existing.filter((item) => !same(item));
      return { ...current, [orderId]: previous ? remaining : [...remaining, addition] };
    });
  }

  async function saveInline() {
    if (!editingAccount || inlineEditId !== editingAccount.id) return;
    const token = saveSession.current();
    await saveAction.run(async () => {
      try {
        const extraValues = await invEditExtraForm.validateFields();
        if (!saveSession.isCurrent(token)) return;
        const { id } = editingAccount;
        const original = originalAccount.current;
        if (!original) throw new Error("编辑资料已失效，请重新打开");
        const { profile, expectedProfile } = buildProfileEdits(original, editingAccount, originalAccountExtras.current, extraValues?.form_extra ?? {});
        const detail = getOriginalDetail(id);
        const originalEvents = detail?.orders.flatMap((order) => order.events) ?? [];
        const events = buildEventEdits(originalEvents, eventDrafts);
        if (events.some((item) => editedMoneyError(item.amount, item.amount !== item.expected_amount))) throw new Error("请填写有效的金额");
        const new_events = buildOperationEventCreates(operationDrafts);
        if (new_events.length && !can("order.event.post")) throw new Error("当前无权新增运营记录，请取消编辑后重新打开");
        const orders = buildOrderEdits(detail?.orders ?? [], orderDrafts);
        const parties = Object.entries(partyDrafts).flatMap(([orderId, additions]) => additions.map(({ display_name: _displayName, ...item }) => ({ order_id: Number(orderId), ...item })));
        const sourceOrderId = editingAccount.source_order_id;
        if (sourceOrderId == null) throw new Error("账号没有绑定来源订单，无法保存详情");
        await ordersApi.updateExecution(sourceOrderId, {
          profile,
          expected_profile: expectedProfile,
          events,
          new_events,
          cashflows: buildManualCashflowEdits(orderDrafts[sourceOrderId]?.manualCashflows),
          orders,
          parties,
        });
        if (!saveSession.isCurrent(token)) return;
        try {
          const detail = await ordersApi.executionDetail(sourceOrderId, { imagePreviews: true, fresh: true });
          if (!saveSession.isCurrent(token)) return;
          assertExecutionAccount(detail, id, "订单");
          onSaved(id, detail);
        } catch (refreshError) {
          if (!saveSession.isCurrent(token)) return;
          clearEditor();
          onRefreshFailed(id, sourceOrderId);
          appMessage.warning("修改已保存，但刷新明细失败，请重新加载");
          console.warn("reload execution detail after save failed", normalizeError(refreshError).message);
          return;
        }
        clearEditor();
        appMessage.success("修改已保存");
      } catch (err) {
        if (!saveSession.isCurrent(token)) return;
        if (err && typeof err === "object" && "errorFields" in err) {
          throw new Error("请检查表单中标注的必填项和格式");
        }
        throw err;
      }
    });
  }

  return {
    editingAccount,
    inlineEditId,
    eventDrafts,
    updateEventDraft,
    operationDrafts,
    updateOperationDraft,
    addOperationDraft,
    removeOperationDraft,
    updateEditingAccount,
    orderDrafts,
    updateOrderDraft,
    partyDrafts,
    updatePartyDraft,
    employees,
    pools,
    employeeError,
    poolError,
    retryEmployees,
    retryPools,
    ensureEmployees,
    invEditExtraForm,
    savingAccount,
    saveError: saveAction.error,
    prepareEditor,
    openEditor,
    cancelPendingOpen,
    isSaving: saveAction.isPending,
    cancelInlineEdit,
    saveInline,
  };
}
