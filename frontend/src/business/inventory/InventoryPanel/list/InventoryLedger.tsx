import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { useSession } from "@/shared/state/session";
import { isEditableAccountType } from "@/business/shared/inventory/inventory-logic";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { H5InventoryLedger } from "@h5/business/inventory/InventoryPanel/H5InventoryLedger";
import { Dropdown, type TableProps } from "antd";
import { useNavigationHandler } from "@/shared/hooks/useNavigationHandler";
import { memo, useMemo, type ReactNode } from "react";
import { useListFilterExpansion } from "@/shared/ui/toolbar/useListFilterExpansion";
import { DataTable, ExportButton, StatRow, StatusTag } from "@/shared/ui";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import { OrderDetail, preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { ReferenceDataErrors } from "@/business/shared/order_detail/editing/ReferenceDataErrors";
import type { InventoryController } from "../useInventoryController";
import { inventoryRowKey, type InventoryOrderRow } from "../types";
import { InventoryToolbar } from "./InventoryToolbar";
import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";
import { visibleInventoryIdentifiers } from "@/business/shared/inventory/inventoryIdentifiers";
import { DesktopLedger } from "@/business/shared/DesktopLedger";
import { visibleColumnKeys } from "@/shared/lib/lists/listColumns";
import "./InventoryLedger.css";

function rowKey(row: InventoryOrderRow) {
  return inventoryRowKey(row.id, row.account.id);
}

// 按下只准备代码。取消手势、操作列按钮均不触发订单读取。
const prepareInventoryRow: TableProps<InventoryOrderRow>["onRow"] = () => ({
  onPointerDown(event) {
    if (!event.isPrimary || event.button !== 0 || event.currentTarget.classList.contains("ant-table-row-expanded")) return;
    if (event.target instanceof Element && event.target.closest("button:not(.ant-table-row-expand-icon),a,input,[role=button]")) return;
    if (canWarmModules() && navigator.onLine) void preloadLedgerDetail();
  },
});

function InventoryLedgerView({ list, detail, actions, createAction }: {
  list: InventoryController["list"];
  detail: InventoryController["detail"];
  actions: Pick<InventoryController["actions"], "handleExpand" | "openPartyCard" | "openEditor">;
  createAction?: ReactNode;
}) {
  const { mobile, displayColumns, rows, page, pageSize, setPage, setPageSize, handleExport, exporting } = list;
  const { can } = useSession();
  const canReadOrder = can("order.read");
  const visibleColumns = mobile ? undefined : visibleColumnKeys(displayColumns);
  const { expanded, onToggle, collapse } = useListFilterExpansion();
  function filterAge(days?: number) {
    list.setAgeGtDays(days); list.setPage(1);
  }
  function clearQuery() {
    collapse();
    list.clearQuery();
  }
  const {
    orderExecutionDetails,
    orderExecutionLoading,
    expandedOrderIds,
    inlineEditId,
    invEditExtraForm,
    savingAccount,
    editingAccount,
    eventDrafts,
    operationDrafts,
    employees,
    operatorUsername,
    updateEventDraft,
    updateOperationDraft,
    addOperationDraft,
    removeOperationDraft,
    updateEditingAccount,
    orderDrafts,
    updateOrderDraft,
    partyDrafts,
    updatePartyDraft,
    saveInline,
    cancelInlineEdit,
  } = detail;
  const {
    handleExpand,
    openPartyCard,
  } = actions;

  const onPageChange = useNavigationHandler((nextPage: number, nextSize: number) => {
    setPage(nextPage);
    setPageSize(nextSize);
  });
  const onExpand = useNavigationHandler((expanded: boolean, row: InventoryOrderRow) => void handleExpand(expanded, row));
  // 收起时没有详情需要绘制。复用配置，让保留的列表切回时跳过表格重绘。
  const collapsed = useMemo(() => ({
    expandedRowKeys: [],
    expandedRowRender: () => null,
    expandRowByClick: true,
    onExpand,
  }), [onExpand]);

  const exportAction = (
    <Dropdown
      disabled={exporting}
      trigger={["click"]}
      menu={{
        items: [{ key: "visible", label: "导出页面可见列" }, { key: "xlsx", label: "导出库存与逐行明细（工作簿）" }, { key: "full", label: "导出完整明细" }],
        onClick: ({ key }) => void handleExport(key === "visible" ? "visible" : key === "xlsx" ? "xlsx" : "full"),
      }}
    >
      <ExportButton permission="inventory.export" aria-label="导出" loading={exporting} />
    </Dropdown>
  );
  const filterSummary = (list.activeFilterCount > 0 || list.keyword.trim()) && (
    <div className="inventory-filter-summary">
      <span role="status">当前筛选结果{list.ageGtDays ? ` · 超过 ${list.ageGtDays} 天` : ""}</span>
      {!!list.ageGtDays && <LocalActionButton size="small" onResetFilter={() => filterAge()}>清除库龄筛选</LocalActionButton>}
      {list.nonzeroTransitCost && <LocalActionButton size="small" onResetFilter={() => { list.setNonzeroTransitCost(false); list.setPage(1); }}>清除在途成本筛选</LocalActionButton>}
      {list.totalCount > 0 && list.activeFilterCount + Number(!!list.keyword.trim()) > 1 &&
        <LocalActionButton size="small" onResetFilter={clearQuery}>清空库存筛选</LocalActionButton>}
    </div>
  );
  const summary = list.listLoading || list.listError ? null : list.inventoryStats;
  const stats = (
    <StatRow className={mobile ? undefined : "ledger-metrics inventory-metrics"} items={[
      { label: "在库账号", kind: "count", amount: summary?.account_count ?? "—",
        icon: <InventoryMetricArt kind="stock" /> },
      { label: "在途成本", kind: summary?.in_transit_cost != null ? "money" : "count", amount: summary?.in_transit_cost ?? "—",
        icon: <InventoryMetricArt kind="cost" />,
        onClick: summary ? () => { list.setNonzeroTransitCost(true); list.setPage(1); } : undefined },
      { label: "超7天库存账号", kind: "count", amount: summary?.over_7d_count ?? "—",
        icon: <InventoryMetricArt kind="aging" />, onClick: summary ? () => filterAge(7) : undefined },
      { label: "超30天库存账号", kind: "count", amount: summary?.over_30d_count ?? "—",
        icon: <InventoryMetricArt kind="overdue" />, onClick: summary ? () => filterAge(30) : undefined },
    ]} />
  );
  let emptyText: ReactNode = "暂无账号";
  if (list.listError) {
    emptyText = "库存数据不可用，请点击重新加载";
  } else if (!list.listLoading && list.inventoryStats && list.totalCount === 0 && (list.activeFilterCount > 0 || list.keyword.trim())) {
    emptyText = <FilteredListEmpty subject="库存" shortHint={mobile} clearLabel="清空查询条件" onClear={clearQuery} />;
  }
  const renderDetail = (row: InventoryOrderRow) => (<>
    {inlineEditId === row.account.id ? <ReferenceDataErrors employeeError={detail.employeeError} poolError={detail.poolError} retryEmployees={detail.retryEmployees} retryPools={detail.retryPools} /> : null}
    <OrderDetail
      row={row.account}
      detail={orderExecutionDetails[row.id]}
      contextOrderId={row.id}
      loading={Boolean(orderExecutionLoading[row.id])}
      onCashflowChanged={async () => { detail.refreshExecution(row.account, row.id); await list.load(); }}
      onPartyClick={openPartyCard}
      editing={inlineEditId === row.account.id ? editingAccount : undefined}
      eventDrafts={eventDrafts}
      operationDrafts={operationDrafts}
      onEventEdit={updateEventDraft}
      onOperationEdit={updateOperationDraft}
      onAddOperationRow={addOperationDraft}
      onRemoveOperationRow={removeOperationDraft}
      onProfileChange={updateEditingAccount}
      orderDrafts={orderDrafts}
      onOrderEdit={updateOrderDraft}
      onOrderExtraChange={updateOrderDraft && ((orderId, key, value) => updateOrderDraft(orderId, { form_extra: { [key]: value } }))}
      partyDrafts={partyDrafts}
      onPartyEdit={updatePartyDraft}
      pools={detail.pools}
      employees={employees}
      operatorUsername={operatorUsername}
      extraForm={invEditExtraForm}
      onSave={saveInline}
      onCancel={cancelInlineEdit}
      saving={savingAccount}
      saveError={detail.saveError}
      h5EditFooter={mobile}
      desktopSummary={visibleColumns && {
        identifiers: visibleInventoryIdentifiers(visibleColumns, row.account.stock_no, row.order_no),
        status: visibleColumns.has("status") && <StatusTag status={row.account.status === "WAITING" ? "IN_STOCK" : "OUT_OF_STOCK"} optionSet="INVENTORY_STATUS" />,
        onCollapse: () => void handleExpand(false, row),
        editTriggerId: detail.detailTriggerId(inventoryRowKey(row.id, row.account.id)),
        onEdit: !editingAccount && isEditableAccountType(row.inventory_type) ? () => void actions.openEditor(row.account, row.id) : undefined,
      }}
    />
  </>);
  const toolbar = (
    <InventoryToolbar list={list} employees={employees} mobile={mobile} exportAction={exportAction}
      expanded={expanded} onToggle={onToggle} />
  );
  if (mobile) return (<>
    <H5InventoryLedger canReadOrder={canReadOrder} list={list} detail={detail} toolbar={toolbar} stats={<>{filterSummary}{stats}</>} emptyText={emptyText}
      renderDetail={renderDetail} onLeaveDetail={(row) => void handleExpand(false, row)} />
  </>);
  return (
    <DesktopLedger title="库存列表" className="inventory-list"
      metrics={stats} createAction={createAction}>
      {toolbar}
      {filterSummary}
      <DataTable
        deferInitialHeader
        className="inventory-table"
        onRow={canReadOrder ? prepareInventoryRow : undefined}
        columns={displayColumns}
        rows={rows}
        loadFailed={Boolean(list.listError)}
        loading={list.listLoading}
        rowKey={rowKey}
        page={page}
        pageSize={pageSize}
        total={list.totalCount}
        controlledPaging
        expandable={!canReadOrder ? undefined : !expandedOrderIds.length ? collapsed : {
          expandedRowKeys: expandedOrderIds,
          expandedRowRender: row => inlineEditId === row.account.id
            ? <div ref={detail.editorRegion}>{renderDetail(row)}</div> : renderDetail(row),
          expandRowByClick: true,
          onExpand,
        }}
        emptyText={emptyText}
        pagination={list.listError ? false : undefined}
        onPageChange={onPageChange}
      />
    </DesktopLedger>
  );
}

// 只跳过隐藏的桌面列表，保留外层控制器的请求失效和弹窗处理。
export const InventoryLedger = memo(InventoryLedgerView, (_, next) => !next.list.mobile && !next.list.active);
