import { MobileInventoryLedger } from "@h5/business/inventory/InventoryPanel/MobileInventoryLedger";
import { Button, Card, Dropdown } from "antd";
import { useState, type ReactNode } from "react";
import { DataTable, ExportButton, StatRow } from "../../../shared/ui";
import { OrderDetail } from "../../shared/order_detail/OrderDetail";
import { ReferenceDataErrors } from "../../shared/order_detail/editing/ReferenceDataErrors";
import type { InventoryController } from "./useInventoryController";
import { inventoryRowKey, type InventoryOrderRow } from "./types";
import { InventoryToolbar } from "./InventoryToolbar";
import "../../shared/BusinessLedger.css";

export function InventoryLedger({ list, detail, actions, createAction }: {
  list: InventoryController["list"];
  detail: InventoryController["detail"];
  actions: Pick<InventoryController["actions"], "handleExpand" | "openPartyCard">;
  createAction?: ReactNode;
}) {
  const { mobile, displayColumns, rows, page, pageSize, setPage, setPageSize, handleExport, exporting } = list;
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  function filterAge(days?: number) {
    list.setAgeGtDays(days); list.setPage(1);
  }
  function clearQuery() {
    setFiltersExpanded(false);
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

  const exportAction = (
    <Dropdown
      disabled={exporting}
      trigger={["click"]}
      menu={{
        items: [{ key: "visible", label: "导出页面可见列" }, { key: "xlsx", label: "导出库存与逐行明细（工作簿）" }, { key: "full", label: "导出完整明细" }],
        onClick: ({ key }) => void handleExport(key === "visible" ? "visible" : key === "xlsx" ? "xlsx" : "full"),
      }}
    >
      <ExportButton permission="report.export" aria-label="导出" loading={exporting} />
    </Dropdown>
  );
  const stats = (<>
    {(list.activeFilterCount > 0 || list.keyword.trim()) && <div className="inventory-filter-summary">
      <span role="status">当前筛选结果{list.ageGtDays ? ` · 超过 ${list.ageGtDays} 天` : ""}</span>
      {list.nonzeroTransitCost && <Button size="small" onClick={() => { list.setNonzeroTransitCost(false); list.setPage(1); }}>清除在途成本筛选</Button>}
    </div>}
    <StatRow items={[
      { label: "在库账号", kind: "count", amount: !list.listLoading && list.inventoryStats ? String(list.inventoryStats.account_count) : "—", onClick: !list.listLoading && list.inventoryStats ? () => filterAge() : undefined },
      { label: "在途成本", amount: list.listLoading ? "—" : list.inventoryStats?.in_transit_cost ?? "—", onClick: !list.listLoading && list.inventoryStats ? () => { list.setNonzeroTransitCost(true); list.setPage(1); } : undefined },
      { label: "超7天库存账号", kind: "count", amount: !list.listLoading && list.inventoryStats ? String(list.inventoryStats.over_7d_count) : "—", onClick: !list.listLoading && list.inventoryStats ? () => filterAge(7) : undefined },
      { label: "超30天库存账号", kind: "count", amount: !list.listLoading && list.inventoryStats ? String(list.inventoryStats.over_30d_count) : "—", onClick: !list.listLoading && list.inventoryStats ? () => filterAge(30) : undefined },
    ]} />
  </>);
  let emptyText: ReactNode = "暂无账号";
  if (list.listError) {
    emptyText = "库存数据不可用，请点击重新加载";
  } else if (mobile && !list.listLoading && list.inventoryStats && list.totalCount === 0 && (list.activeFilterCount > 0 || list.keyword.trim())) {
    emptyText = (
      <div className="inventory-query-empty">
        <span role="status">没有符合条件的库存</span>
        <Button type="link" onClick={clearQuery}>清空查询条件</Button>
      </div>
    );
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
      employees={employees}
      operatorUsername={operatorUsername}
      extraForm={invEditExtraForm}
      onSave={saveInline}
      onCancel={cancelInlineEdit}
      saving={savingAccount}
      mobileEditFooter={mobile}
    />
  </>);
  const toolbar = (
    <InventoryToolbar list={list} employees={employees} mobile={mobile} exportAction={exportAction}
      expanded={filtersExpanded} onToggle={() => setFiltersExpanded((open) => !open)} />
  );
  if (mobile) return (<>
    <MobileInventoryLedger list={list} detail={detail} toolbar={toolbar} stats={stats} emptyText={emptyText} createAction={createAction}
      renderDetail={renderDetail} onLeaveDetail={(row) => void handleExpand(false, row)} />
  </>);
  return (
    <Card className="glass" title="库存中心" extra={createAction}>
      {toolbar}
      {stats}
      <DataTable
        className="ui-datatable--expandable inventory-table"
        columns={displayColumns}
        rows={rows}
        loading={list.listLoading}
        rowKey={(row) => inventoryRowKey(row.id, row.account.id)}
        page={page}
        pageSize={pageSize}
        total={list.totalCount}
        controlledPaging
        expandable={{
          expandedRowKeys: expandedOrderIds,
          expandedRowRender: renderDetail,
          expandRowByClick: true,
          onExpand: (expanded, row) => void handleExpand(expanded, row),
        }}
        emptyText={emptyText}
        pagination={list.listError ? false : undefined}
        onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
      />
    </Card>
  );
}
