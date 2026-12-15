import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { useMemo, useState } from "react";
import { indexEmployeeNames, operatorNamesById } from "../../shared/lib/operatorDisplay";
/** 资金对账 Tab：对账记录列表、创建与处理。 */
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { StatRow, DataTable, ErrorBanner, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { configurableLabel } from "../../shared/lib/optionSets";
import { RECONCILIATION_STATUS_LABEL } from "../../shared/lib/labels";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { Reconciliation } from "../../shared/api/types/finance";

import { ConvertCalibrationModal } from "./ConvertCalibrationModal";
import { CalibrationCorrectionModal, CalibrationHistory } from "./CalibrationCorrectionModal";
import { AccountCheckPanel } from "./AccountCheckPanel";

const OPERATION_LABEL: Record<string, string> = { CREATE: "创建", RESOLVE: "核销", CALIBRATE: "转为校准" };

export function ReconciliationTab({ ctrl, active }: { active: boolean; ctrl: Pick<FinancePageController, "load" | "reconciliations" | "pools" | "allEmployees" | "openReconciliation" | "reconciliationsLoading" | "reconciliationsReady" | "reconciliationsError" | "reloadReconciliations" | "fundsReady" | "setResolveTarget" | "reconciliationsPaging" | "setReconciliationsPage"> }) {
  const { reconciliations, pools, allEmployees, openReconciliation, reconciliationsLoading, reconciliationsReady, reconciliationsError, reloadReconciliations, fundsReady } = ctrl;
  const [conversion, setConversion] = useState<Reconciliation | null>(null);
  const [correction, setCorrection] = useState<Reconciliation | null>(null);
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { can } = useSession();
  const reconciliationUnavailable = !reconciliationsReady || Boolean(reconciliationsError);
  const { arrange: arrangeReconciliationColumns } = useListViewColumns("RECONCILIATIONS");
  const reconciliationColumns: ColumnsType<Reconciliation> = [
    { title: "资金账户", key: "pool", render: (_v, row) => {
      const poolName = fundsReady ? pools.find((item) => item.id === row.pool_id)?.name : undefined;
      const current = poolName ?? `账户 ${row.pool_id}`;
      return row.account_label && row.account_label !== poolName
        ? <><span>{current}</span>（<span>{row.account_label}</span>）</>
        : current;
    } },
    { title: "对账日期", dataIndex: "reconciled_on" },
    { title: "系统余额", key: "system_balance", align: "right", render: (_v, row) => <MoneyText value={row.system_balance} /> },
    { title: "账面余额", key: "statement_balance", align: "right", render: (_v, row) => <CalibrationHistory row={row} /> },
    { title: "差异", key: "difference", align: "right", render: (_v, row) => <MoneyText value={row.effective_difference ?? row.difference} /> },
    { title: "状态", dataIndex: "status", render: (v: string, row) => <StatusTag status={v} label={row.adjust_balance ? "已校准" : row.auto_matched ? "已对平" : configurableLabel("RECONCILIATION_STATUS", v, RECONCILIATION_STATUS_LABEL)} /> },
    { title: "操作人", dataIndex: "operator", render: (v: string | null | undefined) => v || "—" },
    {
      title: "动作操作人",
      key: "operation_operators",
      render: (_v, row) => (row.operation_operators ?? []).map((operation) => {
        const names = operatorNamesById(operation.operator_user_ids, employeeNames);
        return `${OPERATION_LABEL[operation.operation_key] ?? operation.operation_key}：${names}`;
      }).join("；") || "—",
    },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space wrap size={2}>
          {row.adjust_balance && row.status === "RESOLVED" && (
            <PermissionButton permission="deposit.post" size="small"
              disabled={reconciliationsLoading || !fundsReady || !pools.some(pool => pool.id === row.pool_id && pool.status === "ACTIVE")}
              onClick={() => setCorrection(row)}>更正余额</PermissionButton>
          )}
          {row.status === "OPEN" && !row.adjust_balance && (
            <PermissionButton permission="deposit.post" size="small"
              disabled={reconciliationsLoading || !fundsReady || !pools.some(pool => pool.id === row.pool_id && pool.status === "ACTIVE")}
              onClick={() => setConversion(row)}>转为校准</PermissionButton>
          )}
          {row.status === "OPEN" ? (
            <PermissionButton permission="deposit.post" size="small" onClick={() => ctrl.setResolveTarget(row)}>核销</PermissionButton>
          ) : null}
        </Space>
      ),
    },
  ];
  const mobile = useH5Viewport();
  const pageCount = (test: (row: Reconciliation) => boolean) =>
    reconciliationUnavailable || reconciliationsLoading ? null : String(reconciliations.filter(test).length);
  return (
    <>
    <AccountCheckPanel active={active} />
    <ListPanelCard desktopLayout="summary" stats={!mobile && <StatRow illustrations={[["check", "green"], ["clock", "orange"], ["shield", "blue"], ["wallet", "green"]]} items={[
        { label: "已对平", kind: "count", hint: "仅统计当前分页中的记录，翻页后随列表更新。", amount: pageCount(row => Boolean(row.auto_matched)) },
        { label: "未核销", kind: "count", hint: "仅统计当前分页中的记录，翻页后随列表更新。", amount: pageCount(row => row.status === "OPEN") },
        { label: "已核销", kind: "count", hint: "仅统计当前分页中的记录，翻页后随列表更新。", amount: pageCount(row => row.status === "RESOLVED" && !row.auto_matched && !row.adjust_balance) },
        { label: "已校准", kind: "count", hint: "当前分页中已将差额计入余额的记录。", amount: pageCount(row => Boolean(row.adjust_balance)) },
      ]} />} title="资金对账" showH5Title createAction={<PermissionButton permission="deposit.post" type="primary" disabled={reconciliationUnavailable || !fundsReady} onClick={openReconciliation}>新增对账</PermissionButton>}>
      <ErrorBanner error={reconciliationsError} onRetry={() => void reloadReconciliations()} retrying={reconciliationsLoading} />
      <DataTable<Reconciliation>
        loadFailed={Boolean(reconciliationsError)}
        h5Summary={["pool", "status", "difference", "reconciled_on"]}
        columns={arrangeReconciliationColumns(reconciliationColumns).filter((column) => column.key !== "actions" || can("deposit.post"))}
        rows={reconciliationUnavailable ? [] : reconciliations}
        controlledPaging
        page={ctrl.reconciliationsPaging.page}
        pageSize={ctrl.reconciliationsPaging.pageSize}
        total={reconciliationUnavailable ? 0 : ctrl.reconciliationsPaging.total}
        emptyText={reconciliationUnavailable ? "资金对账数据不可用，请点击重新加载" : "暂无对账记录"}
        loading={reconciliationsLoading}
        pagination={reconciliationsError ? false : undefined}
        onPageChange={ctrl.setReconciliationsPage}
      />
    </ListPanelCard>
    {conversion && <ConvertCalibrationModal key={conversion.id} row={conversion}
      onClose={() => setConversion(null)} load={ctrl.load} />}
    {correction && <CalibrationCorrectionModal key={correction.id} row={correction}
      onClose={() => setCorrection(null)} load={ctrl.load} />}
    </>
  );
}
