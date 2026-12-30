import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { CashflowProof } from "@/finance/shared/ProofGallery";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { FinanceRecordScope } from "../shared/financeRecordScope";
import { DepositAgingChart } from "./DepositAgingChart";
import { today } from "@/shared/lib/format";
import { CashflowRecordLink } from "../cashflow/CashflowRecordLink";
import { usePoolIndex } from "../shared/usePoolIndex";
import { depositPermission } from "./depositPermission";
import { H5FinanceList, h5FinanceRecordLayout, h5FinancePagination } from "@h5/finance/shared/H5FinanceReport";
import { H5DepositHistory, H5DepositRemaining, H5DepositTotals } from "@h5/finance/deposits/H5Deposits";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../../shared/state/session";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useContext, useMemo, useState, type ReactNode } from "react";
import { indexEmployeeNames, operatorNamesById } from "../../shared/lib/operatorDisplay";
/** 押金占用区块：押金明细与占用/释放/没收操作。 */
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { compareMoney } from "@/shared/lib/money";
import "../shared/CashflowCells.css";
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { StatRow, DataTable, ErrorBanner, MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "../../shared/forms/configurable-field/display";
import type { FinancePageController } from "../controller/useFinancePageController";
import type { Deposit } from "../../shared/api/types/finance";
import { PartyLinkModal } from "../../shared/forms/party-input/PartyLinkModal";
import { actionColumnWidth } from "@/shared/lib/lists/actionColumnWidth";
import { depositsApi } from "../../shared/api/deposits.api";

const ACTION_LABEL = { HOLD: "占用", RETURN: "释放", LOSS: "损失登记（原支出重分类）", CANCEL: "取消" } as const;
const AMOUNT_COLUMN = { HOLD: "paid_amount", RETURN: "returned_amount", LOSS: "lost_amount", CANCEL: "returned_amount" } as const;
const OPERATION_LABEL: Record<string, string> = { CREATE: "占用", RELEASE: "释放", LOSS: "损失", CANCEL: "取消", UPDATE: "最后编辑" };

function DepositHistory({ items }: { items: { key: string; date: string; content: ReactNode }[] }) {
  const [expanded, setExpanded] = useState(false);
  // 后端流水按登记序号升序返回。同一业务日优先展示后登记的流水。
  const sorted = [...items].reverse().sort((left, right) => right.date.localeCompare(left.date));
  return <div>
    {(expanded ? sorted : sorted.slice(0, 1)).map(item => <div key={item.key}>{item.content}</div>)}
    {sorted.length > 1 && <button type="button" className="funds-detail-link" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "收起记录" : `展开其余 ${sorted.length - 1} 条`}</button>}
  </div>;
}

export function DepositSection({ active = true, ctrl, onLeave, poolId }: { active?: boolean; poolId?: number; onLeave?: () => void; ctrl: Pick<FinancePageController["deposit"], "deposits" | "depositTotals" | "outstanding" | "setOutstanding" | "sort" | "setSort" | "due" | "setDue" | "pools" | "allEmployees" | "openDepositCreate" | "openDepositEdit" | "openReturn" | "openLoss" | "depositsReady" | "depositsLoading" | "depositsError" | "loadDeposits" | "fundsReady" | "depositsPaging" | "setDepositsPage"> }) {
  const { deposits, allEmployees, openDepositCreate, openDepositEdit, openReturn, openLoss, depositsReady, depositsLoading, depositsError, loadDeposits, fundsReady } = ctrl;
  const [linkTarget, setLinkTarget] = useState<Deposit | null>(null);
  const employeeNames = useMemo(() => indexEmployeeNames(allEmployees), [allEmployees]);
  const { poolNames } = usePoolIndex(ctrl.pools);
  const { can } = useSession();
  const canLink = (can("deposit.link") || can("deposit.link.studio")) && can("counterparty.read");
  const mobile = useH5Viewport();
  const recordId = useContext(FinanceRecordScope);
  const depositsUnavailable = !depositsReady || Boolean(depositsError);
  const { arrange: arrangeDepositColumns, isVisible } = useListViewColumns("DEPOSITS");
  const showReleaseFields = isVisible("operation_operators") && deposits.some(row =>
    row.action_history?.some(action => action.action === "RETURN" && action.form_extra));
  const { config: releaseFields } = useOrderFormConfig(showReleaseFields ? "FUNDRELEASE" : undefined);
  const depositColumns: ColumnsType<Deposit> = [
    { title: "押金性质", dataIndex: "ledger_type", width: 120, render: (v: string) => v === "STUDIO" ? "工作室运营押金" : "业务押金" },
    { title: mobile ? "实缴金额" : "占用金额", dataIndex: "paid_amount", width: mobile ? undefined : 132, align: "right", render: (v: string) => <MoneyText value={v} yuan={mobile} /> },
    { title: "合作方", key: "counterparty", render: (_v, row) => row.counterparty_no ??
      (row.counterparty_id == null ? (mobile ? "待关联" : "待关联合作方") : `#${row.counterparty_id}`) },
    { title: "客户", key: "customer", render: (_v, row) => {
      const customer = [row.customer_no, row.customer_name].filter(Boolean).join(" · ");
      return customer || (mobile ? <></> : "—");
    } },
    { title: "来源订单", key: "source_order", render: (_v, row) => row.source_order_no && can("order.read")
      ? <span className="cashflow-identifier">
          <a href={`#/business/ledger?keyword=${encodeURIComponent(row.source_order_no)}`}>{row.source_order_no}</a>
          {!mobile && <CopyableValue inline buttonOnly label="来源订单号" value={row.source_order_no} />}
        </span> : "—" },
    { title: mobile ? "预计退回" : "预计释放", dataIndex: "expected_release_on", render: (v: string | null | undefined, row) => {
      if (!v) return mobile ? <></> : ctrl.outstanding ? "未填日期" : "—";
      const current = today();
      if (!mobile) {
        const remaining = ctrl.outstanding ? row.held_as_of_today ?? row.remaining_amount : row.remaining_amount;
        if (v > current || ["RETURNED", "LOST", "CANCELLED"].includes(row.status) || compareMoney(remaining ?? "", "0") !== 1) return v;
        return <Space size="small" wrap>{v}<StatusTag status={v < current ? "OVERDUE" : "DUE_TODAY"} color={v < current ? "error" : "warning"} label={v < current ? "已逾期" : "今日到期"} /></Space>;
      }
      if (!ctrl.outstanding && !(Number(row.remaining_amount) > 0)) return v;
      return v < current ? <span className="deposit-overdue">{v} · 已逾期</span> : v === current ? v + " · 今日到期" : v;
    } },
    { title: "已释放", dataIndex: "returned_amount", width: mobile ? undefined : 132,
      shouldCellUpdate: (row, previous) => row.returned_amount !== previous.returned_amount, align: "right", render: (v: string) => <MoneyText value={v} /> },
    { title: "已损失", dataIndex: "lost_amount", width: mobile ? undefined : 132,
      align: "right", render: (v: string | null | undefined) => !mobile && v && compareMoney(v, "0") === 1
        ? <span className="deposit-loss"><MoneyText value={v} /></span> : <MoneyText value={v} /> },
    { title: "剩余", key: "remaining", width: mobile ? undefined : 132, align: "right", render: (_v, row) => mobile
      ? <H5DepositRemaining value={ctrl.outstanding ? row.held_as_of_today ?? row.remaining_amount : row.remaining_amount} /> : <MoneyText strong value={ctrl.outstanding ? row.held_as_of_today ?? row.remaining_amount : row.remaining_amount} /> },
    { title: "状态", dataIndex: "status", width: 110, render: (v: string) => <StatusTag status={v} optionSet="DEPOSIT_STATUS" /> },
    { title: "登记人", dataIndex: "operator", render: (v: string | null | undefined) => v || "—" },
    {
      title: mobile ? "动作明细" : "操作记录",
      key: "operation_operators",
      render: (_v, row) => {
        const history = row.action_history ?? [];
        const actions = history.map(action => ({
          number: action.flow_no, key: action.flow_no, label: ACTION_LABEL[action.action] ?? action.action,
          flow: !action.flow_no || (row.ledger_type !== "STUDIO" && !can("cashflow.read")) ? action.flow_no : <CashflowRecordLink number={action.flow_no}
            poolId={row.pool_id} poolName={poolNames.get(row.pool_id) ?? `账户 ${row.pool_id}`} />,
          proof: <CashflowProof number={action.flow_no} studio={row.ledger_type === "STUDIO"}
            label={ACTION_LABEL[action.action] + "凭证"} />,
          date: action.occurred_on,
          details: action.action === "RETURN" ? buildFormExtraDisplay(action.form_extra, Object.values(releaseFields))
            .map(field => `${field.label} ${formatExtraDisplayValue(field.value, releaseFields[field.key]?.options)}`).join(" · ") : "",
          amount: isVisible(AMOUNT_COLUMN[action.action]) ? action.amount : undefined,
          operator: operatorNamesById(action.operator_user_ids, employeeNames)
            || (action.operator && isVisible("operator") ? `登记人 ${action.operator}（历史操作人未留存）` : "历史操作人未留存"),
        }));
        const otherOperations = (row.operation_operators ?? [])
          .filter(operation => !history.length || !["CREATE", "RELEASE", "LOSS", "CANCEL"].includes(operation.operation_key))
          .map(operation => ({
            key: operation.operation_key, label: OPERATION_LABEL[operation.operation_key] ?? operation.operation_key,
            date: operation.occurred_at?.slice(0, 10) ?? "",
            timestamp: operation.occurred_at,
            operator: operatorNamesById(operation.operator_user_ids, employeeNames),
          }));
        if (!actions.length && !otherOperations.length) return "—";
        if (mobile) return <H5DepositHistory rows={[...actions, ...otherOperations]} />;
        return <DepositHistory key={row.id} items={[
          ...actions.map(item => ({
            key: item.key, date: item.date,
            content: <>{item.label} {item.amount !== undefined && <MoneyText value={item.amount} yuan />} {item.proof} <span className="cashflow-identifier">
              {item.flow}{item.number && <CopyableValue inline buttonOnly label="流水号" value={item.number} />}
            </span> ({item.date})：{item.operator}{item.details && <div>{item.details}</div>}</>,
          })),
          ...otherOperations.map(item => ({
            key: item.key, date: item.timestamp ?? "", content: <>{item.label}：{item.operator} {item.date}</>,
          })),
        ]} />;
      },
    },
    {
      title: "操作",
      width: mobile ? undefined : actionColumnWidth(deposits, row => [
        canLink && can(depositPermission("link", row.ledger_type)) && row.counterparty_id == null && 58,
        can(depositPermission("update", row.ledger_type)) && 44, can(depositPermission("release", row.ledger_type)) && 44, can(depositPermission("loss", row.ledger_type)) && 72,
      ]),
      key: "actions",
      render: (_v, row) => (
        <Space size={mobile ? 2 : 8} wrap>
          {canLink && can(depositPermission("link", row.ledger_type)) && row.counterparty_id == null && <PermissionButton permission={depositPermission("link", row.ledger_type)} size="small" onClick={() => setLinkTarget(row)}>补关联</PermissionButton>}
          <PermissionButton
            permission={depositPermission("update", row.ledger_type)}
            size="small"
            disabled={!row.available_actions?.includes("EDIT") || !fundsReady}
            onClick={() => openDepositEdit(row)}
          >
            编辑
          </PermissionButton>
          <PermissionButton
            permission={depositPermission("release", row.ledger_type)}
            size="small"
            disabled={!row.available_actions?.includes("RETURN")}
            onClick={() => openReturn(row)}
          >
            释放
          </PermissionButton>
          <PermissionButton
            permission={depositPermission("loss", row.ledger_type)}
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
  const stats = [
    { label: "剩余占用", icon: mobile ? undefined : <FinanceMetricArt kind="held" />, amount: totals?.held, onClick: onLeave ?? (() => ctrl.setOutstanding(!ctrl.outstanding)) },
    { label: "押金总额", icon: mobile ? undefined : <FinanceMetricArt kind="deposit" />, amount: totals?.paid },
    { label: "已释放", icon: mobile ? undefined : <FinanceMetricArt kind="released" />, amount: totals?.returned },
    { label: "已损失", icon: mobile ? undefined : <FinanceMetricArt kind="lost" />, amount: totals?.lost },
  ];
  const { page, pageSize, total } = ctrl.depositsPaging;
  const columns = arrangeDepositColumns(depositColumns).filter(column => column.key !== "actions" || canLink || can("deposit.update") || can("deposit.release") || can("deposit.loss") || ["deposit.update.studio", "deposit.release.studio", "deposit.loss.studio"].some(code => can(code)));
  const create = <ListActionButton permission={can("deposit.post") ? "deposit.post" : "deposit.post.studio"}
    disabled={depositsUnavailable || depositsLoading || !fundsReady} onClick={() => openDepositCreate()}>
    新增占用
  </ListActionButton>;
  const table = <DataTable<Deposit>
    deferInitialHeader
    loadFailed={Boolean(depositsError)}
    className="finance-deposit-records"
    {...(mobile ? h5FinanceRecordLayout(columns, ["counterparty", "remaining", "ledger_type", "status", "customer", "expected_release_on"]) : { columns })}
    h5DefaultOpen={row => row.id === recordId}
    rows={depositsUnavailable ? [] : deposits}
    controlledPaging page={page} pageSize={pageSize} total={depositsUnavailable ? 0 : total}
    pagination={mobile ? h5FinancePagination(page, pageSize, total) : undefined}
    emptyText={depositsError ? "押金数据不可用，请点击重新加载" : recordId ? "未找到这条押金记录" : "暂无押金占用"}
    loading={depositsLoading && (!depositsReady || deposits.length > 0)}
    onPageChange={ctrl.setDepositsPage}
  />;
  const ledger = (
    <ListPanelCard className="deposit-panel" desktopLayout="summary" title="押金占用" createAction={mobile ? undefined : create}
      stats={mobile ? <H5DepositTotals items={stats} /> : <StatRow items={stats} />}
    >
      <ChartRegion loading={!depositsReady && !depositsError} height={mobile ? (ctrl.depositTotals && !ctrl.depositTotals.aging ? 0 : 164) : 148}>
      {totals?.aging && (mobile || totals.aging.length > 0) && <DepositAgingChart buckets={totals.aging} poolId={poolId} />}
    </ChartRegion>
      {ctrl.outstanding && <div className="finance-detail-context">
        <strong>仍有占用 · 截至今天</strong>
        {totals?.matched_held != null && <span>当前明细合计 <MoneyText value={totals.matched_held} yuan strong /></span>}
        <select aria-label="预计退回日" value={ctrl.due} onChange={event => ctrl.setDue(event.target.value)}>
          <option value="">全部预计退回日</option><option value="overdue">已逾期</option><option value="today">今日到期</option>
          <option value="week">未来 7 天</option><option value="missing">未填日期</option>
        </select>
        <select aria-label="在押记录排序" value={ctrl.sort} onChange={event => ctrl.setSort(event.target.value)}>
          <option value="due">预计退回日最早优先</option>
          <option value="date">占用时间最久优先</option><option value="amount">剩余金额最高优先</option>
        </select>
        {!onLeave && <button type="button" className="funds-detail-link" onClick={() => ctrl.setOutstanding(false)}>查看全部押金</button>}
      </div>}
      <ErrorBanner error={depositsError} onRetry={() => void loadDeposits()} retrying={depositsLoading} />
      {mobile ? !depositsReady && !depositsError && !ctrl.depositTotals ? null : <H5FinanceList className="h5-deposit-list" title="押金明细" unit="笔"
        count={depositsUnavailable ? null : total} extra={create}>
        {table}
      </H5FinanceList> : table}
    </ListPanelCard>
  );
  return (
    <><RetainedPanel viewOnly active={active}>{ledger}</RetainedPanel>
    {canLink && linkTarget !== null && <PartyLinkModal key={linkTarget.id} label="合作方" permission={depositPermission("link", linkTarget.ledger_type)}
      save={(id) => depositsApi.linkCounterparty(linkTarget.id, id)} onClose={() => setLinkTarget(null)} onSaved={async () => { await loadDeposits(); }} />}</>
  );
}
