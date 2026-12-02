import { Card, Dropdown, Space } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { DataTable, ExportButton, StatRow } from "../../../shared/ui";
import { OrderDetail } from "../../shared/order_detail/OrderDetail";
import { ReferenceDataErrors } from "../../shared/order_detail/editing/ReferenceDataErrors";
import type { InventoryController } from "./useInventoryController";
import { inventoryRowKey } from "./types";
import { InventoryToolbar } from "./InventoryToolbar";
import "../../shared/BusinessLedger.css";

export function InventoryLedger({ list, detail, actions, createAction }: {
  list: InventoryController["list"];
  detail: InventoryController["detail"];
  actions: Pick<InventoryController["actions"], "handleExpand" | "openPartyCard">;
  createAction?: ReactNode;
}) {
  const [viewport] = useState(() => window.matchMedia("(max-width: 640px)"));
  const [mobile, setMobile] = useState(viewport.matches);
  useEffect(() => {
    const sync = () => setMobile(viewport.matches);
    viewport.addEventListener("change", sync);
    sync();
    return () => viewport.removeEventListener("change", sync);
  }, [viewport]);
  const { displayColumns, rows, page, pageSize, setPage, setPageSize, handleExport, exporting } = list;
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
  const stats = (
    <StatRow items={[
      { label: "在库账号", kind: "count", amount: !list.listLoading && list.inventoryStats ? String(list.inventoryStats.account_count) : "—" },
      { label: "在途成本", amount: list.listLoading ? "—" : list.inventoryStats?.in_transit_cost ?? "—" },
      { label: "超7天库存账号", kind: "count", amount: !list.listLoading && list.inventoryStats ? String(list.inventoryStats.over_7d_count) : "—" },
      { label: "超30天库存账号", kind: "count", amount: !list.listLoading && list.inventoryStats ? String(list.inventoryStats.over_30d_count) : "—" },
    ]} />
  );
  return (
    <Card className="glass" title={mobile ? undefined : "库存中心"} extra={mobile ? undefined : createAction}>
      <InventoryToolbar list={list} employees={employees} mobile={mobile} exportAction={exportAction} />
      {!mobile && stats}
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
          expandedRowRender: (row) => (<>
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
            />
          </>),
          expandRowByClick: true,
          onExpand: (expanded, row) => void handleExpand(expanded, row),
        }}
        emptyText={list.listError ? "库存数据不可用，请点击重新加载" : "暂无账号"}
        pagination={list.listError ? false : undefined}
        onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
      />
      {mobile && <div className="inventory-mobile-footer">
        <Space wrap>{createAction}{exportAction}</Space>
        <details>
          <summary>库存统计</summary>
          {stats}
        </details>
      </div>}
    </Card>
  );
}
