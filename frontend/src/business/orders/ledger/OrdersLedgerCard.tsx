import { ListFilterTag } from "@/shared/ui/filters/ListFilterTag";
import { ListFilterResetButton } from "@/shared/ui/filters/ListFilterResetButton";
import { DesktopToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { DesktopLedger } from "../../shared/DesktopLedger";
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";
import { ListKeywordFilters } from "@/shared/ui/filters/ListKeywordFilters";
import { useState, type ReactNode } from "react";
import { lazyForm } from "@/shared/ui/LazyForm";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { Dropdown, Segmented, Space } from "antd";
import { SearchInput } from "@/shared/ui/filters/SearchInput";
import { TimeOrderControl } from "../../../shared/ui/TimeOrderControl";
import { ToolbarMultiSelect } from "../../../shared/ui/toolbar/ToolbarMultiSelect";
import { ToolbarSelect } from "../../../shared/ui/toolbar/ToolbarSelect";
import { ExportButton, StatRow } from "../../../shared/ui";
import { ORDER_STATUS_LABEL } from "../../../shared/lib/labels";
import type { EmployeeOption } from "../../../shared/api/types/org";
import { BusinessPeriodPicker } from "../../../shared/ui/BusinessPeriodPicker";
import { indexEmployeeNames } from "../../../shared/lib/operatorDisplay";
import { ALLOCATION_STATUS_LABEL } from "../helpers";
import type { BusinessFilterKey, BusinessModeFilterKey } from "../helpers";
import type { useLedgerList } from "./query/useLedgerList";

const LedgerExportTemplate = lazyForm(() => import("./exporting/LedgerExportTemplate").then(module => module.LedgerExportTemplate));

type LedgerFilters = Pick<ReturnType<typeof useLedgerList>,
  | "allocationStatus" | "setAllocationStatus"
  | "businessModeFilter" | "dateRange" | "singleDateLabel" | "exportLedger" | "exportLedgerXlsx"
  | "gameTypeFilter" | "gameTypeOptions" | "inventoryOperatorIds" | "inventoryStatusFilter"
  | "inventoryStatusOptions" | "keyword" | "ledgerExporting" | "ledgerSortDesc"
  | "ledgerSummary" | "mineOrders" | "myOperator" | "orderBusinessModeOptions" | "orderBusinessOptions"
  | "orderStatusFilter" | "orderTypeFilter" | "saleOperatorIds" | "setBusinessModeFilter"
  | "setDateRange" | "setGameTypeFilter" | "setInventoryOperatorIds" | "setInventoryStatusFilter"
  | "setKeyword" | "setLedgerSortDesc" | "setMineOrders" | "setOrderStatusFilter"
  | "setOrderTypeFilter" | "setPage" | "setSaleOperatorIds" | "submitSearch"
  | "summaryError" | "summaryLoading" | "pageTotal" | "loading" | "loadError"
>;

export function OrdersLedgerCard({ list, employees, createAction, children, mobile }: {
  mobile: boolean;
  createAction?: ReactNode;
  children: ReactNode;
  list: LedgerFilters;
  employees: EmployeeOption[];
}) {
  const {
    allocationStatus, setAllocationStatus, businessModeFilter, dateRange, singleDateLabel, exportLedger, exportLedgerXlsx, gameTypeFilter, gameTypeOptions,
    inventoryOperatorIds, inventoryStatusFilter, inventoryStatusOptions, keyword, ledgerExporting,
    ledgerSortDesc, ledgerSummary, mineOrders, myOperator, orderBusinessModeOptions, orderBusinessOptions,
    orderStatusFilter, orderTypeFilter, saleOperatorIds, setBusinessModeFilter, setDateRange,
    setGameTypeFilter, setInventoryOperatorIds, setInventoryStatusFilter, setKeyword,
    setLedgerSortDesc, setMineOrders, setOrderStatusFilter, setOrderTypeFilter, setPage,
    setSaleOperatorIds, submitSearch, summaryError, summaryLoading,
  } = list;

  const [templatesOpen, setTemplatesOpen] = useState(false);
  const statValue = (value: number | undefined) => (!ledgerSummary && !summaryError ? "—" : summaryError || typeof value !== "number" || !Number.isFinite(value) ? "不可用" : String(value));
  const typeCount = (key: BusinessFilterKey) => summaryError || !ledgerSummary ? "—" : key === "all"
    ? ledgerSummary.type_total ?? "—"
    : ledgerSummary.type_counts[key] ?? 0;
  const operatorOptions = [
    ...employees.map((employee) => ({ value: employee.id, label: employee.display_name })),
    ...(myOperator && !employees.some((employee) => employee.id === myOperator.id)
      ? [{ value: myOperator.id, label: myOperator.display_name }]
      : []),
  ];
  const operatorNames = indexEmployeeNames(operatorOptions.map((option) => ({ id: option.value, display_name: option.label })));
  const activeFilterCount = [dateRange || singleDateLabel, orderStatusFilter !== "all", gameTypeFilter !== "all",
    allocationStatus !== "all", inventoryStatusFilter !== "all", mineOrders || inventoryOperatorIds.length, !mineOrders && saleOperatorIds.length,
    orderTypeFilter !== "all", businessModeFilter !== "all"].filter(Boolean).length;

  const search = (
    <SearchInput
      searchButtonLabel="执行订单搜索"
      onSearch={() => submitSearch()}
      value={keyword}
      placeholder={mobile ? "搜单号或账号" : "搜索订单号 / 库存编号 / 账号"}
      title="支持搜索订单号、库存编号、账号、对方、备注、买入价或售出价，以及客户和合作方的名称或编号"
      aria-label="搜索订单"
      className="ui-ledger-search"
      onChange={(event) => { setKeyword(event.target.value); setPage(1); }}
    />
  );
  const shortcuts = <ListKeywordFilters scope="LEDGER" value={keyword} onChange={(next) => { setKeyword(next); setPage(1); }} />;
  const criteria = <>
    <BusinessPeriodPicker
      label="订单日期区间"
      value={dateRange}
      onChange={(value) => { setDateRange(value); setPage(1); }}
    />
    <ToolbarSelect aria-label="游戏类型筛选" value={gameTypeFilter} options={gameTypeOptions} onChange={(value) => { setGameTypeFilter(value); setPage(1); }} />
    <ToolbarSelect aria-label="库存状态筛选" value={inventoryStatusFilter} options={inventoryStatusOptions} onChange={(value) => { setInventoryStatusFilter(value); setPage(1); }} />
    {import.meta.env.MODE !== "guest" && <ToolbarSelect aria-label="分润状态筛选" value={allocationStatus}
      options={[{ value: "all", label: "全部分润状态" }, ...Object.entries(ALLOCATION_STATUS_LABEL).map(([value, label]) => ({ value, label }))]}
      onChange={(value) => { setAllocationStatus(value); setPage(1); }} />}
  </>;
  const operators = <>
    <ToolbarMultiSelect
      allowClear
      aria-label="入库负责人筛选"
      selectedLabels={inventoryOperatorIds.map((id) => operatorNames.get(id) ?? String(id))}
      placeholder="入库负责人"
      value={inventoryOperatorIds}
      options={operatorOptions}
      onChange={(values) => { setMineOrders(false); setInventoryOperatorIds((values as number[]).map(Number)); setPage(1); }}
    />
    <ToolbarMultiSelect
      allowClear
      aria-label="售出操作人筛选"
      selectedLabels={saleOperatorIds.map((id) => operatorNames.get(id) ?? String(id))}
      placeholder="售出操作人"
      value={saleOperatorIds}
      options={operatorOptions}
      onChange={(values) => { setMineOrders(false); setSaleOperatorIds((values as number[]).map(Number)); setPage(1); }}
    />
  </>;
  const categories = <>
    <Segmented
      aria-label="业务类型筛选"
      value={orderTypeFilter}
      options={[
        { value: "all", label: `全部 ${typeCount("all")}` },
        ...orderBusinessOptions.map((item) => ({ value: item.value, label: `${item.label} ${typeCount(item.value as BusinessFilterKey)}` })),
      ]}
      onChange={(value) => { setOrderTypeFilter(value as BusinessFilterKey); setPage(1); }}
    />
    <Segmented
      aria-label="业务模式筛选"
      value={businessModeFilter}
      options={[{ value: "all", label: "全部模式" }, ...orderBusinessModeOptions.map((item) => ({ value: item.value, label: item.label }))]}
      onChange={(value) => { setBusinessModeFilter(value as BusinessModeFilterKey); setPage(1); }}
    />
  </>;
  const sort = <TimeOrderControl label="出库时序" descending={ledgerSortDesc} onChange={(value) => { setLedgerSortDesc(value); setPage(1); }} />;
  const exportAction = (
    <Dropdown
      disabled={ledgerExporting}
      trigger={["click"]}
      menu={{
        items: [
          { type: "group", label: "日常查看", children: [
            { key: "visible", label: "可见列 CSV" },
            { key: "readable", label: "明细 Excel" },
          ] },
          { type: "group", label: "完整导出（可回流）", children: [
            { key: "xlsx", label: "完整 Excel" },
            { key: "csv", label: "完整 CSV" },
          ] },
          { type: "divider" },
          { key: "templates", label: "自定义导出模板（CSV）" },
        ],
        onClick: ({ key }) => {
          if (key === "templates") return setTemplatesOpen(true);
          if (key === "xlsx" || key === "readable") void exportLedgerXlsx(key === "readable" ? "readable" : "full");
          else void exportLedger(key === "visible" ? "visible" : "full");
        },
      }}
    >
      <ExportButton permission="order.export" loading={ledgerExporting} />
    </Dropdown>
  );
  const statusFilter = (mineOrders || orderStatusFilter !== "all" || singleDateLabel) && <>
    {mineOrders && <Space wrap size="small">
      <span>仅看我的订单</span>
      <ListFilterResetButton compact label="清除我的订单筛选" onReset={() => {
        setMineOrders(false);
        setInventoryOperatorIds([]);
        setSaleOperatorIds([]);
        setPage(1);
      }} />
    </Space>}
    {singleDateLabel && <Space wrap size="small">
      <span>交易日期 {singleDateLabel}</span>
      <ListFilterResetButton compact periodFocus="allPeriods" label="清除交易日期筛选" onReset={() => { setDateRange(null); setPage(1); }} />
    </Space>}
    {orderStatusFilter !== "all" && <ListFilterTag clearLabel="清除订单状态筛选" onClear={() => { setOrderStatusFilter("all"); setPage(1); }}>
      订单状态：{orderStatusFilter === "IN_PROGRESS" ? "进行中" : ORDER_STATUS_LABEL[orderStatusFilter] ?? orderStatusFilter}
    </ListFilterTag>}
  </>;
  const stats = (
    <>
    {summaryLoading && ledgerSummary && <span role="status">统计更新中</span>}
    <StatRow className={mobile ? undefined : "ledger-metrics order-metrics"} items={[
      { label: "订单总量", icon: <OrderMetricArt kind="total" />, kind: "count", amount: statValue(ledgerSummary?.total_count) },
      { label: "进行中", icon: <OrderMetricArt kind="active" />, kind: "count", amount: statValue(ledgerSummary?.in_progress_count), onClick: !summaryLoading && !summaryError && Number.isFinite(ledgerSummary?.in_progress_count) ? () => { setOrderStatusFilter("IN_PROGRESS"); setPage(1); } : undefined },
      { label: "已完成", icon: <OrderMetricArt kind="completed" />, kind: "count", amount: statValue(ledgerSummary?.completed_count), onClick: !summaryLoading && !summaryError && Number.isFinite(ledgerSummary?.completed_count) ? () => { setOrderStatusFilter("COMPLETED"); setPage(1); } : undefined },
      { label: "已取消", icon: <OrderMetricArt kind="cancelled" />, kind: "count", amount: statValue(ledgerSummary?.cancelled_count), onClick: !summaryLoading && !summaryError && Number.isFinite(ledgerSummary?.cancelled_count) ? () => { setOrderStatusFilter("CANCELLED"); setPage(1); } : undefined },
    ]} />
    </>
  );
  const content = <>
    {children}
    {templatesOpen && <LedgerExportTemplate onClose={() => setTemplatesOpen(false)} pending={ledgerExporting}
      download={preset => exportLedger("visible", preset)} />}
  </>;

  if (mobile) return (
    <ListPanelCard title="订单台账" className="orders-ledger-card"
      filterClassName="business-ledger-filters" activeFilterCount={activeFilterCount}
      primaryControl={search} filters={<>{shortcuts}{criteria}{operators}{categories}{sort}</>}
      exportAction={exportAction} stats={<>{statusFilter}{stats}</>}>
      {content}
    </ListPanelCard>
  );
  return (
    <DesktopLedger title="订单列表" className="orders-ledger-card" createAction={createAction}
      total={list.loading || list.loadError ? undefined : list.pageTotal} metrics={stats}>
      <DesktopToolbar className="business-ledger-filters ledger-filters" criteria={<>{search}{criteria}</>} shortcuts={shortcuts}
        categories={<>{categories}{operators}</>} tools={<>{sort}{exportAction}</>} />
      {statusFilter && <div className="ledger-status-filter">{statusFilter}</div>}
      {content}
    </DesktopLedger>
  );
}
