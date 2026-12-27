import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { ExclamationCircleOutlined, ProfileOutlined, WalletOutlined } from "@ant-design/icons";
import { FinanceRecordScope } from "../shared/financeRecordScope";
import { ReconciliationAgingChart } from "./ReconciliationAgingChart";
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
import { Space } from "antd";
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

function reconciliationStatus(row: Reconciliation) {
  if (row.adjust_balance) return { label: "已校准", color: "processing" };
  if (row.auto_matched) return { label: "已对平", color: "success" };
  return {
    label: configurableLabel("RECONCILIATION_STATUS", row.status, RECONCILIATION_STATUS_LABEL),
    color: row.status === "OPEN" ? "warning" : undefined,
  };
}

export function ReconciliationTab({ ctrl, active, pendingOnly }: { pendingOnly?: boolean; active: boolean; ctrl: Pick<FinancePageController["reconciliation"], "load" | "overview" | "reconciliations" | "pools" | "allEmployees" | "openReconciliation" | "reconciliationsLoading" | "reconciliationsReady" | "reconciliationsError" | "loadReconciliations" | "fundsReady" | "setResolveTarget" | "reconciliationsPaging" | "checkAccount" | "setCheckAccount" | "checkState" | "checkTotals" | "setCheckState" | "setReconciliationsPage"> }) {
  const { reconciliations, pools, allEmployees, openReconciliation, reconciliationsLoading, reconciliationsReady, reconciliationsError, loadReconciliations, fundsReady } = ctrl;
  const [conversion, setConversion] = useState<Reconciliation | null>(null);
  const [correction, setCorrection] = useState<Reconciliation | null>(null);
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { poolNames, activePoolIds } = usePoolIndex(pools);
  const { can } = useSession();
  const mobile = useH5Viewport();
  const recordId = useContext(FinanceRecordScope);
  const reconciliationUnavailable = !reconciliationsReady || Boolean(reconciliationsError);
  const { arrange: arrangeReconciliationColumns } = useListViewColumns("RECONCILIATIONS");
  const reconciliationColumns: ColumnsType<Reconciliation> = [
    { title: "资金账户", key: "pool", render: (_v, row) => {
      const poolName = fundsReady ? poolNames.get(row.pool_id) : undefined;
      const current = poolName ?? `账户 ${row.pool_id}`;
      const label = row.account_label && row.account_label !== poolName
        ? <><span>{current}</span>（<span>{row.account_label}</span>）</>
        : current;
      return mobile ? <><WalletOutlined className="h5-reconciliation-wallet" aria-hidden />{label}</> : label;
    } },
    { title: mobile ? "日期" : "对账日期", dataIndex: "reconciled_on",
      render: (v: string, row) => <span>{v} <ProofGallery entityType="reconciliation" entityId={String(row.id)} permission="reconciliation.read" label="凭证" /></span> },
    { title: "系统余额", key: "system_balance", align: "right", render: (_v, row) => <MoneyText value={row.system_balance} /> },
    { title: "账面余额", key: "statement_balance", align: "right", render: (_v, row) => <CalibrationHistory row={row} /> },
    { title: "差异", key: "difference", align: "right", render: (_v, row) => {
      const value = row.effective_difference ?? row.difference;
      return mobile ? <H5ReconciliationDifference value={value} /> : <MoneyText value={value} />;
    } },
    { title: "状态", dataIndex: "status", render: (_v, row) => {
      const { label, color } = reconciliationStatus(row);
      return <StatusTag status={row.status} color={mobile ? color : undefined} label={label} />;
    } },
    { title: "操作人", dataIndex: "operator", render: (v: string | null | undefined) => v || "—" },
    {
      title: mobile ? "动作明细" : "动作操作人",
      key: "operation_operators",
      render: (_v, row) => {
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
        </details>{operations?.length ? mobile ? <H5ReconciliationHistory rows={operations} /> :
          operations.map(item => `${item.action}：${item.operator}`).join("；") : null}</>;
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
        return <Space wrap size={2}>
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
  const columns = arrangeReconciliationColumns(reconciliationColumns).filter(column => column.key !== "actions" || can("reconciliation.correct") || can("reconciliation.calibrate") || can("reconciliation.resolve"));
  const visible = visibleFieldKeys(columns);
  const { page, pageSize, total } = ctrl.reconciliationsPaging;
  const create = <ListActionButton permission={can("reconciliation.create") ? "reconciliation.create" : "reconciliation.calibrate"}
    disabled={reconciliationUnavailable || !fundsReady} onClick={openReconciliation}>{can("reconciliation.create") ? "新增对账" : "校准余额"}</ListActionButton>;
  const table = <DataTable<Reconciliation>
    loadFailed={Boolean(reconciliationsError)}
    {...(mobile ? h5FinanceRecordLayout(columns, ["pool", "status", "difference", "reconciled_on"]) : { columns })}
    h5DefaultOpen={row => row.id === recordId}
    rows={reconciliationUnavailable ? [] : reconciliations}
    controlledPaging page={page} pageSize={pageSize} total={reconciliationUnavailable ? 0 : total}
    emptyText={reconciliationsError ? "资金对账数据不可用，请点击重新加载" : recordId ? "未找到这条对账记录" : "暂无对账记录"}
    loading={reconciliationsLoading}
    pagination={reconciliationsError ? false : mobile ? h5FinancePagination(page, pageSize, total) : undefined}
    onPageChange={ctrl.setReconciliationsPage}
  />;
  const openSummary = !pendingOnly && !reconciliationUnavailable && visible.has("difference") && visible.has("status") && ctrl.checkTotals?.difference != null &&
        <div className={mobile ? "h5-reconciliation-open" : "finance-detail-context"} role="group" aria-label="当前范围未核销摘要">
          <span>{mobile && <ExclamationCircleOutlined aria-hidden />}未核销 {ctrl.checkTotals.open} 笔 · 逐笔差额绝对值合计</span>
          {recordId ? <MoneyText value={ctrl.checkTotals.difference} yuan /> :
            <button type="button" className="funds-detail-link" onClick={() => ctrl.setCheckState("open")}><MoneyText value={ctrl.checkTotals.difference} yuan /></button>}
        </div>;
  const aging = openSummary && ctrl.checkTotals?.aging && (mobile || ctrl.checkTotals.aging.length > 0) &&
    <ReconciliationAgingChart key={JSON.stringify(ctrl.checkAccount)}
      buckets={ctrl.checkTotals.aging} scope={ctrl.checkAccount} />;
  const summary = !pendingOnly && visible.has("difference") && visible.has("status") && (
    <ChartRegion loading={!reconciliationsReady && !reconciliationsError} height={mobile ? 312 : 258}>
      {openSummary}{aging}
    </ChartRegion>
  );
  const states = { matched: "已对平", open: "未核销", resolved: "已核销", calibrated: "已校准" } as const;
  const stateKeys = Object.keys(states) as (keyof typeof states)[];
  const panelTitle = pendingOnly ? "待核销对账记录" : "资金对账";
  const stats = pendingOnly ? <StatRow items={[
    { label: "待核销", kind: "count", amount: reconciliationUnavailable ? null : total },
    { label: "逐笔差额绝对值合计", amount: reconciliationUnavailable ? null : ctrl.checkTotals?.difference },
  ]} /> : <StatRow illustrations={[["check", "green"], ["clock", "orange"], ["shield", "blue"], ["wallet", "green"]]}
    items={stateKeys.map(key => ({
      label: states[key], kind: "count", amount: reconciliationUnavailable ? null : ctrl.checkTotals?.[key],
      onClick: recordId ? undefined : () => ctrl.setCheckState(ctrl.checkState === key ? undefined : key),
    }))} />;
  return (
    <>
    {!pendingOnly && !recordId && <AccountCheckPanel active={active} onTransferRepaired={ctrl.load} onAccount={account => {
      ctrl.setCheckAccount(account);
      document.querySelector(".reconciliation-panel")?.scrollIntoView({ block: "start" });
    }} />}
    <ListPanelCard className="reconciliation-panel" desktopLayout="summary"
      stats={mobile && !pendingOnly ? <section className="h5-reconciliation-stats">{stats}</section> : stats}
      title={panelTitle} createAction={mobile ? undefined : create}>
      {ctrl.checkAccount && <div className="finance-detail-context"><strong>{ctrl.checkAccount.name} · {ctrl.checkAccount.start} 至 {ctrl.checkAccount.end}</strong>
        <button type="button" className="funds-detail-link" onClick={() => ctrl.setCheckAccount(undefined)}>查看全部账户和日期</button></div>}
      {ctrl.checkState && <div className="finance-detail-context"><strong>当前筛选：{states[ctrl.checkState]}</strong>
        <button type="button" className="funds-detail-link" onClick={() => ctrl.setCheckState(undefined)}>查看全部状态</button></div>}
      <ErrorBanner error={reconciliationsError} onRetry={() => void loadReconciliations()} retrying={reconciliationsLoading} />
      {mobile ? <H5FinanceList className="h5-reconciliation-list" icon={<ProfileOutlined aria-hidden />} title={panelTitle} unit="笔"
        count={pendingOnly || reconciliationUnavailable ? null : total} extra={create}>
        {summary}
        {table}
      </H5FinanceList> : <>{summary}{table}</>}
    </ListPanelCard>
    {conversion && <ConvertCalibrationModal key={conversion.id} row={conversion}
      onClose={() => setConversion(null)} load={ctrl.load} />}
    {correction && <CalibrationCorrectionModal key={correction.id} row={correction}
      onClose={() => setCorrection(null)} load={ctrl.load} />}
    </>
  );
}
