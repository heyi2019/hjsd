import { useEffect, useRef } from "react";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { useSession } from "../../../shared/state/session";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { type BusinessCenterEntryTab } from "../../businessCenter";
import { useOrderDetailEditor } from "../../shared/order_detail/editing/use-order-detail-editor";
import { useInventoryList } from "./useInventoryList";
import { useExecutionCache } from "./useExecutionCache";
import { useInventoryActions } from "./useInventoryActions";
import { useInventoryColumns } from "./useInventoryColumns";

export function useInventoryController({ refreshKey = 0, active = true, initialAgeGtDays, initialKeyword, onNavigate }: { refreshKey?: number; active?: boolean; initialAgeGtDays?: number; initialKeyword?: string; onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void }) {
  const { username } = useSession();
  const mobile = useH5Viewport();

  // —— 列表域：加载 / 筛选 / 分页 / 排序 / 统计 / 派生行 / 导出 ——
  const list = useInventoryList({ active, refreshKey, initialAgeGtDays, initialKeyword });
  const {
  rows,
  setRows,
  inventoryStats,
  businessMode,
  setBusinessMode,
  inventoryType,
  setInventoryType,
  inventoryOperatorIds,
  setInventoryOperatorIds,
  ageGtDays,
  setAgeGtDays,
  gameTypeFilter,
  setGameTypeFilter,
  keyword,
  setKeyword,
  dateRange,
  setDateRange,
  sortDesc,
  setSortDesc,
  page,
  setPage,
  pageSize,
  setPageSize,
  error,
  setError,
  listLoading,
  listError,
  businessOptions,
  inventoryTypeOptions,
  gameTypeOptions,
  load,
  countInventoryRows,
  totalCount,
  handleExport,
  exporting,
  markLocallyRemoved,
  } = list;

  // —— 详情缓存域：明细缓存 + 展开滚动记忆 ——
  const cache = useExecutionCache({ setRows, setError, markLocallyRemoved });
  const {
  expandedOrderIds,
  loadExecution,
  loadOrderExecution,
  loadActionExecution,
  loadEditorExecution,
  executionDetails,
  setExecutionDetails,
  executionLoading,
  orderExecutionDetails,
  orderExecutionLoading,
  dropExecutionCache,
  applySavedDetail,
  clearAccountDetails,
  removeFromInventory,
  refreshExecution,
  expandTo,
  } = cache;

  // —— 订单详情内联编辑状态机（onSaved 回写详情缓存与列表行）——
  const orderDetailEditor = useOrderDetailEditor({
    getExecutionDetail: (accountId) => executionDetails[accountId],
    onSaved: (accountId, detail) => {
      applySavedDetail(accountId, detail);
      void load();
    },
    onRefreshFailed: (accountId, orderId) => {
      clearAccountDetails(accountId, orderId);
      setDetailTarget(null);
      void load();
    },
  });
  useEffect(() => {
    if (active) void orderDetailEditor.ensureEmployees();
  }, [active]);
  const {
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
    invEditExtraForm,
    savingAccount,
  } = orderDetailEditor;
  // —— 业务动作域：open* / submit* / 取消下架 / 运营动作 ——
  const actions = useInventoryActions({
    load, setError,
    loadExecution, loadOrderExecution, loadActionExecution, loadEditorExecution, removeFromInventory,
    expandTo,
    editorOpenEditor: orderDetailEditor.openEditor,
    editorCancelInlineEdit: orderDetailEditor.cancelInlineEdit,
    editorCancelPendingOpen: orderDetailEditor.cancelPendingOpen,
    editorIsSaving: orderDetailEditor.isSaving,
    editorSaveInline: orderDetailEditor.saveInline,
    inlineEditId,
    onNavigate,
  });
  const {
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
  detailTarget,
  setDetailTarget,
  voidTarget,
  voidError,
  closeVoid,
  voidPools,
  voidForm,
  voiding,
  submitVoid,
  platformOffsaleTarget,
  setPlatformOffsaleTarget,
  openEditor,
  cancelInlineEdit,
  saveInline,
  openPlatformOffsale,
  handleInventoryAction,
  handleExpand,
  openPartyCard,
  openCashflow,
  } = actions;

  // —— 台账列定义域：15 列 + 移动端列编排（回调依赖注入）——
  const editorRegion = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile,
    editingAccount && expandedOrderIds.length ? String(expandedOrderIds[0]) : null,
    savingAccount || listLoading, editorRegion);
  const displayColumns = useInventoryColumns({
    editTriggerId: triggerId,
    mobile, editingAccount, executionDetails, loadExecution,
    setSaleTarget: (value) => { actions.invalidatePendingActions(); setSaleTarget(value); },
    setConsignmentTarget: (value) => { actions.invalidatePendingActions(); setConsignmentTarget(value); },
    setRebateTarget: (value) => { actions.invalidatePendingActions(); setRebateTarget(value); },
    openCashflow, openPlatformOffsale, openEditor, handleInventoryAction,
  });

  return {
    list: {
      businessMode,
      businessOptions,
      mobile,
      displayColumns,
      countInventoryRows,
      dateRange,
      error,
      exporting,
      gameTypeFilter,
      gameTypeOptions,
      handleExport,
      inventoryStats,
      inventoryType,
      inventoryTypeOptions,
      inventoryOperatorIds,
      ageGtDays,
      nonzeroTransitCost: list.nonzeroTransitCost,
      setNonzeroTransitCost: list.setNonzeroTransitCost,
      keyword,
      load,
      totalCount,
      listLoading,
      listError,
      page,
      pageSize,
      rows,
      setBusinessMode,
      setDateRange,
      setError,
      setGameTypeFilter,
      setInventoryType,
      setInventoryOperatorIds,
      setAgeGtDays,
      setKeyword,
      submitSearch: list.submitSearch,
      activeFilterCount: list.activeFilterCount,
      clearQuery: () => {
        list.clearQuery();
        if (initialAgeGtDays !== undefined) onNavigate?.("business", "inventory");
      },
      setPage,
      setPageSize,
      setRows,
      setSortDesc,
      sortDesc,
    },
    detail: {
      editorRegion,
      cancelInlineEdit,
      dropExecutionCache,
      editingAccount,
      employees,
      pools,
      employeeError: orderDetailEditor.employeeError,
      poolError: orderDetailEditor.poolError,
      retryEmployees: orderDetailEditor.retryEmployees,
      retryPools: orderDetailEditor.retryPools,
      eventDrafts,
      operationDrafts,
      executionDetails,
      executionLoading,
      orderExecutionDetails,
      orderExecutionLoading,
      loadOrderExecution,
      operatorUsername: username,
      expandedOrderIds,
      inlineEditId,
      invEditExtraForm,
      refreshExecution,
      saveInline,
      savingAccount,
      saveError: orderDetailEditor.saveError,
      setExecutionDetails,
      updateEventDraft,
      updateOperationDraft,
      addOperationDraft,
      removeOperationDraft,
      updateEditingAccount,
      orderDrafts,
      updateOrderDraft,
      partyDrafts,
      updatePartyDraft,
    },
    actions: {
      cashflowPools,
      cashflowUsers,
      cashflowTarget,
      consignmentTarget,
      detailTarget,
      handleExpand,
      openEditor,
      openPartyCard,
      platformOffsaleTarget,
      profileTarget,
      rebateTarget,
      removeFromInventory,
      saleTarget,
      closeCashflow,
      setConsignmentTarget,
      setPlatformOffsaleTarget,
      setProfileTarget,
      setRebateTarget,
      setSaleTarget,
      closeVoid,
      submitVoid,
      voidForm,
      voidPools,
      voidTarget,
      voidError,
      voiding,
    },
  };
}

export type InventoryController = ReturnType<typeof useInventoryController>;
