import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { useIdlePreload } from "@/shared/hooks/useIdlePreload";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { useContractFilters } from "./hooks/useContractFilters";
import { recoveryPresentation } from "./components/RecoveryNotice";
import { ListFilterResetButton } from "@/shared/ui/filters/ListFilterResetButton";
import { SearchInput } from "@/shared/ui/filters/SearchInput";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { DesktopToolbar } from "../../shared/ui/toolbar/DesktopToolbar";
import { DesktopLedger } from "../shared/DesktopLedger";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { ContractMetricArt } from "@/shared/ui/statistics/ContractMetricArt";
import { ContractDetails } from "./components/ContractDetails";
import { ContractProgress } from "./components/ContractProgress";
import { H5Contracts } from "@h5/business/installments/H5Contracts";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import "./InstallmentsPanel.css";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { Dropdown, Space, Typography } from "antd";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { indexEmployeeNames } from "../../shared/lib/operatorDisplay";
import { createContext, useCallback, useContext, useRef, useMemo, useState, type ReactNode } from "react";
import type { Installment } from "../../shared/api/types/installments";
import { INSTALLMENT_STATUS_LABEL } from "../../shared/lib/labels";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { DataTable, ErrorBanner, ExportButton, MoneyText, PermissionButton, StatRow } from "../../shared/ui";
import { useContractTableController } from "./hooks/useContractTableController";
import { InstallmentModals } from "./modals/InstallmentModals";

const REMINDER_CARDS = [["DUE_TODAY", "今日应收", "todayDue"], ["DUE_SOON", "未来3天到期", "soonDue"], ["OVERDUE", "逾期合约", "late"]] as const;

// 首屏表头和数据行共用列宽，保留列表配置指定的宽度。
const desktopWidths: Record<string, number> = {
  inst_no: 132, party: 112, product: 136, receivable: 104, paid_amount: 104, remaining: 168,
  progress: 152, status: 104, actions: 200, order: 112, business: 88, order_type: 88,
  service_fee: 96, per_period_service_fee: 104, bad_debt: 96, operator: 104,
};

// 详情独立订阅最新操作和员工信息，未展开的主表无需因详情依赖变化而重绘。
const DetailRenderer = createContext<(row: Installment) => ReactNode>(() => null);
function ExpandedContract({ row }: { row: Installment }) {
  const render = useContext(DetailRenderer);
  return <>{render(row)}</>;
}
const contractExpansion = { expandedRowRender: (row: Installment) => <ExpandedContract row={row} /> };
const contractScroll = { x: "100%" };

function ContractTable({
  contractType,
  warmPanels,
  reloadKey,
  active,
  initialStatus,
}: {
  contractType: string;
  warmPanels: readonly (() => Promise<unknown>)[];
  reloadKey: number;
  active: boolean;
  initialStatus?: string;
}) {
  const mobile = useH5Viewport();
  const dialog = useRef<OrderDetailHandle>(null);
  const [detailContractId, setDetailContractId] = useState<number | null>(null);
  const { query, dateRange, setDateRange, status, setStatus, keyword, setKeyword, searchText, setSearchText, clearFilters } =
    useContractFilters(initialStatus, contractType, active);
  const controller = useContractTableController({ ...query, reloadKey });
  const {
    can,
    columns,
    contractActions,
    error,
    listError,
    exportFile,
    exporting,
    load,
    loadList,
    loadTotals,
    loading,
    totalsLoading,
    totalsError,
    page,
    pageSize,
    pageTotal,
    rows,
    setPage,
    setPageSize,
    setSortDesc,
    sortDesc,
    totalPaid,
    totalRemaining,
    totalReceivable,
    totalCount,
    overdueCount, reminders,
    allEmployees,
    employeeError,
    reloadEmployees,
  } = controller;
  useIdlePreload(query.active && !loading && !totalsLoading && !listError && !totalsError, warmPanels);
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { recoveryNotice, recoveryOrderLink } = recoveryPresentation(controller, mobile, id => dialog.current?.open(id));
  const showContractNo = columns.some(column => !column.hidden && columnKey(column) === "inst_no");
  const renderDetails = (row: Installment) => (
    <ContractDetails row={row} mobile={mobile} controller={controller} showContractNo={showContractNo}
      employeeNames={employeeNames} recoveryOrderLink={recoveryOrderLink} />
  );
  const showProgress = ["paid_amount", "receivable"].every(key =>
    columns.some(column => !column.hidden && columnKey(column) === key));
  const tableColumns = useMemo(() => {
    const desktopColumns: typeof columns = columns.map(column => {
      if (mobile || column.hidden) return column;
      if (columnKey(column) === "inst_no") return { ...column, render: (_: unknown, row: Installment) =>
        <PermissionButton permission="installment.read" type="link" onClick={() => setDetailContractId(row.id)}>{row.inst_no || "查看合约"}</PermissionButton> };
      if (columnKey(column) === "order" && can("order.read")) return { ...column, render: (_: unknown, row: Installment) => {
        const id = row.order.id ?? row.order_id;
        return Number.isSafeInteger(id) && id > 0 && row.order.order_no
          ? <PermissionButton permission="order.read" type="link" onClick={() => dialog.current?.open(id)}>{row.order.order_no}</PermissionButton>
          : row.order.order_no || "—";
      } };
      return column;
    });
    if (!mobile && !showContractNo) desktopColumns.splice(1, 0, {
      title: "详情", key: "detail", width: 72,
      render: (_: unknown, row: Installment) => <LocalActionButton type="link" onView={() => setDetailContractId(row.id)}>查看</LocalActionButton>,
    });
    const remaining = desktopColumns.findIndex(column => columnKey(column) === "remaining");
    if (!mobile && showProgress) {
      desktopColumns.splice(remaining < 0 ? desktopColumns.length : remaining + 1, 0, {
        title: "回款进度", key: "progress", shouldCellUpdate: (row, previous) => row !== previous,
        render: (_: unknown, row: Installment) => <ContractProgress contract={row} />,
      });
    }
    return desktopColumns.map(column => ({ ...column, width: column.width ?? desktopWidths[columnKey(column)] }));
  }, [columns, mobile, can, showContractNo, showProgress]);
  const onPageChange = useCallback((nextPage: number, nextSize: number) => {
    setPage(nextPage);
    setPageSize(nextSize);
  }, [setPage, setPageSize]);
  const pendingSearch = searchText.trim() !== keyword.trim();
  const search = <SearchInput aria-label="搜索分期合约" placeholder="合约编号或订单编号" title="支持合约编号、订单编号，以及客户和合作方的名称或编号" value={searchText}
    onChange={(event) => {
      setSearchText(event.target.value);
      if (!event.target.value.trim()) setKeyword("");
    }}
    onSearch={(value) => { setSearchText(value.trim()); setKeyword(value.trim()); }} />;
  const datePicker = <BusinessPeriodPicker
      label="分期日期区间"
      value={dateRange}
      onChange={setDateRange}
    />;
  const sort = <TimeOrderControl descending={sortDesc} onChange={setSortDesc} />;
  const exportAction = can("installment.export") ? <Dropdown disabled={exporting || pendingSearch} trigger={["click"]} menu={{
      items: [{ key: "xlsx", label: "导出合约与逐期明细（工作簿）" }, { key: "csv", label: "导出完整表格（CSV）" }],
      onClick: ({ key }) => void exportFile(key === "xlsx" ? "xlsx" : "csv"),
    }}>
      <ExportButton permission="installment.export" aria-label="导出分期与回款数据" loading={exporting} disabled={pendingSearch} />
    </Dropdown> : null;
  const dueLabel = REMINDER_CARDS.find(([key]) => key !== "OVERDUE" && key === status)?.[1];
  const filterTag = <>
    {pendingSearch && <Space wrap size="small">
      <Typography.Text type="secondary" role="status">新关键词尚未查询，列表和合计仍按原条件显示。</Typography.Text>
      <ListFilterResetButton compact label="恢复查询词" onReset={() => setSearchText(keyword)} />
    </Space>}
    {status ? <Space wrap size={4}>
      <Typography.Text>{dueLabel ? `回款时间：${dueLabel}` : `合约状态：${configurableLabel("INSTALLMENT_STATUS", status, INSTALLMENT_STATUS_LABEL)}`}</Typography.Text>
      <ListFilterResetButton compact label="清除状态筛选" onReset={() => { setStatus(undefined); setPage(1); }} />
    </Space> : null}</>;
  const stats = <StatRow className={mobile ? undefined : "ledger-metrics contract-metrics"}
      items={[
        { label: "合约数", icon: <ContractMetricArt kind="total" />, kind: "count", amount: totalsLoading || totalsError || totalCount === null ? null : String(totalCount) },
        { label: "总应收", icon: <ContractMetricArt kind="due" />, amount: totalsLoading || totalsError ? null : totalReceivable },
        { label: "已收合计", icon: <ContractMetricArt kind="paid" />, amount: totalsLoading || totalsError ? null : totalPaid },
        { label: "剩余应收", icon: <ContractMetricArt kind="remaining" />, amount: totalsLoading || totalsError ? null : totalRemaining },
        ...REMINDER_CARDS
          .map(([key, label, icon]) => {
            const reminder = totalsLoading || totalsError ? undefined : reminders?.[key];
            const fallback = key === "OVERDUE" && !totalsLoading && !totalsError ? overdueCount : null;
            return {
              label: reminder ? `${label} · ${reminder.count}单` : label,
              icon: icon === "late" ? <ContractMetricArt kind={icon} /> : <IndicatorArt className="ledger-metric-art" kind={icon} />,
              amount: reminder?.amount ?? fallback,
              yuan: Boolean(reminder),
              tone: key === "OVERDUE" && (reminder?.count ?? fallback ?? 0) > 0 ? "warn" as const : "plain" as const,
              onClick: reminder || fallback !== null ? () => { setStatus(key); setPage(1); } : undefined,
            };
          }),
      ]}
    />;
  const emptyText = status || dateRange || keyword ? <FilteredListEmpty
      shortHint={mobile} subject="分期合约" clearLabel="清空分期筛选条件" onClear={() => { clearFilters(); setPage(1); }} /> : "暂无分期合约";
  const detail = !mobile && detailContractId !== null ? rows.find(row => row.id === detailContractId) : undefined;
  const detailPay = detail && contractActions(detail).find(action => action.key === "pay");
  const table = mobile ? <H5Contracts recoveryNotice={recoveryNotice} emptyText={emptyText} rows={rows} columns={columns} showProgress={showProgress} contractActions={contractActions} loading={loading} error={Boolean(listError)}
    page={page} pageSize={pageSize} total={pageTotal} renderDetails={renderDetails}
    onReload={load}
    onPageChange={onPageChange} /> : <DetailRenderer.Provider value={renderDetails}><DataTable<Installment>
    className="installment-contract-table inventory-table"
    columns={tableColumns}
    scroll={contractScroll}
    rows={rows}
    loading={loading}
    page={page}
    pageSize={pageSize}
    total={pageTotal}
    controlledPaging
    loadFailed={Boolean(listError)}
    emptyText={emptyText}
    pagination={listError ? false : undefined}
    onPageChange={onPageChange}
    expandable={contractExpansion}
  /></DetailRenderer.Provider>;
  return (
    <section className="ui-stack">
      {!mobile && recoveryNotice?.content}
      <ErrorBanner error={error} onRetry={() => void loadList()} />
      <ErrorBanner error={employeeError ? { ...employeeError, message: `员工目录加载失败：${employeeError.message}` } : null} onRetry={() => { void reloadEmployees().catch(() => undefined); }} />
      <ErrorBanner error={totalsError ? { ...totalsError, message: `合计加载失败：${totalsError.message}` } : null} onRetry={() => void loadTotals()} />

      <RetainedPanel viewOnly active={active}>{mobile ? <ListPanelCard title="分期与回款"
        activeFilterCount={[status, dateRange].filter(Boolean).length} filterClassName="business-ledger-filters"
        primaryControl={search} periodControl={datePicker} sortAction={sort}
        exportAction={exportAction} stats={<>{filterTag}{stats}</>}>{table}</ListPanelCard>
        : <DesktopLedger title="分期合约" className="contract-list" total={loading || listError ? undefined : pageTotal}
          metrics={stats}>
          <DesktopToolbar criteria={<>{search}{datePicker}</>} tools={<>{sort}{exportAction}</>} />
          {filterTag}
          {table}
        </DesktopLedger>}</RetainedPanel>

      {!mobile && <FeatureModal
        presentation="detail"
        wrapClassName="contract-detail-design"
        title={showContractNo ? `合约详情 · ${detail?.inst_no ?? ""}` : "合约详情"}
        open={Boolean(detail)}
        onCancel={() => setDetailContractId(null)}
        width={940}
        destroyOnHidden
        footer={<>
          <LocalActionButton onDismiss={() => setDetailContractId(null)}>关闭</LocalActionButton>
          {detailPay && <PermissionButton permission="installment.pay" type="primary" disabled={detailPay.disabled}
            onClick={() => { setDetailContractId(null); detailPay.run(); }}>分期收款</PermissionButton>}
        </>}
      >{detail && <>
        <div className="contract-detail-design__summary">
          <div><span>还款客户</span><strong>{detail.order.party_customers?.map((party) => party.name).join("、") || detail.order.party_name || "—"}</strong></div>
          <div><span>总应收</span><strong><MoneyText value={detail.total_receivable} /></strong></div>
          <div><span>已收金额</span><strong><MoneyText value={detail.paid_amount} /></strong></div>
          <div><span>剩余应收</span><strong><MoneyText value={detail.remaining_receivable} /></strong></div>
        </div>
        {renderDetails(detail)}
      </>}</FeatureModal>}
      {!mobile && active && can("order.read") && <OrderDetailLauncher ref={dialog} onChanged={load} />}
      <InstallmentModals controller={controller} />
    </section>
  );
}

/** 分期：按业务合约类型分列，展示库存分期出售的收款、交付和风险处理。
 * 收款必须选择首付或期次；未结清不可换绑交付。 */
export function InstallmentsPanel({ refreshKey = 0, initialStatus, active = true, warmPanels = [] }: {
  refreshKey?: number;
  initialStatus?: string;
  active?: boolean;
  warmPanels?: readonly (() => Promise<unknown>)[];
}) {
  return <ContractTable warmPanels={warmPanels} contractType="STOCK_SALE" reloadKey={refreshKey} initialStatus={initialStatus === "PENDING" ? "ACTIVE" : initialStatus} active={active} />;
}
