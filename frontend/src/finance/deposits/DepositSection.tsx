import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { useMemo, useState } from "react";
import { indexEmployeeNames, operatorNamesById } from "../../shared/lib/operatorDisplay";
/** 押金占用区块：押金明细与占用/释放/没收操作。 */
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { StatRow, DataTable, ErrorBanner, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "../../shared/lib/listColumns";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { Deposit } from "../../shared/api/types/finance";
import { PartyLinkModal } from "../../shared/forms/party-input/PartyLinkModal";
import { actionColumnWidth } from "../../shared/lib/actionColumnWidth";
import { depositsApi } from "../../shared/api/deposits.api";

const ACTION_LABEL = { HOLD: "占用", RETURN: "释放", LOSS: "损失", CANCEL: "取消" } as const;
const OPERATION_LABEL: Record<string, string> = { CREATE: "占用", RELEASE: "释放", LOSS: "损失", CANCEL: "取消", UPDATE: "最后编辑" };

export function DepositSection({ ctrl }: { ctrl: Pick<FinancePageController, "deposits" | "depositTotals" | "allEmployees" | "openDepositCreate" | "openDepositEdit" | "openReturn" | "openLoss" | "depositsReady" | "depositsLoading" | "depositsError" | "reloadDeposits" | "fundsReady" | "depositsPaging" | "setDepositsPage"> }) {
  const { deposits, allEmployees, openDepositCreate, openDepositEdit, openReturn, openLoss, depositsReady, depositsLoading, depositsError, reloadDeposits, fundsReady } = ctrl;
  const [linkTarget, setLinkTarget] = useState<number | null>(null);
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { can } = useSession();
  const mobile = useH5Viewport();
  const depositsUnavailable = !depositsReady || Boolean(depositsError);
  const { arrange: arrangeDepositColumns } = useListViewColumns("DEPOSITS");
  const depositColumns: ColumnsType<Deposit> = [
    { title: "押金性质", dataIndex: "ledger_type", width: 120, render: (v: string) => v === "STUDIO" ? "工作室运营押金" : "业务押金" },
    { title: "占用金额", dataIndex: "paid_amount", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "对手方", key: "counterparty", render: (_v, row) => row.counterparty_no ?? (row.counterparty_id == null ? "待关联合作方" : `#${row.counterparty_id}`) },
    { title: "客户", key: "customer", render: (_v, row) => [row.customer_no, row.customer_name].filter(Boolean).join(" · ") || "—" },
    { title: "来源订单", key: "source_order", render: (_v, row) => row.source_order_id == null ? "—" : `#${row.source_order_id}` },
    { title: "预计释放", dataIndex: "expected_release_on", render: (v: string | null | undefined) => v || "—" },
    { title: "已释放", dataIndex: "returned_amount", align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "已损失", dataIndex: "lost_amount", align: "right", render: (v: string | null | undefined) => <MoneyText value={v} /> },
    { title: "剩余", key: "remaining", align: "right", render: (_v, row) => (<MoneyText value={row.remaining_amount} />) },
    { title: "状态", dataIndex: "status", width: 110, render: (v: string) => <StatusTag status={v} optionSet="DEPOSIT_STATUS" /> },
    { title: "登记人", dataIndex: "operator", render: (v: string | null | undefined) => v || "—" },
    {
      title: "操作记录",
      key: "operation_operators",
      render: (_v, row) => {
        const history = row.action_history ?? [];
        const actions = history.map((action) => `${ACTION_LABEL[action.action]} ${action.flow_no} (${action.occurred_on})：${operatorNamesById(action.operator_user_ids, employeeNames) || `登记人 ${action.operator}（历史操作人未留存）`}`);
        const otherOperations = (row.operation_operators ?? [])
          .filter((operation) => !history.length || !["CREATE", "RELEASE", "LOSS", "CANCEL"].includes(operation.operation_key))
          .map((operation) => `${OPERATION_LABEL[operation.operation_key] ?? operation.operation_key}：${operatorNamesById(operation.operator_user_ids, employeeNames)}`);
        const entries = [...actions, ...otherOperations];
        return entries.length ? entries.map((entry, index) => <div key={index}>{entry}</div>) : "—";
      },
    },
    {
      title: "操作",
      width: mobile ? 360 : actionColumnWidth(deposits, row => [
        row.counterparty_id == null && 58, 44, 44, 72,
      ]),
      key: "actions",
      render: (_v, row) => (
        <Space size={mobile ? 2 : 8} wrap>
          {row.counterparty_id == null && <PermissionButton permission="deposit.post" size="small" onClick={() => setLinkTarget(row.id)}>补关联</PermissionButton>}
          <PermissionButton
            permission="deposit.post"
            size="small"
            disabled={!row.available_actions?.includes("EDIT") || !fundsReady}
            onClick={() => openDepositEdit(row)}
          >
            编辑
          </PermissionButton>
          <PermissionButton
            permission="deposit.post"
            size="small"
            disabled={!row.available_actions?.includes("RETURN")}
            onClick={() => openReturn(row)}
          >
            释放
          </PermissionButton>
          <PermissionButton
            permission="deposit.post"
            size="small"
            disabled={!row.available_actions?.includes("LOSS")}
            onClick={() => openLoss(row)}
          >
            登记损失
          </PermissionButton>
        </Space>
      ),
    },
  ];
  const totals = depositsUnavailable ? undefined : ctrl.depositTotals;
  return (
    <><ListPanelCard desktopLayout="summary" stats={!mobile && <StatRow illustrations={[["shield", "blue"], ["wallet", "purple"], ["coins", "green"], ["pie", "orange"]]} items={[
        { label: "剩余占用", amount: totals?.held },
        { label: "押金总额", amount: totals?.paid },
        { label: "已释放", amount: totals?.returned },
        { label: "已损失", amount: totals?.lost },
      ]} />}
      title="押金占用"
      showH5Title
      createAction={
        <PermissionButton permission="deposit.post" type="primary" disabled={depositsUnavailable || !fundsReady} onClick={() => openDepositCreate()}>
          新增占用
        </PermissionButton>
      }
    >
      <ErrorBanner error={depositsError} onRetry={() => void reloadDeposits()} retrying={depositsLoading} />
      <DataTable<Deposit>
        loadFailed={Boolean(depositsError)}
        className="finance-deposit-records"
        h5Summary={["ledger_type", "status", "counterparty", "customer", "remaining"]}
        columns={arrangeDepositColumns(depositColumns).filter((column) => column.key !== "actions" || can("deposit.post"))}
        rows={depositsUnavailable ? [] : deposits}
        controlledPaging
        page={ctrl.depositsPaging.page}
        pageSize={ctrl.depositsPaging.pageSize}
        total={depositsUnavailable ? 0 : ctrl.depositsPaging.total}
        emptyText={depositsError ? "押金数据不可用，请点击重新加载" : "暂无押金占用"}
        loading={depositsLoading}
        onPageChange={ctrl.setDepositsPage}
      />
    </ListPanelCard>{linkTarget !== null && <PartyLinkModal key={linkTarget} label="合作方"
      save={(id) => depositsApi.linkCounterparty(linkTarget, id)} onClose={() => setLinkTarget(null)} onSaved={async () => { await reloadDeposits(); }} />}</>
  );
}
