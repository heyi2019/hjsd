import { SearchInput } from "../../../shared/ui/SearchInput";
import { TimeOrderControl } from "../../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../../shared/ui/ToolbarSelect";
import { QuestionCircleOutlined } from "@ant-design/icons";
import { Card, Dropdown, Segmented, Space, Tooltip } from "antd";
import { DataTable, ExportButton, StatRow } from "../../../shared/ui";
import { OrderDetail } from "../../shared/order_detail/OrderDetail";
import { BusinessDateRangeFilter } from "../../shared/BusinessDateRangeFilter";
import { ReferenceDataErrors } from "../../shared/order_detail/editing/ReferenceDataErrors";
import type { InventoryController } from "./useInventoryController";
import { ToolbarMultiSelect } from "../../../shared/ui/ToolbarMultiSelect";
import type { ReactNode } from "react";
import { indexEmployeeNames } from "../../shared/employee-names";
import "../../shared/BusinessLedger.css";

type InventoryLedgerController = Pick<InventoryController,
  "addOperationDraft"
  | "ageGtDays"
  | "businessMode"
  | "businessOptions"
  | "cancelInlineEdit"
  | "countInventoryRows"
  | "dateRange"
  | "displayColumns"
  | "editingAccount"
  | "employeeError"
  | "employees"
  | "eventDrafts"
  | "expandedOrderIds"
  | "exporting"
  | "financeDrafts"
  | "gameTypeFilter"
  | "gameTypeOptions"
  | "handleExpand"
  | "handleExport"
  | "inlineEditId"
  | "invEditExtraForm"
  | "inventoryOperatorIds"
  | "inventoryStats"
  | "inventoryType"
  | "inventoryTypeOptions"
  | "keyword"
  | "listError"
  | "listLoading"
  | "openPartyCard"
  | "operationDrafts"
  | "operatorUsername"
  | "orderDrafts"
  | "orderExecutionDetails"
  | "orderExecutionLoading"
  | "page"
  | "pageSize"
  | "poolError"
  | "pools"
  | "removeOperationDraft"
  | "retryEmployees"
  | "retryPools"
  | "rows"
  | "saveInline"
  | "savingAccount"
  | "setAgeGtDays"
  | "setBusinessMode"
  | "setDateRange"
  | "setGameTypeFilter"
  | "setInventoryOperatorIds"
  | "setInventoryType"
  | "setKeyword"
  | "setPage"
  | "setPageSize"
  | "setSortDesc"
  | "sortDesc"
  | "submitSearch"
  | "totalCount"
  | "updateEditingAccount"
  | "updateEventDraft"
  | "updateFinanceDraft"
  | "updateOperationDraft"
  | "updateOrderDraft"
  | "updatePartyDraft"
>;

export function InventoryLedger({ controller, createAction }: { controller: InventoryLedgerController; createAction?: ReactNode }) {
  const {
    businessMode,
    businessOptions,
    displayColumns,
    countInventoryRows,
    dateRange,
    orderExecutionDetails,
    orderExecutionLoading,
    expandedOrderIds,
    gameTypeFilter,
    gameTypeOptions,
    handleExpand,
    handleExport,
    inventoryType,
    inventoryTypeOptions,
    inventoryOperatorIds,
    ageGtDays,
    inlineEditId,
    invEditExtraForm,
    keyword,
    rows,
    page,
    pageSize,
    savingAccount,
    setDateRange,
    setBusinessMode,
    setGameTypeFilter,
    setInventoryType,
    setInventoryOperatorIds,
    setAgeGtDays,
    setPage,
    setPageSize,
    setSortDesc,
    sortDesc,
    exporting,
    editingAccount,
    eventDrafts,
    operationDrafts,
    financeDrafts,
    employees,
    pools,
    operatorUsername,
    updateEventDraft,
    updateOperationDraft,
    addOperationDraft,
    removeOperationDraft,
    updateFinanceDraft,
    updateEditingAccount,
    orderDrafts,
    updateOrderDraft,
    updatePartyDraft,
    saveInline,
    cancelInlineEdit,
    openPartyCard,
  } = controller;

  const employeeNames = indexEmployeeNames(employees);

  return (
    <Card className="glass" title="库存中心" extra={createAction}>
      <Space wrap className="ui-filter-bar ui-filter-bar--spaced business-ledger-filters">
        <SearchInput
          allowClear
          searchButtonLabel="搜索库存账号"
          onSearch={(_value, _event, info) => { if (info?.source !== "clear") controller.submitSearch(); }}
          value={keyword}
          placeholder="搜索账号 / 产品 / 游戏类型 / 区服 / 成本"
          aria-label="搜索库存账号"
          className="ui-ledger-search ui-filter-search"
          onChange={(event) => { controller.setKeyword(event.target.value); setPage(1); }}
        />
        <BusinessDateRangeFilter
          label="库存日期区间"
          value={dateRange}
          onChange={(value) => {
            setDateRange(value);
            setPage(1);
          }}
        />
        <ToolbarSelect
          aria-label="游戏类型筛选"

          value={gameTypeFilter ?? "all"}
          options={[{ value: "all", label: "全部游戏类型" }, ...gameTypeOptions]}
          onChange={(value) => { setGameTypeFilter(value === "all" ? undefined : value); setPage(1); }}
        />
        <ToolbarMultiSelect
          allowClear
          aria-label="入库负责人筛选"
          selectedLabels={inventoryOperatorIds.map((id) => employeeNames.get(id) ?? String(id))}
          placeholder="入库负责人"
          value={inventoryOperatorIds}
          options={employees.filter((employee) => employee.is_active).map((employee) => ({ value: employee.id, label: employee.display_name }))}
          onChange={(values) => { setInventoryOperatorIds((values as number[]).map(Number)); setPage(1); }}
        />
        <ToolbarSelect
          aria-label="库存库龄筛选"

          value={ageGtDays ?? "all"}
          options={[{ value: "all", label: "全部库龄" }, { value: 7, label: "超过 7 天" }, { value: 30, label: "超过 30 天" }]}
          onChange={(value) => { setAgeGtDays(value === "all" ? undefined : Number(value)); setPage(1); }}
        />
        <Segmented
          aria-label="库存类型筛选"
          value={inventoryType ?? "all"}
          options={[
            { value: "all", label: `全部 ${controller.listLoading || controller.listError ? "—" : countInventoryRows()}` },
            ...(inventoryTypeOptions ?? []).map((item) => ({ value: item.value, label: `${item.label} ${controller.listLoading || controller.listError ? "—" : countInventoryRows(item.value)}` })),
          ]}
          onChange={(value) => { setInventoryType(value === "all" ? undefined : String(value)); setPage(1); }}
        />
        <Tooltip title="分类数量不受关键词和日期筛选影响，仍受其他筛选和数据权限影响。">
          <QuestionCircleOutlined aria-label="库存类型数量说明" tabIndex={0} />
        </Tooltip>
        <Segmented
          aria-label="库存业务模式筛选"
          value={businessMode ?? "all"}
          options={[{ value: "all", label: "全部模式" }, ...(businessOptions ?? []).map((item) => ({ value: item.value, label: item.label }))]}
          onChange={(value) => { setBusinessMode(value === "all" ? undefined : String(value)); setPage(1); }}
        />
        <TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />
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
      </Space>
      <StatRow items={[
        { label: "在库账号", kind: "count", amount: !controller.listLoading && controller.inventoryStats ? String(controller.inventoryStats.account_count) : "—" },
        { label: "占用成本合计", amount: controller.listLoading ? "—" : controller.inventoryStats?.occupied_cost ?? "—" },
        { label: "超7天库存账号", kind: "count", amount: !controller.listLoading && controller.inventoryStats ? String(controller.inventoryStats.over_7d_count) : "—" },
        { label: "超30天库存账号", kind: "count", amount: !controller.listLoading && controller.inventoryStats ? String(controller.inventoryStats.over_30d_count) : "—" },
      ]} />
      <DataTable
        className="ui-datatable--expandable inventory-table"
        columns={displayColumns}
        rows={rows}
        loading={controller.listLoading}
        rowKey={(row) => `${row.id}:${row.account.id}`}
        page={page}
        pageSize={pageSize}
        total={controller.totalCount}
        controlledPaging
        expandable={{
          expandedRowKeys: expandedOrderIds,
          expandedRowRender: (row) => (<>
            {inlineEditId === row.account.id ? <ReferenceDataErrors employeeError={controller.employeeError} poolError={controller.poolError} retryEmployees={controller.retryEmployees} retryPools={controller.retryPools} /> : null}
            <OrderDetail
              row={row.account}
              detail={orderExecutionDetails[row.id]}
              contextOrderId={row.id}
              loading={Boolean(orderExecutionLoading[row.id])}
              onPartyClick={openPartyCard}
              editing={inlineEditId === row.account.id ? editingAccount : undefined}
              eventDrafts={eventDrafts}
              operationDrafts={operationDrafts}
              onEventEdit={updateEventDraft}
              onOperationEdit={updateOperationDraft}
              onAddOperationRow={addOperationDraft}
              onRemoveOperationRow={removeOperationDraft}
              financeDrafts={financeDrafts}
              onFinanceEdit={updateFinanceDraft}
              onProfileChange={updateEditingAccount}
              orderDrafts={orderDrafts}
              onOrderEdit={updateOrderDraft}
              onOrderExtraChange={updateOrderDraft && ((orderId, key, value) => updateOrderDraft(orderId, { form_extra: { [key]: value } }))}
              onPartyEdit={updatePartyDraft}
              employees={employees}
              pools={pools}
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
        emptyText={controller.listError ? "库存数据不可用，请点击重新加载" : "暂无账号"}
        pagination={controller.listError ? false : undefined}
        onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
      />
    </Card>
  );
}
