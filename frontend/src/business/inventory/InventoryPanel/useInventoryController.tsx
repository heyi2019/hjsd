import { useEffect } from "react";
import { useOrderEditorFocus } from "../../shared/order_detail/editing/useOrderEditorFocus";
import { useSession } from "../../../shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { type BusinessCenterEntryTab } from "../../businessCenter";
import { useOrderDetailEditor } from "../../shared/order_detail/editing/use-order-detail-editor";
import { useInventoryList } from "./useInventoryList";
import { useExecutionCache } from "./useExecutionCache";
import { useInventoryActions } from "./useInventoryActions";
import { useInventoryColumns } from "./useInventoryColumns";

export function useInventoryController({ refreshKey = 0, active = true, initialAgeGtDays, initialKeyword, onNavigate }: { refreshKey?: number; active?: boolean; initialAgeGtDays?: number; initialKeyword?: string; onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void }) {
  const { username, can } = useSession();
  const mobile = useH5Viewport();

  const { markLocallyRemoved, ...list } = useInventoryList({
    active, refreshKey, initialAgeGtDays, initialKeyword,
  });
  const { load, setError, setRows, listLoading } = list;
  const {
    loadExecution, loadActionExecution, loadEditorExecution, removeFromInventory,
    expandTo, applySavedDetail, clearAccountDetails, ...detailCache
  } = useExecutionCache({ setRows, setError, markLocallyRemoved });
  const { executionDetails, expandedOrderIds, loadOrderExecution } = detailCache;

  // 保存后同步详情和列表。刷新失败时不能继续显示写入前的缓存。
  const {
    ensureEmployees, openEditor: editorOpenEditor, cancelInlineEdit: editorCancelInlineEdit,
    cancelPendingOpen: editorCancelPendingOpen, isSaving: editorIsSaving,
    saveInline: editorSaveInline, ...editor
  } = useOrderDetailEditor({
    getExecutionDetail: (accountId) => executionDetails[accountId],
    onSaved: (accountId, detail) => {
      applySavedDetail(accountId, detail);
      void load();
    },
    onRefreshFailed: (accountId, orderId) => {
      clearAccountDetails(accountId, orderId);
      void load();
    },
  });
  useEffect(() => {
    if (active && ["order.create", "report.read", "order.event.post", "finance.order.event.post", "inventory.sale"].some(code => can(code))) void ensureEmployees();
  }, [active]);

  const { editingAccount, inlineEditId, savingAccount } = editor;
  const actions = useInventoryActions({
    active, prepareEditor: editor.prepareEditor, load, setError, loadOrderExecution, loadActionExecution, loadEditorExecution,
    removeFromInventory, expandTo, editorOpenEditor, editorCancelInlineEdit,
    editorCancelPendingOpen, editorIsSaving, editorSaveInline, inlineEditId, onNavigate,
  });
  const {
    openEditor, cancelInlineEdit, saveInline, openCashflow, openPlatformOffsale,
    handleInventoryAction, invalidatePendingActions,
  } = actions;

  const expandedKey = String(expandedOrderIds[0] ?? "");
  const { triggerId, detailTriggerId, editorRegion, openFromRow, openFromDetail } = useOrderEditorFocus(
    mobile, inlineEditId != null && expandedKey.endsWith(`:${inlineEditId}`) ? expandedKey : null,
    savingAccount || listLoading, openEditor,
  );
  const displayColumns = useInventoryColumns({
    editTriggerId: triggerId,
    mobile, editingAccount, executionDetails, loadExecution,
    setSaleTarget: (value) => { invalidatePendingActions(); actions.setSaleTarget(value); },
    setConsignmentTarget: (value) => { invalidatePendingActions(); actions.setConsignmentTarget(value); },
    setRebateTarget: (value) => { invalidatePendingActions(); actions.setRebateTarget(value); },
    openCashflow, openPlatformOffsale, openEditor: openFromRow, handleInventoryAction,
  });

  return {
    feedback: actions.feedback,
    list: {
      ...list, mobile, displayColumns,
      clearQuery: () => {
        list.clearQuery();
        if (initialAgeGtDays !== undefined) onNavigate?.("business", "inventory");
      },
    },
    detail: {
      ...detailCache, ...editor, editorRegion, detailTriggerId, cancelInlineEdit, saveInline, operatorUsername: username,
    },
    actions: {
      cashflowPools: actions.cashflowPools, cashflowUsers: actions.cashflowUsers,
      cashflowTarget: actions.cashflowTarget, closeCashflow: actions.closeCashflow,
      consignmentTarget: actions.consignmentTarget, setConsignmentTarget: actions.setConsignmentTarget,
      platformOffsaleTarget: actions.platformOffsaleTarget, setPlatformOffsaleTarget: actions.setPlatformOffsaleTarget,
      profileTarget: actions.profileTarget, setProfileTarget: actions.setProfileTarget,
      rebateTarget: actions.rebateTarget, setRebateTarget: actions.setRebateTarget,
      saleTarget: actions.saleTarget, setSaleTarget: actions.setSaleTarget,
      closeVoid: actions.closeVoid, submitVoid: actions.submitVoid, voidForm: actions.voidForm,
      voidPools: actions.voidPools, voidTarget: actions.voidTarget, voidError: actions.voidError,
      voiding: actions.voiding, handleExpand: actions.handleExpand, openPartyCard: actions.openPartyCard,
      openEditor: openFromDetail, removeFromInventory,
    },
  };
}

export type InventoryController = ReturnType<typeof useInventoryController>;
