import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { useMemo } from "react";
import { indexEmployeeNames, operatorNamesById } from "../../shared/lib/operatorDisplay";
/** 资金对账 Tab：对账记录列表、创建与处理。 */
import { Space, Tooltip } from "antd";
import type { ColumnsType } from "antd/es/table";
import { DataTable, ErrorBanner, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { configurableLabel } from "../../shared/lib/optionSets";
import { RECONCILIATION_STATUS_LABEL } from "../../shared/lib/labels";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { Reconciliation } from "../../shared/api/types/finance";

const OPERATION_LABEL: Record<string, string> = { CREATE: "创建", RESOLVE: "核销" };

export function ReconciliationTab({ ctrl }: { ctrl: Pick<FinancePageController, "reconciliations" | "pools" | "allEmployees" | "openReconciliation" | "reconciliationsLoading" | "reconciliationsReady" | "reconciliationsError" | "reloadReconciliations" | "fundsReady" | "setResolveTarget" | "reconciliationsPaging" | "setReconciliationsPage"> }) {
  const { reconciliations, pools, allEmployees, openReconciliation, reconciliationsLoading, reconciliationsReady, reconciliationsError, reloadReconciliations, fundsReady } = ctrl;
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { can } = useSession();
  const reconciliationUnavailable = !reconciliationsReady || Boolean(reconciliationsError);
  const { arrange: arrangeReconciliationColumns } = useListViewColumns("RECONCILIATIONS");
  const reconciliationColumns: ColumnsType<Reconciliation> = [
    { title: "资金账户", key: "pool", render: (_v, row) => {
      const poolName = fundsReady ? pools.find((item) => item.id === row.pool_id)?.name : undefined;
      const current = poolName ?? row.pool_id;
      return row.account_label && row.account_label !== poolName
        ? <><span>{current}</span>（<span>{row.account_label}</span>）</>
        : current;
    } },
    { title: "对账日期", dataIndex: "reconciled_on" },
    { title: <Tooltip title="创建对账时，截至对账日期已入账流水的累计净额">系统余额</Tooltip>, key: "system_balance", align: "right", render: (_v, row) => <MoneyText value={row.system_balance} /> },
    { title: "账面余额", key: "statement_balance", align: "right", render: (_v, row) => <MoneyText value={row.statement_balance} /> },
    { title: "差异", key: "difference", align: "right", render: (_v, row) => <MoneyText value={row.difference} /> },
    { title: "状态", dataIndex: "status", render: (v: string, row) => <StatusTag status={v} label={row.auto_matched ? "已对平" : configurableLabel("RECONCILIATION_STATUS", v, RECONCILIATION_STATUS_LABEL)} /> },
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
        <Space size={2}>
          {row.status === "OPEN" ? (
            <PermissionButton permission="deposit.post" size="small" onClick={() => ctrl.setResolveTarget(row)}>核销</PermissionButton>
          ) : null}
        </Space>
      ),
    },
  ];
  return (
    <ListPanelCard title="资金对账" showMobileTitle createAction={<PermissionButton permission="deposit.post" type="primary" disabled={reconciliationUnavailable || !fundsReady} onClick={openReconciliation}>新增对账</PermissionButton>}>
      <ErrorBanner error={reconciliationsError} onRetry={() => void reloadReconciliations()} retrying={reconciliationsLoading} />
      <DataTable<Reconciliation>
        mobileSummary={["pool", "status", "difference", "reconciled_on"]}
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
  );
}
