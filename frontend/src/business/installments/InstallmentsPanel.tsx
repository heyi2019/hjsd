import { FilteredListEmpty } from "../../shared/ui/FilteredListEmpty";
import { DesktopToolbar } from "../../shared/ui/toolbar/DesktopToolbar";
import { DetailSectionHeading } from "../../shared/ui/DetailSectionHeading";
import { DesktopLedger } from "../shared/DesktopLedger";
import { columnKey } from "../../shared/lib/listColumns";
import { ContractMetricArt } from "./ContractMetricArt";
import { H5OrderDisclosure } from "@h5/business/shared/order_detail/H5OrderDisclosure";
import { H5Contracts } from "@h5/business/installments/H5Contracts";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailTable } from "@h5/shared/ui/H5Detail/H5DetailTable";
import "./InstallmentsPanel.css";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
/** 分期：按业务合约类型分列，展示库存分期出售的收款、交付和风险处理。
 * 收款必须选择首付或期次；未结清不可换绑交付。 */
import { Descriptions, Dropdown, Space, Typography } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { indexEmployeeNames } from "../../shared/lib/operatorDisplay";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Dayjs } from "dayjs";
import type { Installment, InstallmentOperationOperator, Schedule } from "../../shared/api/types/installments";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { INSTALLMENT_STATUS_LABEL, INSTALLMENT_DISPOSITION_LABEL } from "../../shared/lib/labels";
import { configurableLabel } from "../../shared/lib/optionSets";
import { DataTable, ErrorBanner, ExportButton, MoneyText, Select, StatRow } from "../../shared/ui";
import { useContractTableController } from "./contracts/useContractTableController";
import { ContractModals } from "./InstallmentsPanel.modals";
import { PendingInstallmentCancellations } from "./pending/PendingInstallmentCancellations";

function ContractTable({
  contractType,
  reloadKey,
  active,
  initialStatus,
  overdueAction,
}: {
  contractType: string;
  reloadKey: number;
  active: boolean;
  initialStatus?: string;
  overdueAction?: ReactNode;
}) {
  const mobile = useH5Viewport();
  const [dateRange, setDateRange] = useState<[Dayjs, Dayjs] | null>(null);
  const [status, setStatus] = useState(initialStatus);
  const [appliedStatus, setAppliedStatus] = useState(initialStatus);
  useEffect(() => {
    setStatus(initialStatus);
    if (initialStatus !== undefined) setDateRange(null);
    setAppliedStatus(initialStatus);
  }, [initialStatus]);
  const controller = useContractTableController({
    contractType,
    reloadKey,
    // 工作台切入逾期合约时，等入口状态与日期同时就绪再查列表和合计。
    active: active && appliedStatus === initialStatus,
    status,
    dateRange: dateRange ? [dateRange[0].format("YYYY-MM-DD"), dateRange[1].format("YYYY-MM-DD")] : null,
  });
  const {
    can,
    columns,
    contractActions,
    error,
    listError,
    exportCsv,
    exporting,
    load,
    loading,
    totalsLoading,
    totalsError,
    page,
    pageSize,
    pageTotal,
    rows,
    scheduleColumns,
    setPage,
    setPageSize,
    setSortDesc,
    sortDesc,
    totalPaid,
    totalReceivable,
    totalCount,
    overdueCount,
    allEmployees,
    employees,
    employeeError,
    employeesSettled,
    employeesLoading,
    reloadEmployees,
    isOperatorUpdating,
    updateOperationOperators,
    operatorError,
  } = controller;
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const operationLabel = (operation: InstallmentOperationOperator, withDetails = true) => {
    const [action, period] = operation.operation_key.split(":");
    const label: Record<string, string> = {
      CREATE: "建单",
      PAY: "收款",
      DELIVER: "交付",
      RECOVER: "回收",
      RESELL: "转售",
      OVERDUE: "登记逾期",
      CANCEL_PENDING: "终止待关联",
      CANCEL_DISCARD: "放弃终止申请",
      CANCEL: "终止",
      SETTLE: "提前结清",
      DEFAULT: "登记违约",
      WAIVE: "减免",
      EXTEND: "展期",
    };
    if (!withDetails) return action === "CANCEL" && operation.direction === "OUT" ? "终止退款" : label[action] ?? action;
    if (action === "PAY") {
      const details = [
        operation.period_no == null ? null : operation.period_no === 0 ? "首付" : `第${operation.period_no}期`,
        operation.flow_no ?? (operation.historical_summary ? "历史汇总" : null),
      ].filter(Boolean);
      return details.length ? `收款（${details.join("，")}）` : "收款";
    }
    const suffix = operation.new_due_on ? `，到期日${operation.new_due_on}` : "";
    return period ? `${label[action] ?? action}（第${period}期${suffix}）` : label[action] ?? action;
  };
  const renderDetails = (row: Installment) => {
    const operationOperators = row.operation_operators ?? [];
    const schedules = <DataTable<Schedule>
      className="h5-contract-schedule"
      desktopDetail
      h5Summary={["period_no", "due_on", "status", "due_amount", "received_amount", "actions"]}
      rows={row.schedules}
      pagination={mobile ? false : undefined}
      pageSize={20}
      emptyText="暂无期次"
      columns={scheduleColumns.filter((column) => column.key !== "actions" || can("order.update"))}
    />;
    const operations = operationOperators.length > 0 ? <H5DetailTable compact className="h5-contract-operations"
      ariaLabel="动作明细"
      rows={operationOperators}
      rowKey="operation_key"
      scroll={{ x: 1130 }}
      columns={[
        { title: "动作", dataIndex: "operation_key", key: "operation_key", width: 100, className: "h5-contract-operation", render: (_value: string, operation) => operationLabel(operation, false) },
        { title: "期次", key: "period_no", width: 82, render: (_, op) => op.period_no == null ? "—" : op.period_no === 0 ? "首付" : `第${op.period_no}期` },
        { title: "收支方向", key: "direction", width: 88, render: (_, op) => op.direction === "IN" ? "收入" : op.direction === "OUT" ? "支出" : "—" },
        { title: "动作金额", key: "amount", width: 115, align: "right", render: (_, op) => op.amount == null ? "—" : <MoneyText value={op.amount} /> },
        { title: "资金账户", key: "pool_name", width: 120, render: (_, op) => op.pool_name || "—" },
        { title: "流水编号", key: "flow_no", width: 110, render: (_, op) => op.historical_summary ? "历史汇总" : op.flow_no || "—" },
        { title: "备注／原因", key: "note", className: "ui-table-note", render: (_, op) => <>
          {(op.old_due_on || op.new_due_on) && <div>原到期日 {op.old_due_on ?? "—"}<br />新到期日 {op.new_due_on ?? "—"}</div>}
          {op.note || (!op.old_due_on && !op.new_due_on ? "—" : null)}
        </> },
        {
          title: "操作人",
          width: 210,
          dataIndex: "operator_user_ids",
          key: "operator_user_ids",
          render: (ids: number[], operation) => operation.historical_action ? (
            ids.length ? ids.map(id => employeeNames.get(id) ?? `#${id}`).join("、")
              : operation.audit_actor ? `登记人：${operation.audit_actor}` : "历史未记录"
          ) : (
            <div>
              <ErrorBanner error={operatorError(row.id, operation.operation_key)} />
              <Select
                mode="multiple"
                showSearch
                optionFilterProp="label"
                aria-label={`编辑${operationLabel(operation)}操作人`}
                title={operation.historical_summary ? "历史汇总无法确定对应的单笔流水" : undefined}
                value={ids}
                labelRender={({ label, value }) => employeeNames.get(Number(value)) ?? label ?? `#${value}`}
                disabled={!can("order.update") || !employeesSettled || employeesLoading || Boolean(employeeError) || Boolean(operation.historical_summary) || isOperatorUpdating(row.id, operation.operation_key)}
                options={employees.map((employee) => ({ value: employee.id, label: employee.display_name }))}
                onChange={(next) => { if (!employeesLoading && employeesSettled && !employeeError) void updateOperationOperators(row.id, operation.operation_key, next as number[]); }}
              />
            </div>
          ),
        },
        { title: "动作时间", width: 164, dataIndex: "occurred_at", key: "occurred_at", className: "ui-table-date", render: formatDateTimeMinute },
      ]}
    /> : null;
    return (
      <div className={mobile ? "installment-detail-stack" : "installment-detail-stack ui-desktop-detail-sections"}>
        {!mobile && row.inst_no && columns.some(column => !column.hidden && columnKey(column) === "inst_no") &&
          <Descriptions size="small" colon={false} items={[
            { key: "inst_no", label: "合约编号", children: <CopyableValue inline label="合约编号" value={row.inst_no} /> },
          ]} />}
        {Boolean(row.pending_cancellations?.length) && <PendingInstallmentCancellations row={row} permission={controller.paymentPermission} onSaved={load} />}
        {mobile ? schedules : <div className="ui-desktop-detail-section">
          <DetailSectionHeading title="分期明细" />
          {schedules}
        </div>}
        {operations && (mobile
          ? <H5OrderDisclosure key={row.id} title="动作明细">{operations}</H5OrderDisclosure>
          : <div className="installment-detail__operators ui-desktop-detail-section">
              <DetailSectionHeading title="动作明细" />
              {operations}
            </div>)}
        {row.dispositions.length > 0 && (
          <Typography.Paragraph className="installment-detail__dispositions">
            处置记录：{row.dispositions.map((item) =>
              `${configurableLabel("INSTALLMENT_DISPOSITION", item.action, INSTALLMENT_DISPOSITION_LABEL)}（${item.occurred_on}）`,
            ).join("、")}
          </Typography.Paragraph>
        )}
      </div>
    );
  };
  const desktopColumns = [...columns];
  const remaining = columns.findIndex(column => columnKey(column) === "remaining");
  if (!mobile && ["paid_amount", "receivable"].every(key => columns.some(column => columnKey(column) === key))) {
    desktopColumns.splice(remaining < 0 ? columns.length : remaining + 1, 0, {
      title: "回款进度", key: "progress", render: (_, row) => {
        const total = Number(row.total_receivable);
        const paid = Number(row.paid_amount);
        if (!(total > 0) || !Number.isFinite(paid)) return "—";
        const percent = Math.min(paid < total ? 99 : 100, Math.max(0, Math.round(paid / total * 100)));
        return <span className="contract-progress"><progress max={100} value={percent} aria-label="回款进度" />{percent}%</span>;
      },
    });
  }
  const datePicker = <BusinessPeriodPicker
      label="分期日期区间"
      value={dateRange}
      onChange={setDateRange}
    />;
  const sort = <TimeOrderControl descending={sortDesc} onChange={setSortDesc} />;
  const exportAction = can("installment.export") ? <Dropdown disabled={exporting} trigger={["click"]} menu={{
      items: [{ key: "xlsx", label: "导出合约与逐期明细（工作簿）" }, { key: "csv", label: "导出完整表格（CSV）" }],
      onClick: ({ key }) => void exportCsv(key === "xlsx" ? "xlsx" : "csv"),
    }}>
      <ExportButton permission="installment.export" aria-label="导出分期与回款数据" loading={exporting} />
    </Dropdown> : null;
  const filterTag = <>{status ? <Space size={4}>
      <Typography.Text>合约状态：{configurableLabel("INSTALLMENT_STATUS", status, INSTALLMENT_STATUS_LABEL)}</Typography.Text>
      <Typography.Link role="button" tabIndex={0} onClick={() => { setStatus(undefined); setPage(1); }} onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setStatus(undefined); setPage(1); }
      }}>查看全部合约</Typography.Link>
    </Space> : null}</>;
  const stats = <StatRow className={mobile ? undefined : "ledger-metrics contract-metrics"}
      items={[
        { label: "合约数", icon: <ContractMetricArt kind="total" />, kind: "count", amount: totalsLoading || totalsError || totalCount === null ? null : String(totalCount) },
        { label: "总应收", icon: <ContractMetricArt kind="due" />, amount: totalsLoading || totalsError ? null : totalReceivable },
        { label: "已收合计", icon: <ContractMetricArt kind="paid" />, amount: totalsLoading || totalsError ? null : totalPaid },
        {
          label: "逾期合约", icon: <ContractMetricArt kind="late" />,
          kind: "count",
          amount: totalsLoading || totalsError || overdueCount === null ? null : String(overdueCount),
          tone: !totalsLoading && !totalsError && overdueCount !== null && overdueCount > 0 ? "warn" : "plain",
          onClick: !totalsLoading && !totalsError && overdueCount !== null ? () => { setStatus("OVERDUE"); setPage(1); } : undefined,
        },
      ]}
    />;
  const table = mobile ? <H5Contracts rows={rows} columns={columns} contractActions={contractActions} loading={loading} error={Boolean(listError)}
    page={page} pageSize={pageSize} total={pageTotal} renderDetails={renderDetails}
    onReload={() => load()}
    onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }} /> : <DataTable<Installment>
    className="installment-contract-table inventory-table"
    columns={desktopColumns}
    rows={rows}
    loading={loading}
    page={page}
    pageSize={pageSize}
    total={pageTotal}
    controlledPaging
    loadFailed={Boolean(listError)}
    emptyText={status || dateRange ? <FilteredListEmpty
      subject="分期合约" clearLabel="清空分期筛选条件" onClear={() => { setStatus(undefined); setDateRange(null); setPage(1); }} /> : "暂无分期合约"}
    pagination={listError ? false : undefined}
    onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
    expandable={{
      expandedRowRender: renderDetails,
    }}
  />;
  return (
    <section className="ui-stack">
      <ErrorBanner error={error} onRetry={() => void load()} />
      <ErrorBanner error={employeeError ? { ...employeeError, message: `员工目录加载失败：${employeeError.message}` } : null} onRetry={() => { void reloadEmployees().catch(() => undefined); }} />
      <ErrorBanner error={totalsError ? { ...totalsError, message: `合计加载失败：${totalsError.message}` } : null} onRetry={() => void load()} />

      {mobile ? <ListPanelCard title="分期与回款" showH5Title createAction={overdueAction}
        activeFilterCount={Number(Boolean(status))} filterClassName="business-ledger-filters"
        periodControl={datePicker} sortAction={sort}
        exportAction={exportAction} stats={<>{filterTag}{stats}</>}>{table}</ListPanelCard>
        : <DesktopLedger title="分期合约" className="contract-list" total={loading || listError ? undefined : pageTotal}
          metrics={stats}>
          <DesktopToolbar criteria={datePicker} tools={<>{sort}{exportAction}</>} />
          {filterTag}
          {table}
        </DesktopLedger>}

      <ContractModals controller={controller} />
    </section>
  );
}

export function InstallmentsPanel({ refreshKey = 0, initialStatus, active = true, overdueAction }: { refreshKey?: number; initialStatus?: string; active?: boolean; overdueAction?: ReactNode }) {
  // refreshKey：外部建单/标记逾期生成新合约后由上层递增，触发合约列表重拉。
  return <ContractTable contractType="STOCK_SALE" reloadKey={refreshKey} initialStatus={initialStatus} active={active} overdueAction={overdueAction} />;
}

