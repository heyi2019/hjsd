import { useBusinessSearch } from "@/business/shared/businessSearch";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import { periodLabel } from "./contracts/schedule";
import { SearchInput } from "@/shared/ui/SearchInput";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { FilteredListEmpty } from "../../shared/ui/FilteredListEmpty";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { DesktopToolbar } from "../../shared/ui/toolbar/DesktopToolbar";
import { CalendarOutlined, SwapOutlined } from "@ant-design/icons";
import { ExpandedDetailSection } from "../../shared/ui/ExpandedDetailSection";
import { DesktopLedger } from "../shared/DesktopLedger";
import { columnKey } from "../../shared/lib/listColumns";
import { ContractMetricArt } from "./ContractMetricArt";
import { ContractFollowups } from "./contracts/ContractFollowups";
import { ContractProgress } from "./contracts/ContractProgress";
import { H5OrderDisclosure } from "@h5/business/shared/order_detail/H5OrderDisclosure";
import { H5Contracts, H5RecoveryOrderLink } from "@h5/business/installments/H5Contracts";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5DetailTable } from "@h5/shared/ui/H5Detail/H5DetailTable";
import "./InstallmentsPanel.css";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
/** 分期：按业务合约类型分列，展示库存分期出售的收款、交付和风险处理。
 * 收款必须选择首付或期次；未结清不可换绑交付。 */
import { Alert, Button, Dropdown, Space, Typography } from "antd";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { indexEmployeeNames } from "../../shared/lib/operatorDisplay";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Dayjs } from "dayjs";
import type { Installment, InstallmentOperationOperator, Schedule } from "../../shared/api/types/installments";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { INSTALLMENT_STATUS_LABEL, INSTALLMENT_DISPOSITION_LABEL, INSTALLMENT_OPERATION_LABEL } from "../../shared/lib/labels";
import { configurableLabel } from "../../shared/lib/optionSets";
import { DataTable, ErrorBanner, ExportButton, MoneyText, PermissionButton, Select, StatRow } from "../../shared/ui";
import { useContractTableController } from "./contracts/useContractTableController";
import { ContractModals } from "./InstallmentsPanel.modals";

const operationScopes: Record<string, string> = {
  PAY: "INSTPAY", SETTLE: "INSTSETTLE", CONFIRM_RECOVERY: "INSTSETTLE", WAIVE: "INSTWAIVE", EXTEND: "INSTEXTEND",
  DEFAULT: "INSTDEFAULT", RECOVER: "INSTRECOVER", CANCEL: "INSTCANCEL", DELIVER: "INSTDELIVER",
};

function OperationExtra({ operation }: { operation: InstallmentOperationOperator }) {
  const { config } = useOrderFormConfig(operation.form_extra_scope ?? operationScopes[operation.operation_key.split(":")[0]]);
  return <>{buildFormExtraDisplay(operation.form_extra, Object.values(config)).map(field =>
    <div key={field.key}>{field.label} {formatExtraDisplayValue(field.value, config[field.key]?.options)}</div>)}</>;
}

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
  const [detailOrderId, setDetailOrderId] = useState<number | null>(null);
  const [detailContractId, setDetailContractId] = useState<number | null>(null);
  const { keyword, setKeyword, shared, exactContract } = useBusinessSearch();
  const instNo = exactContract ? keyword : undefined;
  const [searchText, setSearchText] = useState(keyword);
  useEffect(() => {
    if (shared) setSearchText(keyword);
  }, [keyword, shared]);
  const [status, setStatus] = useState(initialStatus);
  const [appliedStatus, setAppliedStatus] = useState(initialStatus);
  const [appliedInstNo, setAppliedInstNo] = useState(instNo);
  useEffect(() => {
    setStatus(initialStatus);
    if (initialStatus !== undefined) {
      setDateRange(null);
      if (!shared) {
        setSearchText("");
        setKeyword("");
      }
    }
    setAppliedStatus(initialStatus);
    setAppliedInstNo(instNo);
  }, [initialStatus, instNo]);
  const controller = useContractTableController({
    // 消息深链使用 filters=all 和合约号，兼容历史提号、代挂合约。
    contractType: initialStatus === "" && keyword ? undefined : contractType,
    reloadKey,
    // 工作台切入逾期合约时，等入口状态与日期同时就绪再查列表和合计。
    active: active && appliedStatus === initialStatus && appliedInstNo === instNo,
    status,
    keyword: exactContract ? undefined : keyword,
    instNo,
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
    totalRemaining,
    totalReceivable,
    totalCount,
    overdueCount, reminders,
    allEmployees,
    canEditOperators,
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
    if (operation.historical_action && (action === "SETTLE" || action === "CONFIRM_RECOVERY")) {
      return `${INSTALLMENT_OPERATION_LABEL[action]}（历史）`;
    }
    if (!withDetails) return action === "CANCEL" && operation.direction === "OUT" ? "终止退款" : INSTALLMENT_OPERATION_LABEL[action] ?? action;
    if (action === "PAY") {
      const details = [
        operation.period_no == null ? null : periodLabel(operation.period_no),
        operation.flow_no ?? (operation.historical_summary ? "历史汇总" : null),
      ].filter(Boolean);
      return details.length ? `收款（${details.join("，")}）` : "收款";
    }
    const suffix = operation.new_due_on ? `，到期日${operation.new_due_on}` : "";
    return (action === "WAIVE" || action === "EXTEND") && /^\d+$/.test(period) ? `${INSTALLMENT_OPERATION_LABEL[action] ?? action}（${periodLabel(Number(period))}${suffix}）` : INSTALLMENT_OPERATION_LABEL[action] ?? action;
  };
  const recoveryOrderLink = (orderId?: number | null) => {
    if (!orderId || !Number.isSafeInteger(orderId) || orderId < 1 || !can("order.read")) return null;
    return mobile ? <H5RecoveryOrderLink orderId={orderId} /> :
      <PermissionButton permission="order.read" type="link" onClick={() => setDetailOrderId(orderId)}>查看新库存订单</PermissionButton>;
  };
  const receipt = controller.recoveryReceipt;
  const recoveryNotice = receipt && can("order.read") ? { contractId: receipt.contractId, content:
    <Alert key={receipt.orderId} type="success" message={`${receipt.contractNo} 已回收并结案`} action={recoveryOrderLink(receipt.orderId)}
      closable onClose={() => controller.setRecoveryReceipt(null)} /> } : null;
  const renderDetails = (row: Installment) => {
    const operationOperators = row.operation_operators ?? [];
    const schedules = <DataTable<Schedule>
      className="h5-contract-schedule"
      desktopDetail
      h5Summary={["period_no", "due_on", "status", "due_amount", "received_amount", "remaining_amount", "actions"]}
      rows={row.schedules.map(period => ({ ...period, contract_revision: row.revision }))}
      pagination={mobile || row.schedules.length <= 20 ? false : undefined}
      pageSize={20}
      emptyText="暂无期次"
      columns={scheduleColumns.filter((column) => column.key !== "actions" || can("installment.waive") || can("installment.extend"))}
    />;
    const operations = operationOperators.length > 0 ? <H5DetailTable compact className="h5-contract-operations"
      ariaLabel="动作明细"
      rows={operationOperators}
      rowKey="operation_key"
      scroll={{ x: 1130 }}
      columns={[
        { title: "动作", dataIndex: "operation_key", key: "operation_key", width: mobile ? 100 : 94, className: "h5-contract-operation", render: (_value: string, operation) => operationLabel(operation, false) },
        { title: "期次", key: "period_no", width: mobile ? 82 : 76, render: (_, op) => op.period_no == null ? "—" : periodLabel(op.period_no) },
        { title: "收支方向", key: "direction", width: mobile ? 88 : 80, render: (_, op) => op.is_reversed ? "已冲销" : op.direction === "IN" ? "收入" : op.direction === "OUT" ? "支出" : "—" },
        { title: "动作金额", key: "amount", width: mobile ? 115 : 104, align: "right", render: (_, op) => op.amount == null ? "—" : <MoneyText value={op.amount} /> },
        { title: "资金账户", key: "pool_name", width: mobile ? 120 : 106, render: (_, op) => op.pool_name || "—" },
        { title: "流水编号", key: "flow_no", width: 110, render: (_, op) => op.historical_summary ? "历史汇总"
          : op.flow_no ? <CopyableValue inline label="流水编号" value={op.flow_no} /> : "—" },
        { title: "备注／原因", key: "note", width: mobile ? undefined : 152, className: "ui-table-note", render: (_, op) => <>
          {(op.old_due_on || op.new_due_on) && <div>原到期日 {op.old_due_on ?? "—"}<br />新到期日 {op.new_due_on ?? "—"}</div>}
          {op.note || (!op.old_due_on && !op.new_due_on && !op.form_extra ? "—" : null)}
          {op.form_extra && <OperationExtra operation={op} />}
        </> },
        {
          title: "操作人",
          width: 210,
          dataIndex: "operator_user_ids",
          key: "operator_user_ids",
          render: (ids: number[], operation) => {
            const cancel = operation.operation_key === "CANCEL";
            const readOnly = operation.is_reversed || operation.historical_action || operation.historical_summary || !canEditOperators
              || (cancel && !can("installment.cancel"))
              || ((operation.flow_no || cancel) && !can("order.event.post") && !can("finance.order.event.post"));
            if (readOnly) {
              const names = ids.map(id => employeeNames.get(id) ?? `#${id}`).join("、");
              return <span>{names || (operation.audit_actor ? `登记人：${operation.audit_actor}` : operation.historical_action ? "历史未记录" : "—")}
                {operation.historical_summary && <small className="muted">（历史汇总无法确定对应的单笔流水）</small>}
              </span>;
            }
            return (
              <div>
                <ErrorBanner error={operatorError(row.id, operation.operation_key)} />
                <Select
                  mode="multiple"
                  showSearch
                  optionFilterProp="label"
                  aria-label={`编辑${operationLabel(operation)}操作人`}
                  value={ids}
                  labelRender={({ label, value }) => employeeNames.get(Number(value)) ?? label ?? `#${value}`}
                  loading={employeesLoading}
                  disabled={!employeesSettled || employeesLoading || Boolean(employeeError) || isOperatorUpdating(row.id, operation.operation_key)}
                  options={employees.map((employee) => ({ value: employee.id, label: employee.display_name }))}
                  onChange={(next) => { if (next.length && !employeesLoading && employeesSettled && !employeeError) void updateOperationOperators(row.id, operation.operation_key, next as number[], ids); }}
                />
              </div>
            );
          },
        },
        { title: "动作时间", width: 164, dataIndex: "occurred_at", key: "occurred_at", className: "ui-table-date", render: formatDateTimeMinute },
      ]}
    /> : null;
    return (
      <div className={mobile ? "installment-detail-stack" : "installment-detail-stack ui-desktop-detail-sections"}>
        {mobile ? schedules : (
          <ExpandedDetailSection title="分期明细" icon={<CalendarOutlined />} count={`${row.periods} 期`}
            identifier={row.inst_no && columns.some(column => !column.hidden && columnKey(column) === "inst_no")
              ? { label: "合约编号", value: row.inst_no } : undefined}>
            {schedules}
          </ExpandedDetailSection>
        )}
        {operations && (mobile
          ? <H5OrderDisclosure key={row.id} title="动作明细">{operations}</H5OrderDisclosure>
          : <ExpandedDetailSection className="installment-detail__operators" title="动作明细"
              icon={<SwapOutlined />} count={`${operationOperators.length} 笔`}>
              {operations}
            </ExpandedDetailSection>)}
        <ContractFollowups key={`followups-${row.id}`} contract={row} />
        {row.dispositions.length > 0 && (
          <Typography.Paragraph className="installment-detail__dispositions">
            处置记录：{row.dispositions.map((item, index) => <span key={item.id}>
              {index > 0 && "、"}{configurableLabel("INSTALLMENT_DISPOSITION", item.action, INSTALLMENT_DISPOSITION_LABEL)}（{item.occurred_on}）
              {item.action === "RECOVER" && recoveryOrderLink(item.related_order_id)}
            </span>)}
          </Typography.Paragraph>
        )}
      </div>
    );
  };
  const showContractNo = columns.some(column => !column.hidden && columnKey(column) === "inst_no");
  const desktopColumns: typeof columns = columns.map(column => {
    if (mobile || column.hidden) return column;
    if (columnKey(column) === "inst_no") return { ...column, render: (_: unknown, row: Installment) =>
      <PermissionButton permission="installment.read" type="link" onClick={() => setDetailContractId(row.id)}>{row.inst_no || "查看合约"}</PermissionButton> };
    if (columnKey(column) === "order" && can("order.read")) return { ...column, render: (_: unknown, row: Installment) => {
      const id = row.order.id ?? row.order_id;
      return Number.isSafeInteger(id) && id > 0 && row.order.order_no
        ? <PermissionButton permission="order.read" type="link" onClick={() => setDetailOrderId(id)}>{row.order.order_no}</PermissionButton>
        : row.order.order_no || "—";
    } };
    return column;
  });
  if (!mobile && !showContractNo) desktopColumns.splice(1, 0, {
    title: "详情", key: "detail", width: 72,
    render: (_: unknown, row: Installment) => <Button type="link" onClick={() => setDetailContractId(row.id)}>查看</Button>,
  });
  const remaining = desktopColumns.findIndex(column => columnKey(column) === "remaining");
  const showProgress = ["paid_amount", "receivable"].every(key =>
    columns.some(column => !column.hidden && columnKey(column) === key));
  if (!mobile && showProgress) {
    desktopColumns.splice(remaining < 0 ? desktopColumns.length : remaining + 1, 0, {
      title: "回款进度", key: "progress", render: (_: unknown, row: Installment) => <ContractProgress contract={row} />,
    });
  }
  const search = <SearchInput aria-label="搜索分期合约" placeholder="合约编号或订单编号" title="支持合约编号、订单编号，以及客户和合作方的名称或编号" value={searchText}
    onChange={(event) => {
      setSearchText(event.target.value);
      if (!event.target.value.trim()) setKeyword("");
    }}
    onSearch={(value) => setKeyword(value.trim())} />;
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
  const dueLabel = status === "DUE_TODAY" ? "今日应收" : status === "DUE_SOON" ? "未来3天到期" : null;
  const filterTag = <>{status ? <Space size={4}>
      <Typography.Text>{dueLabel ? `回款时间：${dueLabel}` : `合约状态：${configurableLabel("INSTALLMENT_STATUS", status, INSTALLMENT_STATUS_LABEL)}`}</Typography.Text>
      <Typography.Link role="button" tabIndex={0} onClick={() => { setStatus(undefined); setPage(1); }} onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setStatus(undefined); setPage(1); }
      }}>清除状态筛选</Typography.Link>
    </Space> : null}</>;
  const stats = <StatRow className={mobile ? undefined : "ledger-metrics contract-metrics"}
      items={[
        { label: "合约数", icon: <ContractMetricArt kind="total" />, kind: "count", amount: totalsLoading || totalsError || totalCount === null ? null : String(totalCount) },
        { label: "总应收", icon: <ContractMetricArt kind="due" />, amount: totalsLoading || totalsError ? null : totalReceivable },
        { label: "已收合计", icon: <ContractMetricArt kind="paid" />, amount: totalsLoading || totalsError ? null : totalPaid },
        { label: "剩余应收", icon: <ContractMetricArt kind="remaining" />, amount: totalsLoading || totalsError ? null : totalRemaining },
        ...([["DUE_TODAY", "今日应收", "due"], ["DUE_SOON", "未来3天到期", "remaining"], ["OVERDUE", "逾期合约", "late"]] as const)
          .map(([key, label, icon]) => {
            const reminder = totalsLoading || totalsError ? undefined : reminders?.[key];
            const fallback = key === "OVERDUE" && !totalsLoading && !totalsError ? overdueCount : null;
            return {
              label: reminder ? `${label} · ${reminder.count}单` : label,
              icon: <ContractMetricArt kind={icon} />,
              amount: reminder?.amount ?? fallback,
              yuan: Boolean(reminder),
              tone: key === "OVERDUE" && (reminder?.count ?? fallback ?? 0) > 0 ? "warn" as const : "plain" as const,
              onClick: reminder || fallback !== null ? () => { setStatus(key); setPage(1); } : undefined,
            };
          }),
      ]}
    />;
  const emptyText = status || dateRange || keyword ? <FilteredListEmpty
      shortHint={mobile} subject="分期合约" clearLabel="清空分期筛选条件" onClear={() => { setStatus(undefined); setDateRange(null); setSearchText(""); setKeyword(""); setPage(1); }} /> : "暂无分期合约";
  const table = mobile ? <H5Contracts recoveryNotice={recoveryNotice} emptyText={emptyText} rows={rows} columns={columns} showProgress={showProgress} contractActions={contractActions} loading={loading} error={Boolean(listError)}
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
    emptyText={emptyText}
    pagination={listError ? false : undefined}
    onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
    expandable={{
      expandedRowRender: renderDetails,
    }}
  />;
  return (
    <section className="ui-stack">
      {!mobile && recoveryNotice?.content}
      <ErrorBanner error={error} onRetry={() => void load()} />
      <ErrorBanner error={employeeError ? { ...employeeError, message: `员工目录加载失败：${employeeError.message}` } : null} onRetry={() => { void reloadEmployees().catch(() => undefined); }} />
      <ErrorBanner error={totalsError ? { ...totalsError, message: `合计加载失败：${totalsError.message}` } : null} onRetry={() => void load()} />

      {mobile ? <ListPanelCard title="分期与回款" createAction={overdueAction}
        activeFilterCount={Number(Boolean(status))} filterClassName="business-ledger-filters"
        primaryControl={search} periodControl={datePicker} sortAction={sort}
        exportAction={exportAction} stats={<>{filterTag}{stats}</>}>{table}</ListPanelCard>
        : <DesktopLedger title="分期合约" className="contract-list" total={loading || listError ? undefined : pageTotal}
          metrics={stats}>
          <DesktopToolbar criteria={<>{search}{datePicker}</>} tools={<>{sort}{exportAction}</>} />
          {filterTag}
          {table}
        </DesktopLedger>}

      {!mobile && <FeatureModal
        presentation="detail"
        wrapClassName="contract-detail-design"
        title={showContractNo ? `合约详情 · ${rows.find(row => row.id === detailContractId)?.inst_no ?? ""}` : "合约详情"}
        open={detailContractId !== null && rows.some((row) => row.id === detailContractId)}
        onCancel={() => setDetailContractId(null)}
        width={940}
        destroyOnHidden
        footer={<>
          <Button onClick={() => setDetailContractId(null)}>关闭</Button>
          {(() => {
            const contract = rows.find((row) => row.id === detailContractId);
            const pay = contract && contractActions(contract).find((action) => action.key === "pay");
            return contract && pay ? <PermissionButton permission="installment.pay"
              type="primary" disabled={pay.disabled} onClick={() => { setDetailContractId(null); pay.run(); }}>分期收款</PermissionButton> : null;
          })()}
        </>}
      >{(() => {
        const contract = rows.find((row) => row.id === detailContractId);
        if (!contract) return null;
        return <>
          <div className="contract-detail-design__summary">
            <div><span>还款客户</span><strong>{contract.order.party_customers?.map((party) => party.name).join("、") || contract.order.party_name || "—"}</strong></div>
            <div><span>总应收</span><strong><MoneyText value={contract.total_receivable} /></strong></div>
            <div><span>已收金额</span><strong><MoneyText value={contract.paid_amount} /></strong></div>
            <div><span>剩余应收</span><strong><MoneyText value={contract.remaining_receivable} /></strong></div>
          </div>
          {renderDetails(contract)}
        </>;
      })()}</FeatureModal>}
      {!mobile && active && can("order.read") && detailOrderId !== null && <OrderDetailDialog orderId={detailOrderId}
        onClose={() => setDetailOrderId(null)} onChanged={load} />}
      <ContractModals controller={controller} />
    </section>
  );
}

export function InstallmentsPanel({ refreshKey = 0, initialStatus, active = true, overdueAction }: { refreshKey?: number; initialStatus?: string; active?: boolean; overdueAction?: ReactNode }) {
  // refreshKey：外部建单/标记逾期生成新合约后由上层递增，触发合约列表重拉。
  return <ContractTable contractType="STOCK_SALE" reloadKey={refreshKey} initialStatus={initialStatus === "PENDING" ? "ACTIVE" : initialStatus} active={active} overdueAction={overdueAction} />;
}

