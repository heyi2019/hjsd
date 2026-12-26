import { useActionOpening } from "../../shared/operations/useActionOpening";
import { activeEmployeeList, activePoolList } from "@/shared/lib/referenceOptions";
import { appMessage } from "../../../shared/ui/appFeedback";
import { useRef, useState, type Key, type Dispatch, type SetStateAction } from "react";
import { employeesApi } from "../../../shared/api/org.api";
import { poolsApi } from "../../../shared/api/pools.api";
import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";
import type { Account } from "../../../shared/api/types/accounts";
import type { Pool } from "../../../shared/api/types/finance";
import { normalizeError } from "../../../shared/api/client";
import { consignmentListings, type ConsignmentListing } from "../../shared/operations/consignment-logic";
import { type OrderPartyLink } from "../../shared/order_detail/OrderDetail.shared";
import type { OrderProfileTarget } from "../../shared/operations/profile-modal";
import { type BusinessCenterEntryTab } from "../../businessCenter";
import { type InventoryActionKey } from "./helpers";
import type { InventoryOrderRow } from "./types";
import type { CashflowTarget } from "../../../finance/cashflow/types";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { useLatestRequest } from "../../../shared/hooks/useLatestRequest";
import type { ActionExecution } from "./useExecutionCache";
import { inventoryRowKey } from "./types";
import { useInventoryCancellation } from "./useInventoryCancellation";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { partyDetailPath } from "@/shared/lib/partyNavigation";

export function useInventoryActions(params: {
  active?: boolean;
  prepareEditor?: () => Promise<void>;
  // list 域注入
  load: () => Promise<void>;
  setError: Dispatch<SetStateAction<{ message: string; code?: string } | null>>;
  // cache 域注入
  loadOrderExecution: (orderId: number, accountId: number, force?: boolean) => Promise<AccountExecutionDetail | null>;
  loadActionExecution: (row: Account, isActive: () => boolean, options?: { fresh?: boolean }) => Promise<ActionExecution | null>;
  loadEditorExecution: (row: Account, orderId: number) => Promise<AccountExecutionDetail | null>;
  removeFromInventory: (accountId: number) => void;
  expandTo: (ids: Key[]) => void;
  // editor 域注入（本地 openEditor/cancelInlineEdit 会再包装一层）
  editorOpenEditor: (account: Account, isCurrent?: () => boolean, prepared?: Promise<void>) => Promise<boolean>;
  editorCancelInlineEdit: () => void;
  editorCancelPendingOpen: () => void;
  editorIsSaving: () => boolean;
  editorSaveInline: () => Promise<void>;
  inlineEditId: number | null;
  // 上层回调
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
}) {
  const mobile = useH5Viewport();
  const {
    load, setError,
    loadOrderExecution, loadActionExecution, loadEditorExecution, removeFromInventory,
    expandTo,
    editorOpenEditor, editorCancelInlineEdit, editorCancelPendingOpen, editorIsSaving, editorSaveInline, inlineEditId,
    onNavigate,
  } = params;
  const [saleTarget, setSaleTarget] = useState<Account | null>(null);
  const [consignmentTarget, setConsignmentTarget] = useState<Account | null>(null);
  const [rebateTarget, setRebateTarget] = useState<Account | null>(null);
  const [cashflowTarget, setCashflowTarget] = useState<CashflowTarget | null>(null);
  const { request: actionRequest, track, feedback } = useActionOpening(params.active ?? true);
  const [cashflowPools, setCashflowPools] = useState<Pool[]>([]);
  const [cashflowUsers, setCashflowUsers] = useState<EmployeeOption[]>([]);
  const [profileTarget, setProfileTarget] = useState<OrderProfileTarget | null>(null);
  const [platformOffsaleTarget, setPlatformOffsaleTarget] = useState<{ account: Account; records: ConsignmentListing[] } | null>(null);
  const editIntent = useLatestRequest();
  const editRequestsRef = useRef<Record<string, Promise<AccountExecutionDetail | null>>>({});
  async function openProfile(account: Account, mode: OrderProfileTarget["mode"]) {
    const request = actionRequest.start();
    if (mode !== "images") {
      setProfileTarget({ account, mode });
      return;
    }
    if (account.source_order_id == null) {
      appMessage.warning("当前账号没有绑定来源订单，无法读取图片");
      return;
    }
    await withActionDetail(account, request, Promise.resolve(), (detail) => {
      if (detail.account.id !== account.id) {
        setError({ message: "账号详情与当前库存不一致，请刷新后重试" });
        return;
      }
      setProfileTarget({ account: detail.account, mode });
    }, { fresh: true }).catch((cause) => {
      if (actionRequest.isCurrent(request)) setError(normalizeError(cause));
    });
  }
  async function openEditor(account: Account, orderId?: number) {
    const action = actionRequest.start();
    const boundOrderId = orderId ?? account.source_order_id;
    if (boundOrderId == null) {
      appMessage.warning("当前账号没有绑定来源订单，无法编辑");
      return;
    }
    if (editorIsSaving()) {
      appMessage.warning("当前订单正在保存，请稍候");
      return;
    }
    const intent = editIntent.start();
    editorCancelPendingOpen();
    const key = inventoryRowKey(boundOrderId, account.id);
    const prepared = params.prepareEditor?.();
    const request = editRequestsRef.current[key] ?? loadEditorExecution(account, boundOrderId);
    editRequestsRef.current[key] = request;
    try {
      const detail = await request;
      if (!detail || !editIntent.isCurrent(intent) || !actionRequest.isCurrent(action)) return;
      const opened = await editorOpenEditor(detail.account, () => actionRequest.isCurrent(action), prepared);
      if (opened && editIntent.isCurrent(intent) && actionRequest.isCurrent(action)) expandTo([inventoryRowKey(boundOrderId, detail.account.id)]);
    } finally {
      if (editRequestsRef.current[key] === request) delete editRequestsRef.current[key];
    }
  }
  function cancelInlineEdit() {
    if (editorIsSaving()) {
      appMessage.warning("当前订单正在保存，请稍候");
      return;
    }
    editIntent.invalidate();
    editorCancelInlineEdit();
  }
  async function saveInline() {
    if (editorIsSaving()) return;
    editIntent.invalidate();
    editorCancelPendingOpen();
    await editorSaveInline();
  }
  async function withActionDetail<T>(
    account: Account,
    request: number,
    dependencies: Promise<T>,
    onReady: (detail: AccountExecutionDetail, dependencies: T) => void,
    options?: { fresh?: boolean },
  ) {
    const isActive = () => actionRequest.isCurrent(request);
    let [result, values] = await Promise.all([loadActionExecution(account, isActive, options), dependencies]);
    while (result && isActive() && !result.isCurrent()) result = await loadActionExecution(account, isActive, options);
    if (isActive() && result?.isCurrent()) onReady(result.detail, values);
  }
  const { voidTarget, voidPools, voidForm, voidError, voiding, openVoid, closeVoid, submitVoid } = useInventoryCancellation({
    actionRequest, removeFromInventory, load, setError, withActionDetail,
  });
  async function openCashflow(account: Account) {
    const request = actionRequest.start();
    const orderId = account.source_order_id;
    if (orderId == null) {
      appMessage.warning("当前账号没有绑定来源订单，无法登记资金收支");
      return;
    }
    try {
      await withActionDetail(account, request, Promise.all([poolsApi.list({ activeOnly: true }), employeesApi.list()]), (detail, [poolList, employeeList]) => {
        const sourceOrder = detail.orders.find((order) => order.order_id === orderId);
        if (!sourceOrder) {
          appMessage.warning("当前账号没有可关联的业务订单");
          return;
        }
        setCashflowPools(activePoolList(poolList));
        setCashflowUsers(activeEmployeeList(employeeList));
        setCashflowTarget({
          account,
          orderId: sourceOrder.order_id,
          orderNo: sourceOrder.order_no,
        });
      });
    } catch (cause) {
      if (actionRequest.isCurrent(request)) setError(normalizeError(cause));
    }
  }
  function closeCashflow() {
    actionRequest.invalidate();
    setCashflowTarget(null);
  }
  async function openPlatformOffsale(account: Account) {
    const request = actionRequest.start();
    if (account.source_order_id == null) {
      appMessage.warning("当前账号没有绑定来源订单，无法下架寄售记录");
      return;
    }
    try {
      await withActionDetail(account, request, Promise.resolve(), (detail) => {
        const records = consignmentListings(detail.orders);
        if (!records.length && account.inventory_type !== "CONSIGNMENT") {
          appMessage.warning("当前账号没有仍在平台上的寄售记录");
          return;
        }
        setPlatformOffsaleTarget({ account, records });
      });
    } catch (cause) {
      if (actionRequest.isCurrent(request)) setError(normalizeError(cause));
    }
  }
  function handleInventoryAction(key: InventoryActionKey, row: Account) {
    if (key === "void") {
      void track("取消交易", openVoid)(row);
      return;
    }
    if (key === "description") {
      openProfile(row, "description");
      return;
    }
    if (key === "images") void track("账号图片", openProfile)(row, "images");
  }
  async function handleExpand(expanded: boolean, row: InventoryOrderRow) {
    if (editorIsSaving()) {
      appMessage.warning("当前订单正在保存，请稍候");
      return;
    }
    actionRequest.invalidate();
    editIntent.invalidate();
    editorCancelPendingOpen();
    // 手风琴：一次只展开一行。展开详情严格按订单 ID 请求；账号仅用于资料编辑和动作适配。
    if (!expanded && inlineEditId === row.account.id) cancelInlineEdit();
    expandTo(expanded ? [inventoryRowKey(row.id, row.account.id)] : []);
    if (expanded) await loadOrderExecution(row.id, row.account.id);
  }
  function openPartyCard(party: OrderPartyLink) {
    onNavigate?.(partyDetailPath(party.entityType, party.id, mobile).slice(1));
  }

  return {
    saleTarget,
    setSaleTarget,
    consignmentTarget,
    setConsignmentTarget,
    rebateTarget,
    setRebateTarget,
    cashflowTarget,
    closeCashflow,
    cashflowPools,
    cashflowUsers,
    profileTarget,
    setProfileTarget,
    voidTarget,
    voidError,
    closeVoid,
    voidPools,
    voidForm,
    voiding,
    submitVoid,
    platformOffsaleTarget,
    setPlatformOffsaleTarget,
    openProfile,
    feedback,
    openEditor: track("编辑库存", openEditor),
    cancelInlineEdit,
    saveInline,
    openVoid,
    openPlatformOffsale: track("平台下架", openPlatformOffsale),
    handleInventoryAction,
    handleExpand,
    openPartyCard,
    openCashflow: track("资金收支", openCashflow),
    invalidatePendingActions: actionRequest.invalidate,
  };
}
