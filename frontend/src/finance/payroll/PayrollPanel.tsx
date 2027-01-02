import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { usePanelPreload } from "@/shared/hooks/useIdlePreload";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import "@/shared/styles/ui-components/payroll.css";
import { usePoolIndex } from "../shared/usePoolIndex";
import { H5FinanceList, h5FinancePagination } from "@h5/finance/shared/H5FinanceReport";
import { h5PayrollLayout, H5PayrollPending, H5PayrollTotals } from "@h5/finance/payroll/H5Payroll";
import { DesktopToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { PageLoading } from "@/shared/ui/PageLoading";
import { H5PayrollLoading } from "@h5/finance/payroll/H5PayrollLoading";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { useSession } from "@/shared/state/session";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import type { ColumnsType } from "antd/es/table";
import type { Pool, PoolBalance } from "../../shared/api/types/finance";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { actionColumnWidth } from "@/shared/lib/lists/actionColumnWidth";
import { PayrollEmployeeDetails } from "./PayrollEmployeeDetails";
import { PayrollDetailView } from "./PayrollDetailView";
import { DataTableLoadingProvider } from "@/shared/ui/lists/DataTableLoading";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { CalendarOutlined, ClockCircleOutlined, FileTextOutlined, UserOutlined } from "@ant-design/icons";
import { Alert, Input, Space, Typography } from "antd";
import dayjs from "dayjs";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { useMemo, useState, useEffect, type Key } from "react";
import type { PayrollProject, PayrollRow } from "@/shared/api/payroll.api";
import { compareMoney } from "@/shared/lib/money";
import { StatRow, StatusTag, DateField, DataTable, ErrorBanner, HelpHint, InlineError, MoneyText, PermissionButton } from "@/shared/ui";
import { PayrollBatchModal } from "./PayrollBatchModal";
import { PayrollActionModal } from "./PayrollActionModal";
import { usePayrollActions } from "./usePayrollActions";
import { usePayrollPeriod } from "./usePayrollPeriod";

type PayrollDisplayRow = PayrollRow & { placeholder?: boolean };
const STATUS: Record<PayrollRow["status"], string> = { DRAFT: "待结算", UNPAID: "待发放", PARTIAL: "部分发放", PAID: "已发放", SETTLED: "无需发放" };

const DISPLAY_STATUS = { ...STATUS, EMPTY: "未登记", PENDING: "分润待处理" };
function displayStatus(row: PayrollDisplayRow) {
  return row.placeholder ? "EMPTY" : (row.pending_order_count ?? row.pending_orders.length) ? "PENDING" : row.status;
}

export function PayrollPanel({ active = true, pools, balances = {}, fundsReady, reloadFunds }: { active?: boolean; pools: Pool[]; balances?: Record<number, PoolBalance>; fundsReady: boolean; reloadFunds: () => Promise<unknown> }) {
  const payroll = usePayrollPeriod(active);
  const { month, periodEnd, periodChanging, loading, error, salary, projects, remainingOnly, setRemainingOnly, selectPeriod, retry } = payroll;
  const actions = usePayrollActions({ period: payroll, pools, fundsReady, reloadFunds });
  const { action, target, open, write } = actions;
  usePanelPreload(active && !!salary && !loading && !periodChanging && !error);
  const summary = salary?.summary;
  const payday = summary?.payday;
  const unknownOrders = salary?.unidentified_pending_orders ?? [];
  const { can } = useSession();
  const allEmployees = can("payroll.read.all");
  const employeeOptions = useEmployeeOptions(active && allEmployees);
  const { activeEmployees, error: employeeError, loading: employeesLoading, reloadFresh } = employeeOptions;
  const displayRows = useMemo<PayrollDisplayRow[]>(() => {
    if (!salary) return [];
    const rows = salary.items;
    if (!allEmployees || error) return rows;
    const present = new Set(rows.map(row => row.user_id));
    return [...rows, ...activeEmployees.filter(employee => !present.has(employee.id)).map(employee => ({
      user_id: employee.id, user_name: employee.display_name || employee.username,
      profit: "0.00", bonus: "0.00", deduction: "0.00", carry: "0.00", gross: "0.00", result: "0.00",
      payable: "0.00", next_carry: "0.00", paid: "0.00", remaining: "0.00", status: "DRAFT" as const,
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [], placeholder: true,
    }))];
  }, [allEmployees, error, salary, activeEmployees]);

  const poolName = (id: number) => poolNames.get(id) ?? `账户 ${id}`;
  const isHistorical = summary?.is_historical;
  const actionsBlocked = periodChanging || loading || Boolean(error) || write.pending;
  const [batchOpen, setBatchOpen] = useState(false);
  const periodLocked = batchOpen || Boolean(action) || write.pending;
  const mobile = useH5Viewport();
  const { poolNames } = usePoolIndex(pools);
  const [employee, setEmployee] = useState<number>();
  const [status, setStatus] = useState<string>();
  const [expanded, setExpanded] = useState<readonly Key[]>([]);
  useEffect(() => {
    setEmployee(undefined);
    setStatus(undefined);
    setExpanded(previous => previous.length ? [] : previous);
  }, [month, mobile, allEmployees]);
  const canManage = allEmployees && can("payroll.manage");
  const canPay = allEmployees && can("payroll.pay");
  const canConfirm = allEmployees && can("payroll.confirm");
  const legacy = salary?.batch_confirmed === undefined;
  const showActions = (canManage && !salary?.batch_confirmed) || canPay || (legacy && canConfirm);
  const payable = (row: PayrollDisplayRow) => (legacy || !!row.locked_at) && Number(row.payable) > 0 && Number(row.remaining) > 0;
  const canSettleRow = (row: PayrollDisplayRow) => legacy && !row.placeholder && !row.locked_at && Number(row.payable) === 0;
  const actionWidth = mobile ? undefined : actionColumnWidth(displayRows, row => [
    canManage && !row.locked_at && 76, canPay && payable(row) && 72, canConfirm && canSettleRow(row) && 72,
  ]);
  const { arrange, view: listView } = useListViewColumns("PAYROLL", !mobile);
  const moneyCell = { width: mobile ? undefined : 124, align: "right" as const, render: (value: string) => <MoneyText value={value} /> };
  const summaryMoney = { ...moneyCell, render: (value: string) => <MoneyText value={value} strong={!mobile} yuan={mobile} /> };
  const columns: ColumnsType<PayrollDisplayRow> = [
    { title: "员工", dataIndex: "user_name", render: mobile
      ? (name: string) => <><UserOutlined className="payroll-avatar" aria-hidden />{name}</> : undefined },
    { title: "分润", dataIndex: "profit", ...moneyCell },
    { title: "奖金", dataIndex: "bonus", ...moneyCell },
    { title: "扣款", dataIndex: "deduction", ...moneyCell },
    { title: "上月结转", dataIndex: "carry", ...moneyCell },
    { title: "扣款前工资", dataIndex: "gross", ...moneyCell },
    { title: mobile ? "应发" : "应付实发", dataIndex: "payable", ...summaryMoney },
    { title: "已发", dataIndex: "paid", ...moneyCell },
    { title: "待发", dataIndex: "remaining", ...moneyCell, render: (value: string) =>
      <span className={!mobile && compareMoney(value, "0") === 1 ? "payroll-outstanding" : undefined}><MoneyText value={value} yuan={mobile} /></span> },
    { title: "状态", dataIndex: "status", render: (value: PayrollRow["status"], row) => {
      const state = displayStatus(row);
      const label = DISPLAY_STATUS[state];
      if (!mobile && state === "PENDING") {
        const id = String(row.user_id);
        return <button type="button" className="payroll-pending-link" aria-expanded={expanded.includes(id)}
          onClick={() => setExpanded(keys => keys.includes(id) ? keys.filter(key => key !== id) : [...keys, id])}>
          {label}（{row.pending_order_count ?? row.pending_orders.length} 笔）
        </button>;
      }
      const color = row.placeholder ? "default" : (row.pending_order_count ?? row.pending_orders.length) ? "warning"
        : value === "PAID" ? "success" : value === "PARTIAL" || value === "UNPAID" ? "processing" : "default";
      return <StatusTag status={value} color={color} label={label} />;
    } },
    { title: "操作", key: "actions", width: actionWidth, render: (_: unknown, row: PayrollDisplayRow) => <Space wrap size={8}>
      {canManage && !salary?.batch_confirmed && !row.locked_at && <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => open("item", row)}>奖金/扣款</PermissionButton>}
      {canPay && payable(row) && <PermissionButton permission="payroll.pay" size="small" type={mobile ? "primary" : "default"} disabled={!fundsReady || actionsBlocked || (!row.locked_at && Boolean((row.pending_order_count ?? row.pending_orders.length) || unknownOrders.length))} onClick={() => open("payment", row)}>登记发放</PermissionButton>}
      {canConfirm && canSettleRow(row) && <PermissionButton permission="payroll.confirm" size="small" disabled={actionsBlocked || Boolean((row.pending_order_count ?? row.pending_orders.length) || unknownOrders.length)} onClick={() => void actions.settle(row)} loading={write.pending}>确认结算</PermissionButton>}
    </Space> },
  ];

  const renderDetails = (row: PayrollRow) => <PayrollDetailView
    row={row} month={month} accountingStart={salary?.accounting_start ?? month} periodEnd={periodEnd} mobile={mobile} canManage={canManage} actionsBlocked={actionsBlocked}
    poolName={poolName} onRemoveItem={actions.removeItem}
  />;

  const renderExpandedDetail = (row: PayrollDisplayRow) => row.detail_required
    ? !loading && <PayrollEmployeeDetails key={month + ":" + row.user_id} month={month} employee={row.user_id} render={renderDetails} />
    : renderDetails(row);

  const choosingEmployee = action === "item" && !target;
  const employeeNotice = <ErrorBanner error={employeeError ? { ...employeeError, message: "员工名单加载失败" } : null}
    onRetry={() => void reloadFresh().catch(() => undefined)} retrying={employeesLoading} />;
  const help = <>
    {payday === null && "尚未设置发薪日。"}
    {payday && `每月 ${payday} 日发薪，当月没有这一天时按月末计算。核算结束后的首个发薪日起提醒，直至该月工资结清。`}
    请填写员工实得金额，系统不会自动转账。
  </>;
  const period = <span className="payroll-period"><HelpHint label="工资月份" text={month && periodEnd ? `${salary?.accounting_start ?? month} 至 ${periodEnd}` : "正在加载工资月份"}>核算周期内，人员分润按订单核算日计入净利润，其他工资项目按核算日期计入。发放只影响资金流水。</HelpHint></span>;
  // 日期控件会随 value 引用变更重置输入，加载工资时须保留尚未确认的日期。
  const periodDate = useMemo(() => month ? dayjs(month) : null, [month]);
  // 首次打开才整页占位。之后切期保留筛选和展开状态，查询失败仍展示重试入口。
  const [opened, setOpened] = useState(false);
  const waitingForEmployees = allEmployees && !employeeOptions.settled && salary?.items.length === 0;
  const ready = Boolean(error || (salary && !waitingForEmployees));
  if (ready && !opened) setOpened(true);
  if (mobile && !opened && !ready) return <H5PayrollLoading />;

  const chooseMonth = (value: string) => {
    if (/^\d{4}-\d{2}$/.test(value)) void selectPeriod(dayjs(value + "-01").endOf("month").format("YYYY-MM-DD"));
  };
  const datePicker = mobile
    ? <Input type="month" aria-label="选择工资月份" value={month.slice(0, 7)} disabled={periodLocked} onChange={event => chooseMonth(event.target.value)} />
    : <DateField picker="month" format="YYYY-MM" className="ui-control-width-140" value={periodDate} allowClear={false} disabled={periodLocked} aria-label="选择工资月份" onChange={value => value && chooseMonth(value.format("YYYY-MM"))} />;
  const shortcuts = <>
    <PermissionButton permission="payroll.read" disabled={!month || periodLocked} onClick={() => void selectPeriod(dayjs(month).subtract(1, "day").format("YYYY-MM-DD"))}>上月</PermissionButton>
    <PermissionButton permission="payroll.read" disabled={!periodEnd || periodLocked} onClick={() => void selectPeriod(dayjs(periodEnd).add(1, "day").format("YYYY-MM-DD"))}>下月</PermissionButton>
    <PermissionButton permission="payroll.read" disabled={periodLocked} onClick={() => void selectPeriod()}>本月</PermissionButton>
  </>;
  const tools = <>
    <PermissionButton permission="payroll.read" disabled={actionsBlocked || periodLocked}
      onClick={() => setBatchOpen(true)}>{canConfirm ? "核算工资" : "核算记录"}</PermissionButton>
    {canManage && <>
    <ListActionButton permission="payroll.manage" disabled={!month || actionsBlocked || salary?.batch_confirmed}
      onClick={() => open("item")}>{isHistorical ? "登记历史工资" : "登记奖金/扣款"}</ListActionButton>
    <PermissionButton permission="payroll.manage" disabled={actionsBlocked} onClick={() => open("project")}>新增工资项目</PermissionButton>
    <PermissionButton permission="payroll.manage" disabled={actionsBlocked} onClick={() => open("settings")}>发薪日设置</PermissionButton>
    </>}
  </>;
  const visibleColumns = arrange(showActions ? columns : columns.filter(column => column.key !== "actions"));
  const filtered = !mobile && (status != null || (allEmployees && employee != null));
  const rows = displayRows.filter(row =>
    (!remainingOnly || compareMoney(row.remaining, "0") === 1)
    && (!filtered || ((!allEmployees || employee == null || employee === row.user_id) && (!status || displayStatus(row) === status))));
  const filters = <>
    {allEmployees && <ToolbarSelect aria-label="工资员工" allowClear showSearch optionFilterProp="label" placeholder="全部员工"
      value={employee} options={displayRows.map(row => ({ value: row.user_id, label: row.user_name }))} onChange={setEmployee} />}
    <ToolbarSelect aria-label="工资发放状态" allowClear placeholder="全部状态" value={status} onChange={setStatus}
      options={Object.entries(DISPLAY_STATUS).map(([value, label]) => ({ value, label }))} />
  </>;
  const pageSize = listView?.page_size ?? 20;
  const awaitingPeriod = loading && !salary;
  const table = (!mobile || !error || rows.length > 0) && <DataTable<PayrollDisplayRow>
    resetKey={month + ":" + periodEnd + ":" + remainingOnly + ":" + employee + ":" + status} rowKey={row => String(row.user_id)} loading={loading} rows={rows}
    loadFailed={Boolean(error)} emptyText={error ? "工资数据不可用，请点击重试" : filtered ? "没有符合条件的工资记录" : remainingOnly ? "该工资月份没有待发余额" : undefined}
    pageSize={pageSize} pagination={mobile ? h5FinancePagination(1, pageSize, rows.length) : undefined}
    {...(mobile ? h5PayrollLayout(visibleColumns, renderExpandedDetail) : {
      columns: visibleColumns, expandable: {
        expandedRowKeys: expanded, onExpandedRowsChange: setExpanded,
        expandedRowRender: (row, _index, _indent, isExpanded) => isExpanded && renderExpandedDetail(row),
      },
    })} />;
  const pendingLinks = <Space wrap className={mobile ? "h5-detail-panel" : undefined}>
    {unknownOrders.map(item => <a key={item.order_id} href={`#/business/ledger?allocation_order_id=${item.order_id}`}>{item.order_no ?? item.order_id}：{item.reason}</a>)}
  </Space>;
  const controls = <>
    {mobile ? <div className="payroll-toolbar">{tools}</div> :
      <DesktopToolbar className="payroll-toolbar" criteria={<>{datePicker}{period}{shortcuts}{filters}</>} tools={tools} />}
    {payday === null && <Typography.Paragraph type="secondary" className={mobile ? "payroll-reminder" : undefined}>
      {mobile && <ClockCircleOutlined aria-hidden />}尚未设置发薪日。
    </Typography.Paragraph>}
    {isHistorical && <Typography.Paragraph type="secondary">历史月份手工登记工资，发放后才生成资金流水。</Typography.Paragraph>}
    {!mobile && summary?.payment_due && <Alert type="info" showIcon message="所选月份已到发薪日，请核对工资并登记发放或确认结算。" />}
    <ErrorBanner error={error} retrying={loading || periodChanging} retryText={mobile ? "重试" : fundsReady ? undefined : "重新加载工资"} onRetry={can("payroll.read") ? () => void retry() : undefined} />
    {!choosingEmployee && employeeNotice}
    {!action && <InlineError error={write.error} />}
  </>;
  const renderProject = (project: PayrollProject) => {
    const buttons = canManage && <>
      <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => actions.editProject(project)}>编辑</PermissionButton>
      <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => void actions.toggleProject(project)}>{project.active ? "停用" : "启用"}</PermissionButton>
    </>;
    return <span key={project.id} className="payroll-project">
      <span className={!mobile && !project.active ? "payroll-project-inactive" : undefined}>{project.name}{mobile
        ? `（${project.kind === "BONUS" ? "奖金" : "扣款"}${project.active ? "" : "，已停用"}）`
        : !project.active && "（已停用）"}</span>
      {mobile ? <H5Actions as="span">{buttons}</H5Actions> : buttons}
    </span>;
  };
  const content = <>
    {mobile && summary && !error && <H5PayrollTotals summary={summary}
      onRemaining={loading || periodChanging ? undefined : () => setRemainingOnly(true)} />}
    {mobile && unknownOrders.length > 0 && <H5PayrollPending count={unknownOrders.length}>{pendingLinks}</H5PayrollPending>}
    {!mobile && unknownOrders.length > 0 && <Alert className="payroll-pending-warning" type="warning" showIcon message="存在无法确定分润人员的待处理订单，请先处理后再结算工资。" description={
      <H5Disclosure summary={<>查看 {unknownOrders.length} 笔待处理订单</>}>
        {pendingLinks}
      </H5Disclosure>
    } />}
    {!mobile && summary && !error && <StatRow items={[
        { label: "应发", icon: <FinanceMetricArt kind="payable" />, amount: summary.payable },
        { label: "已发", icon: <FinanceMetricArt kind="paid" />, amount: summary.paid },
        { label: "待发", icon: <FinanceMetricArt kind="remaining" />, amount: summary.remaining, onClick: loading || periodChanging ? undefined : () => setRemainingOnly(true) },
      ]} />}
    {remainingOnly && <div className="finance-detail-context">
      <strong>待发员工{salary && !loading && !error ? ` · ${rows.length} 人` : ""}</strong>
      <button type="button" className="funds-detail-link payroll-return" onClick={() => setRemainingOnly(false)}>返回本月工资明细</button>
    </div>}
    {mobile ? <H5FinanceList className="h5-payroll-list" icon={<FileTextOutlined aria-hidden />} title="工资明细" unit="人"
      count={!salary || error ? null : rows.length}
      help={help}>
      {awaitingPeriod && <H5PayrollLoading detailsOnly />}
      {/* 保留同一员工的展开状态，切期等待期间不展示上月金额。 */}
      <div hidden={awaitingPeriod}>{table}</div>
    </H5FinanceList> : <DataTableLoadingProvider preparing={awaitingPeriod}>{table}</DataTableLoadingProvider>}
    {(!mobile || projects.length > 0) && <section className="payroll-projects">
      <Typography.Title level={3} className="ui-section-heading">工资项目</Typography.Title>
      {!mobile && !loading && !error && projects.length === 0 && <Typography.Text type="secondary">暂无工资项目</Typography.Text>}
      {mobile ? <Space wrap>{projects.map(renderProject)}</Space> : (["BONUS", "DEDUCTION"] as const).map(kind => {
        const group = projects.filter(project => project.kind === kind);
        return group.length > 0 && <div key={kind} className="payroll-project-group">
          <strong>{kind === "BONUS" ? "奖金项目" : "扣款项目"}</strong>
          <Space wrap>{group.map(renderProject)}</Space>
        </div>;
      })}
    </section>}
  </>;
  return <>
    <RetainedPanel viewOnly active={active}>
      <ListPanelCard desktopLayout="summary" className="payroll-panel" title="工资发放"
        help={mobile ? undefined : help}
        primaryControl={mobile && <div className="payroll-range"><CalendarOutlined aria-hidden />{period}</div>}
        filters={mobile && <>{datePicker}{shortcuts}</>} filterClassName="payroll-filters" filterLayout="flex">
        {controls}
        {!mobile && (!opened && !ready ? <PageLoading message="正在加载工资…" /> : content)}
      </ListPanelCard>
      {mobile && <div className="payroll-panel payroll-results">{content}</div>}
    </RetainedPanel>
    {batchOpen && <PayrollBatchModal canConfirm={canConfirm} close={() => setBatchOpen(false)} select={key => {
      setBatchOpen(false);
      void selectPeriod(key, false, true);
    }} />}
    <PayrollActionModal actions={actions} period={payroll} employeeOptions={employeeOptions}
      employeeNotice={choosingEmployee && employeeNotice} pools={pools} balances={balances}
      fundsReady={fundsReady} mobile={mobile} />
  </>;
}
