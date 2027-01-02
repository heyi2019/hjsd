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
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { useSession } from "@/shared/state/session";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import type { Pool, PoolBalance } from "../../shared/api/types/finance";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { DISPLAY_STATUS, displayStatus, payrollColumns, type PayrollDisplayRow } from "./payrollColumns";
import { PayrollProjects } from "./PayrollProjects";
import { PayrollEmployeeDetails } from "./PayrollEmployeeDetails";
import { PayrollDetailView } from "./PayrollDetailView";
import { DataTableLoadingProvider } from "@/shared/ui/lists/DataTableLoading";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { CalendarOutlined, ClockCircleOutlined, FileTextOutlined } from "@ant-design/icons";
import { Alert, Input, Space, Typography } from "antd";
import dayjs from "dayjs";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { useMemo, useState, useEffect, type Key } from "react";
import type { PayrollRow } from "@/shared/api/payroll.api";
import { compareMoney } from "@/shared/lib/money";
import { StatRow, DateField, DataTable, ErrorBanner, HelpHint, InlineError, PermissionButton } from "@/shared/ui";
import { PayrollBatchModal } from "./PayrollBatchModal";
import { PayrollActionModal } from "./PayrollActionModal";
import { usePayrollActions } from "./usePayrollActions";
import { usePayrollPeriod } from "./usePayrollPeriod";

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
  const { arrange, view: listView } = useListViewColumns("PAYROLL", !mobile);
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
    <PermissionButton permission="payroll.read" disabled={!month || periodLocked} onClick={() => void selectPeriod(dayjs(salary?.accounting_start ?? month).subtract(1, "day").format("YYYY-MM-DD"))}>上月</PermissionButton>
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
  const visibleColumns = arrange(payrollColumns({
    mobile, displayRows, confirmed: salary?.batch_confirmed, canManage, canPay,
    fundsReady, actionsBlocked, open, expanded, setExpanded,
  }));
  const filtered = !mobile && (status != null || (allEmployees && employee != null));
  const rows = !remainingOnly && !filtered ? displayRows : displayRows.filter(row =>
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
    {!mobile && summary?.payment_due && <Alert type="info" showIcon message="所选月份已到发薪日，请核对工资并核算后登记发放。" />}
    <ErrorBanner error={error} retrying={loading || periodChanging} retryText={mobile ? "重试" : fundsReady ? undefined : "重新加载工资"} onRetry={can("payroll.read") ? () => void retry() : undefined} />
    {!choosingEmployee && employeeNotice}
    {!action && <InlineError error={write.error} />}
  </>;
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
    <PayrollProjects projects={projects} mobile={mobile} canManage={canManage} actionsBlocked={actionsBlocked}
      showEmpty={!loading && !error} actions={actions} />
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
