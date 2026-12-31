import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import dayjs from "dayjs";
import { BusinessPeriodPicker } from "@/shared/ui/BusinessPeriodPicker";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import "../shared/CashflowCells.css";
import "./reconciliation.css";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { ExclamationCircleOutlined, ProfileOutlined } from "@ant-design/icons";
import { FinanceRecordScope } from "../shared/financeRecordScope";
import { ReconciliationAgeDetails, ReconciliationAgingChart } from "./ReconciliationAgingChart";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { usePoolIndex } from "../shared/usePoolIndex";
import { ProofGallery } from "../shared/ProofGallery";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5FinanceList, h5FinancePagination, h5FinanceRecordLayout } from "@h5/finance/shared/H5FinanceReport";
import { H5ReconciliationDifference, H5ReconciliationHistory } from "@h5/finance/reconciliation/H5Reconciliation";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useContext, useMemo, useState } from "react";
import { indexEmployeeNames, operatorNamesById } from "../../shared/lib/operatorDisplay";
/** 资金对账 Tab：对账记录列表、创建与处理。 */
import { Segmented, Space } from "antd";
import { useInRouterContext, useLocation, useSearchParams } from "react-router-dom";
import { ProofCheckPanel } from "./ProofCheckPanel";
import type { ColumnsType } from "antd/es/table";
import { StatRow, DataTable, ErrorBanner, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { RECONCILIATION_STATUS_LABEL } from "../../shared/lib/labels";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { Reconciliation } from "../../shared/api/types/finance";

import { ConvertCalibrationModal } from "./modals/ConvertCalibrationModal";
import { CalibrationCorrectionModal, CalibrationHistory } from "./modals/CalibrationCorrectionModal";
import { AccountCheckPanel } from "./AccountCheckPanel";

const OPERATION_LABEL: Record<string, string> = { CREATE: "创建", RESOLVE: "核销", CALIBRATE: "转为校准" };

function ReconciliationHistory({ row, names }: { row: Reconciliation; names: ReturnType<typeof indexEmployeeNames> }) {
  const [expanded, setExpanded] = useState(false);
  const entries = (row.operation_operators ?? []).map(op => ({
    key: op.operation_key, time: op.occurred_at, operator: operatorNamesById(op.operator_user_ids, names)
      || (op.operation_key === "CREATE" ? row.operator : ["RESOLVE", "CALIBRATE"].includes(op.operation_key) ? row.resolved_by : null)
      || "—",
  }));
  if (!entries.some(item => item.key === "CREATE")) {
    entries.unshift({ key: "CREATE", time: row.created_at ?? "", operator: row.operator || "—" });
  }
  if ((row.resolved_at || row.resolution_reason) && !entries.some(item => ["RESOLVE", "CALIBRATE"].includes(item.key))) {
    entries.push({ key: row.adjust_balance ? "CALIBRATE" : "RESOLVE", time: row.resolved_at ?? "", operator: row.resolved_by || "—" });
  }
  entries.reverse().sort((a, b) => (Date.parse(b.time) || 0) - (Date.parse(a.time) || 0));
  const legacy = row.historical_reason ?? (row.registration_reason === undefined && row.resolution_reason === undefined ? row.reason : null);
  return <div>
    {entries.slice(0, expanded ? entries.length : 1).map(({ key, time, operator }, index) => <div key={index}>
      <span>{OPERATION_LABEL[key] ?? key}：{operator}</span>{time && <> · {formatDateTimeMinute(time)}</>}
      {key === "CREATE" && <div>登记原因：{row.registration_reason || "未留存"}</div>}
      {key === "CREATE" && legacy && <div>历史原文：{legacy}</div>}
      {key === "RESOLVE" && <div>核销说明：{row.resolution_reason || "未留存"}</div>}
    </div>)}
    {entries.length > 1 && <button type="button" className="funds-detail-link" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "收起记录" : `展开其余 ${entries.length - 1} 条`}</button>}
  </div>;
}

function reconciliationStatus(row: Reconciliation) {
  if (row.adjust_balance) return { label: "已校准", color: "processing" };
  if (row.auto_matched) return { label: "已对平", color: "success" };
  return {
    label: configurableLabel("RECONCILIATION_STATUS", row.status, RECONCILIATION_STATUS_LABEL),
    color: row.status === "OPEN" ? "warning" : undefined,
  };
}

type TabProps = Parameters<typeof AccountReconciliation>[0];

export function ReconciliationTab(props: TabProps) {
  const { can } = useSession();
  const record = useContext(FinanceRecordScope);
  const routed = useInRouterContext();
  if (!routed || props.pendingOnly || record || !can("finance.read") || !can("reconciliation.read")
    || !(can("cashflow.read") || can("cashflow.read.studio"))) return <AccountReconciliation {...props} />;
  return <ReconciliationSwitch {...props} />;
}

function ReconciliationSwitch(props: TabProps) {
  const [query, setQuery] = useSearchParams();
  const { state } = useLocation();
  const { dataOwnerKey } = useSession();
  const proof = query.get("proof");
  function switchPanel(show: boolean) {
    const next = new URLSearchParams(query);
    if (show) next.set("proof", "all");
    else { next.delete("proof"); next.delete("reviewed"); }
    next.set("tab", "reconciliations");
    setQuery(next, { replace: true, state });
  }
  return <>
    <Segmented className="proof-check__switch" value={proof ? "凭证核对" : "账户核对"}
      options={["账户核对", "凭证核对"]} onChange={value => switchPanel(value === "凭证核对")} />
    {proof ? props.active && <ProofCheckPanel key={dataOwnerKey + proof + query.get("reviewed")} initialReviewed={query.get("reviewed") === "1"} number={proof === "all" ? undefined : proof}
      clear={() => switchPanel(true)} /> : <AccountReconciliation {...props} />}
  </>;
}

function AccountReconciliation({ ctrl, active, pendingOnly }: { pendingOnly?: boolean; active: boolean; ctrl: Pick<FinancePageController["reconciliation"], "load" | "overview" | "reconciliations" | "pools" | "allEmployees" | "openReconciliation" | "reconciliationsLoading" | "reconciliationsReady" | "reconciliationsError" | "loadReconciliations" | "fundsReady" | "resolveTarget" | "setResolveTarget" | "reconciliationsPaging" | "checkAccount" | "setCheckAccount" | "checkState" | "checkTotals" | "setCheckState" | "setReconciliationsPage"> }) {
  const { reconciliations, pools, allEmployees, openReconciliation, reconciliationsLoading, reconciliationsReady, reconciliationsError, loadReconciliations, fundsReady } = ctrl;
  const [age, setAge] = useState<number>();
  const [conversion, setConversion] = useState<Reconciliation | null>(null);
  const [correction, setCorrection] = useState<Reconciliation | null>(null);
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { poolNames, activePoolIds } = usePoolIndex(pools);
  const { can } = useSession();
  const mobile = useH5Viewport();
  const [checked, setChecked] = useState(false);
  const [originPool, setOriginPool] = useState<number>();
  const recordId = useContext(FinanceRecordScope);
  const reconciliationUnavailable = !reconciliationsReady || Boolean(reconciliationsError);
  const { arrange: arrangeReconciliationColumns, isVisible } = useListViewColumns("RECONCILIATIONS");
  const proof = (row: Reconciliation) => <ProofGallery entityType="reconciliation" entityId={String(row.id)} permission="reconciliation.read" label="凭证" />;
  const reconciliationColumns: ColumnsType<Reconciliation> = [
    { title: "资金账户", key: "pool", render: (_v, row) => {
      const poolName = fundsReady ? poolNames.get(row.pool_id) : undefined;
      const current = poolName ?? `账户 ${row.pool_id}`;
      const label = row.account_label && row.account_label !== poolName
        ? <><span>{current}</span>（<span>{row.account_label}</span>）</>
        : current;
      return mobile ? <><IndicatorArt inline kind="account" className="h5-reconciliation-wallet" />{label}</> : label;
    } },
    { title: mobile ? "日期" : "对账日期", dataIndex: "reconciled_on",
      render: (v: string, row) => mobile ? <span>{v} {isVisible("proof_files") && proof(row)}</span> : v },
    { title: "对账凭证", key: "proof_files", width: 112, render: (_v, row) => proof(row) },
    { title: "系统余额", key: "system_balance", align: "right", width: mobile ? undefined : 132, render: (_v, row) => <MoneyText value={row.system_balance} /> },
    { title: "账面余额", key: "statement_balance", align: "right", width: mobile ? undefined : 132, render: (_v, row) => <CalibrationHistory row={row} /> },
    { title: "差异", key: "difference", align: "right", width: mobile ? undefined : 132, render: (_v, row) => {
      const value = row.effective_difference ?? row.difference;
      return mobile ? <H5ReconciliationDifference value={value} /> : <MoneyText tone="auto" value={value} />;
    } },
    { title: "状态", dataIndex: "status", render: (_v, row) => {
      const { label, color } = reconciliationStatus(row);
      return <StatusTag status={row.status} color={mobile ? color : color ?? (row.status === "RESOLVED" ? "success" : undefined)} label={label} />;
    } },
    { title: "操作人", dataIndex: "operator", render: (v: string | null | undefined) => v || "—" },
    {
      title: mobile ? "动作明细" : "动作操作人",
      key: "operation_operators",
      render: (_v, row) => {
        if (!mobile) return <ReconciliationHistory row={row} names={employeeNames} />;
        const operations = row.operation_operators?.map(operation => ({
          action: OPERATION_LABEL[operation.operation_key] ?? operation.operation_key,
          time: operation.occurred_at,
          operator: operatorNamesById(operation.operator_user_ids, employeeNames),
        }));
        const legacy = row.historical_reason ?? (row.registration_reason === undefined && row.resolution_reason === undefined ? row.reason : null);
        return <><details><summary>处理记录</summary>
          <p>登记 · {formatDateTimeMinute(row.created_at)} · {row.operator || "—"}<br />登记原因：{row.registration_reason || "未留存"}</p>
          {(row.resolved_at || row.resolution_reason) && <p>{row.adjust_balance ? "转为校准" : "核销"} · {formatDateTimeMinute(row.resolved_at)} · {row.resolved_by || "—"}
            {!row.adjust_balance && <><br />核销说明：{row.resolution_reason || "未留存"}</>}</p>}
          {legacy && <p>历史原文：{legacy}</p>}
        </details>{operations?.length ? <H5ReconciliationHistory rows={operations} /> : null}</>;
      },
    },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => {
        const open = row.status === "OPEN";
        const correctable = row.adjust_balance && row.status === "RESOLVED";
        if (!open && !correctable) return null;
        const disabled = reconciliationsLoading || !fundsReady || !activePoolIds.has(row.pool_id);
        return <Space wrap={mobile} size={mobile ? 2 : "small"} className="reconciliation-actions">
          {correctable && <PermissionButton permission="reconciliation.correct" size="small" disabled={disabled}
            onClick={() => setCorrection(row)}>更正余额</PermissionButton>}
          {open && !row.adjust_balance && <PermissionButton permission="reconciliation.calibrate" size="small" disabled={disabled}
            onClick={() => setConversion(row)}>转为校准</PermissionButton>}
          {open && (
            <PermissionButton permission="reconciliation.resolve" size="small" onClick={() => ctrl.setResolveTarget(row)}>核销</PermissionButton>
          )}
        </Space>;
      },
    },
  ];
  const columns = arrangeReconciliationColumns(reconciliationColumns).filter(column => !mobile || column.key !== "proof_files").filter(column => column.key !== "actions" || can("reconciliation.correct") || can("reconciliation.calibrate") || can("reconciliation.resolve"));
  const visible = visibleFieldKeys(columns);
  const { page, pageSize, total } = ctrl.reconciliationsPaging;
  const create = <ListActionButton permission={can("reconciliation.create") ? "reconciliation.create" : "reconciliation.calibrate"}
    disabled={reconciliationUnavailable || reconciliationsLoading || !fundsReady} onClick={openReconciliation}>{can("reconciliation.create") ? "新增对账" : "校准余额"}</ListActionButton>;
  const scope = ctrl.checkAccount;
  const filtered = !mobile && !pendingOnly && !recordId && Boolean(scope || ctrl.checkState);
  function resetFilters() {
    ctrl.setCheckAccount(undefined);
    ctrl.setCheckState(undefined);
  }
  function returnToCheck() {
    const link = document.querySelector<HTMLButtonElement>(`[data-check-pool="${originPool}"]`);
    const target = link?.closest(".ant-collapse-item") ?? document.querySelector(".account-check-panel");
    target?.scrollIntoView({ block: "center" });
    link?.focus({ preventScroll: true });
  }
  const table = <DataTable<Reconciliation>
    loadFailed={Boolean(reconciliationsError)}
    {...(mobile ? h5FinanceRecordLayout(columns, ["pool", "status", "difference", "reconciled_on"]) : { columns })}
    h5DefaultOpen={row => row.id === recordId}
    rows={reconciliationUnavailable ? [] : reconciliations}
    controlledPaging page={page} pageSize={pageSize} total={reconciliationUnavailable ? 0 : total}
    emptyText={reconciliationsError ? "资金对账数据不可用，请点击重新加载" : recordId ? "未找到这条对账记录" : filtered ? "没有符合条件的记录" : "暂无对账记录"}
    loading={reconciliationsLoading && (!reconciliationsReady || reconciliations.length > 0)}
    pagination={reconciliationsError ? false : mobile ? h5FinancePagination(page, pageSize, total) : undefined}
    onPageChange={ctrl.setReconciliationsPage}
  />;
  const openSummary = !pendingOnly && !reconciliationUnavailable && visible.has("difference") && visible.has("status") && ctrl.checkTotals?.difference != null &&
        <div className={mobile ? "h5-reconciliation-open" : "finance-detail-context"} role="group" aria-label="当前范围未核销摘要">
          <span>{mobile && <ExclamationCircleOutlined aria-hidden />}未核销 {ctrl.checkTotals.open} 笔 · 逐笔差额绝对值合计</span>
          {recordId ? <MoneyText value={ctrl.checkTotals.difference} yuan /> :
            <button type="button" className="funds-detail-link" onClick={() => ctrl.setCheckState("open")}><MoneyText value={ctrl.checkTotals.difference} yuan /></button>}
        </div>;
  const aging = openSummary && ctrl.checkTotals?.aging && (mobile || ctrl.checkTotals.aging.some(bucket => bucket.count > 0)) &&
    <ReconciliationAgingChart key={JSON.stringify(ctrl.checkAccount)}
      buckets={ctrl.checkTotals.aging} onSelect={setAge} />;
  const summary = !pendingOnly && visible.has("difference") && visible.has("status") && (
    <ChartRegion loading={!reconciliationsReady && !reconciliationsError} height={mobile ? 312 : 258}>
      {openSummary}{aging}
    </ChartRegion>
  );
  const states = { matched: "已对平", open: "未核销", resolved: "已核销", calibrated: "已校准" } as const;
  const stateKeys = Object.keys(states) as (keyof typeof states)[];
  const showTable = reconciliationsReady || reconciliationsError || pendingOnly || !summary;
  const filters = !mobile && !pendingOnly && !recordId && <>
    <ToolbarSelect aria-label="对账资金账户" placeholder="全部资金账户" allowClear showSearch optionFilterProp="label"
      disabled={!fundsReady} value={scope?.id} options={Array.from(poolNames, ([value, label]) => ({ value, label }))}
      onChange={id => ctrl.setCheckAccount(id == null && !scope?.start ? undefined : { ...scope, id, name: poolNames.get(id) })} />
    <BusinessPeriodPicker label="对账日期区间" value={scope?.start && scope.end ? [dayjs(scope.start), dayjs(scope.end)] : null}
      onChange={dates => ctrl.setCheckAccount(!dates && scope?.id == null ? undefined : {
        ...scope, start: dates?.[0].format("YYYY-MM-DD"), end: dates?.[1].format("YYYY-MM-DD"),
      })} />
    <ToolbarSelect aria-label="对账状态" placeholder="全部状态" allowClear value={ctrl.checkState}
      options={stateKeys.map(value => ({ value, label: states[value] }))} onChange={value => ctrl.setCheckState(value)} />
    {filtered && <button type="button" className="funds-detail-link reconciliation-filter-action" onClick={resetFilters}>重置</button>}
    {originPool != null && <button type="button" className="funds-detail-link reconciliation-filter-action" onClick={returnToCheck}>返回账户核对</button>}
  </>;
  const panelTitle = pendingOnly ? "待核销对账记录" : "资金对账";
  const stats = pendingOnly ? <StatRow items={[
    { label: "待核销", icon: <FinanceMetricArt kind="open" />, kind: "count", amount: reconciliationUnavailable ? null : total },
    { label: "逐笔差额绝对值合计", icon: <IndicatorArt kind="difference" />, amount: reconciliationUnavailable ? null : ctrl.checkTotals?.difference },
  ]} /> : <StatRow className={mobile ? undefined : "reconciliation-stats"}
    items={stateKeys.map(key => ({
      label: states[key], icon: <FinanceMetricArt kind={key} />, kind: "count", amount: reconciliationUnavailable ? null : ctrl.checkTotals?.[key],
      pressed: mobile || recordId ? undefined : ctrl.checkState === key,
      onClick: recordId ? undefined : () => ctrl.setCheckState(ctrl.checkState === key ? undefined : key),
    }))} />;
  return (
    <>
    {!pendingOnly && !recordId && <AccountCheckPanel active={active} onSettled={setChecked} onTransferRepaired={ctrl.load} onAccount={account => {
      if (!mobile) {
        setOriginPool(account.id);
        ctrl.setCheckState(undefined);
      }
      ctrl.setCheckAccount(account);
      document.querySelector(".reconciliation-panel")?.scrollIntoView({ block: "start" });
    }} />}
    {(pendingOnly || recordId || checked) && <ListPanelCard className="reconciliation-panel" filters={filters} filterLayout="flex" desktopLayout="summary"
      stats={mobile && !pendingOnly ? <section className="h5-reconciliation-stats">{stats}</section> : stats}
      title={panelTitle} createAction={mobile ? undefined : create}>
      {mobile && ctrl.checkAccount && <div className="finance-detail-context"><strong>{ctrl.checkAccount.name ?? "全部资金账户"} · {scope?.start ? `${scope.start} 至 ${scope.end}` : "全部日期"}</strong>
        <button type="button" className="funds-detail-link" onClick={() => ctrl.setCheckAccount(undefined)}>查看全部账户和日期</button></div>}
      {mobile && ctrl.checkState && <div className="finance-detail-context"><strong>当前筛选：{states[ctrl.checkState]}</strong>
        <button type="button" className="funds-detail-link" onClick={() => ctrl.setCheckState(undefined)}>查看全部状态</button></div>}
      <ErrorBanner error={reconciliationsError} onRetry={() => void loadReconciliations()} retrying={reconciliationsLoading} />
      {mobile ? <H5FinanceList className="h5-reconciliation-list" icon={<ProfileOutlined aria-hidden />} title={panelTitle} unit="笔"
        count={pendingOnly || reconciliationUnavailable ? null : total} extra={create}>
        {summary}
        {showTable && table}
      </H5FinanceList> : <>{summary}{showTable && table}</>}
    </ListPanelCard>}
    {age != null && !pendingOnly && visible.has("difference") && visible.has("status") &&
      <ReconciliationAgeDetails key={JSON.stringify([age, scope, recordId])} age={age} scope={scope}
        columns={columns} processing={Boolean(conversion || ctrl.resolveTarget)}
        close={() => setAge(undefined)} />}
    {conversion && <ConvertCalibrationModal key={conversion.id} row={conversion}
      onClose={() => setConversion(null)} load={ctrl.load} />}
    {correction && <CalibrationCorrectionModal key={correction.id} row={correction}
      onClose={() => setCorrection(null)} load={ctrl.load} />}
    </>
  );
}
