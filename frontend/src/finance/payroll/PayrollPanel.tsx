import "@/shared/styles/ui-components/payroll.css";
import { usePoolIndex } from "../shared/usePoolIndex";
import { H5FinanceList, h5FinancePagination } from "@h5/finance/shared/H5FinanceReport";
import { h5PayrollLayout, H5PayrollPending, H5PayrollTotals } from "@h5/finance/payroll/H5Payroll";
import { DesktopToolbar } from "@/shared/ui/toolbar/DesktopToolbar";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { useSession } from "@/shared/state/session";
import { profitRuleLabel } from "@/shared/lib/labels";
import { useListViewColumns } from "@/shared/lib/listColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { ApartmentOutlined, CalendarOutlined, DollarCircleOutlined, FormOutlined, GiftOutlined, WalletOutlined } from "@ant-design/icons";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { Alert, Form, Input, InputNumber, Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { payrollApi, type PayrollMonth, type PayrollProject, type PayrollRow } from "../../shared/api/payroll.api";
import type { Pool, PoolBalance } from "../../shared/api/types/finance";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { EmployeeSelectControl } from "../../shared/forms/ResponsibleEmployeeSelect";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { compareMoney, hundredths } from "../../shared/lib/money";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { requiredPositiveMoneyRules } from "../../shared/lib/validators";
import { actionColumnWidth } from "../../shared/lib/actionColumnWidth";
import { StatRow, StatusTag, DateField, BusinessRegistrationModal, BusinessRegistrationSection, CompactActions, ConfirmButton, DataTable, ErrorBanner, HelpHint, InlineError, MoneyInput, MoneyText, PermissionButton, Select } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { PayrollEmployeeDetails } from "./PayrollEmployeeDetails";
import { ExpandedDetailSection } from "../../shared/ui/ExpandedDetailSection";
import { CopyableValue } from "../../shared/ui/CopyableValue";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { validatePayrollResources } from "./payrollResources";

type Action = "item" | "payment" | "project" | "settings" | null;
type PayrollDisplayRow = PayrollRow & { placeholder?: boolean };
type Values = { user_id: number; project_id: number; amount: string; note?: string;
  pool_id: number; occurred_on: Dayjs;
  name: string; kind: string; payday: number };
const STATUS: Record<PayrollRow["status"], string> = { DRAFT: "待结算", UNPAID: "待发放", PARTIAL: "部分发放", PAID: "已发放", SETTLED: "无需发放" };

function PayrollDetailGroup({ title, icon, mobile, children }: { title: string; icon: ReactNode; mobile: boolean; children: ReactNode[] }) {
  if (mobile && !children.length) return null;
  if (mobile) return <><Typography.Title level={3} className="ui-section-heading">{title}</Typography.Title>{children}</>;
  return <ExpandedDetailSection className="payroll-detail__group" title={title} icon={icon} count={`${children.length} 笔`}>
    {children.length ? children : <div className="payroll-detail__empty">暂无记录</div>}
  </ExpandedDetailSection>;
}

export function PayrollPanel({ pools, balances = {}, fundsReady, reloadFunds }: { pools: Pool[]; balances?: Record<number, PoolBalance>; fundsReady: boolean; reloadFunds: () => Promise<unknown> }) {
  const [month, setMonth] = useState("");
  const monthRef = useRef("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [periodChanging, setPeriodChanging] = useState(false);
  const periodChangingRef = useRef(false);
  const lastPeriodSelection = useRef<{ on?: string; previous: boolean } | null>(null);
  const [periodLookupFailed, setPeriodLookupFailed] = useState(false);
  const [salary, setSalary] = useState<PayrollMonth | null>(null);
  const summary = salary?.summary;
  const payday = summary?.payday;
  const unknownOrders = salary?.unidentified_pending_orders ?? [];
  const [projects, setProjects] = useState<PayrollProject[]>([]);
  const [error, setError] = useState<NormalizedError | null>(null);
  const salaryNeedsReload = useRef(false);
  const [loading, setLoading] = useState(false);
  const [action, setAction] = useState<Action>(null);
  const [target, setTarget] = useState<PayrollRow | null>(null);
  const [projectEdit, setProjectEdit] = useState<PayrollProject | null>(null);
  const [form] = Form.useForm();
  const selectedPool = Form.useWatch("pool_id", form) as number | undefined;
  const enteredAmount = Form.useWatch("amount", form) as string | undefined;
  const write = useAsyncAction();
  const draft = useIdempotencyDraft();
  const request = useRecoverableQuery(true);
  const periodRequest = useRecoverableQuery(true);
  const actionSession = useRequestSession(`${month}:${action ?? "page"}:${target?.user_id ?? ""}`);
  const { can } = useSession();
  const allEmployees = can("payroll.read.all");
  const { employees, activeEmployees, error: employeeError, loading: employeesLoading, settled: employeesSettled, reloadFresh } = useEmployeeOptions(allEmployees);
  const displayRows = useMemo<PayrollDisplayRow[]>(() => {
    const rows = salary?.items ?? [];
    if (!allEmployees || !month || error) return rows;
    const present = new Set(rows.map(row => row.user_id));
    return [...rows, ...activeEmployees.filter(employee => !present.has(employee.id)).map(employee => ({
      user_id: employee.id, user_name: employee.display_name || employee.username,
      profit: "0.00", bonus: "0.00", deduction: "0.00", carry: "0.00", gross: "0.00", result: "0.00",
      payable: "0.00", next_carry: "0.00", paid: "0.00", remaining: "0.00", status: "DRAFT" as const,
      locked_at: null, pending_orders: [], items: [], orders: [], payments: [], placeholder: true,
    }))];
  }, [allEmployees, month, error, salary, activeEmployees]);

  const reload = useCallback(async () => {
    if (!month) return;
    const token = request.start();
    salaryNeedsReload.current = true;
    setLoading(true);
    setError(null);
    setPeriodLookupFailed(false);
    try {
      const [salary, projectList] = await Promise.all([payrollApi.month(month, true), payrollApi.projects()]);
      if (!request.isCurrent(token)) return;
      validatePayrollResources(salary, projectList);
      if (salary.month !== month || salary.period_start !== month || salary.period_end !== periodEnd) {
        throw new Error("工资数据与所选期次不一致，请重新加载");
      }
      salaryNeedsReload.current = false;
      setSalary(salary);
      setProjects(projectList);
    } catch (err) {
      if (request.isCurrent(token)) {
        request.onFailure(token, err, reload);
        setSalary(null);
        setError(normalizeError(err));
      }
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [month, periodEnd, request]);
  const reloadRef = useRef(reload);
  useLayoutEffect(() => { reloadRef.current = reload; }, [reload]);
  useEffect(() => { void reload(); return () => request.invalidate(); }, [reload, request]);
  const selectPeriod = useCallback(async (on?: string, previous = false) => {
    // 切换期次时撤销旧工资补读，同一期尚未读完则在期次确认后重查。
    request.invalidate();
    setLoading(false);
    const token = periodRequest.start();
    lastPeriodSelection.current = { on, previous };
    periodChangingRef.current = true;
    setPeriodChanging(true);
    try {
      const selected = await payrollApi.period(on, previous);
      if (!periodRequest.isCurrent(token)) return;
      if (monthRef.current !== selected.start) {
        request.invalidate();
        salaryNeedsReload.current = false;
        setSalary(null);
        setLoading(true);
        monthRef.current = selected.start;
      } else if (salaryNeedsReload.current) {
        void reloadRef.current();
      }
      setMonth(selected.start);
      setPeriodEnd(selected.end);
      setError(null);
      setPeriodLookupFailed(false);
    } catch (err) {
      if (periodRequest.isCurrent(token)) {
        periodRequest.onFailure(token, err, () => void selectPeriod(on, previous));
        setPeriodLookupFailed(true);
        setError(normalizeError(err));
      }
    } finally {
      if (periodRequest.isCurrent(token)) {
        periodChangingRef.current = false;
        setPeriodChanging(false);
      }
    }
  }, [periodRequest, request]);
  useEffect(() => { void selectPeriod(undefined, true); return () => periodRequest.invalidate(); }, [periodRequest, selectPeriod]);

  function open(next: Action, row: PayrollRow | null = null) {
    if (periodChangingRef.current || loading || error || write.isPending() || (next === "payment" && !fundsReady)) return false;
    draft.reset();
    write.clearError();
    form.resetFields();
    setTarget(row);
    setProjectEdit(null);
    setAction(next);
    if (next === "payment") form.setFieldsValue({ amount: row?.remaining, occurred_on: dayjs() });
    if (next === "settings") form.setFieldsValue({ payday });
    return true;
  }
  function close() {
    if (write.isPending()) return;
    setAction(null);
    setTarget(null);
    draft.reset();
  }
  async function execute(fn: () => Promise<unknown>, funds = false) {
    if (periodChangingRef.current || loading || error) return;
    const token = actionSession.current();
    const done = await write.run(async () => { await fn(); return true; });
    if (!done) return;
    if (funds) void Promise.resolve().then(reloadFunds).catch(() => {
      appMessage.warning("工资发放已登记，但资金余额刷新失败，请手动刷新");
    });
    if (!actionSession.isCurrent(token)) return;
    close();
    await reload();
  }
  async function submit(values: Values) {
    if (action === "item") return execute(() => payrollApi.addItem(month, target?.user_id ?? values.user_id, { project_id: values.project_id, amount: values.amount, note: values.note }, draft.get().key));
    if (action === "payment" && target && fundsReady) {
      if (!pools.some(pool => pool.id === values.pool_id && pool.status === "ACTIVE")) {
        form.setFields([{ name: "pool_id", errors: ["付款账户已不可用，请重新选择"] }]);
        return;
      }
      if (compareMoney(values.amount, target.remaining) === 1) {
        form.setFields([{ name: "amount", errors: ["发放金额不能超过待发金额"] }]);
        return;
      }
      return execute(() => payrollApi.pay(month, target.user_id, { expected_revision: target.revision, pool_id: values.pool_id, amount: values.amount, note: values.note, occurred_on: values.occurred_on.format("YYYY-MM-DD") }, draft.get().key), true);
    }
    if (action === "project") return execute(() => projectEdit ? payrollApi.updateProject(projectEdit.id, values.name, projectEdit.active) : payrollApi.createProject(values.name, values.kind));
    if (action === "settings") return execute(() => payrollApi.saveSettings(values.payday));
  }
  const poolName = (id: number) => poolNames.get(id) ?? `账户 ${id}`;
  const isHistorical = summary?.is_historical;
  const paymentAmount = hundredths(enteredAmount ?? "");
  const available = selectedPool && balances[selectedPool] ? hundredths(balances[selectedPool].available) : null;
  const actionsBlocked = periodChanging || loading || Boolean(error) || write.pending;
  const periodLocked = Boolean(action) || write.pending;
  const mobile = useH5Viewport();
  const { poolNames } = usePoolIndex(pools);
  const canManage = allEmployees && can("payroll.manage");
  const canPay = allEmployees && can("payroll.pay");
  const canConfirm = allEmployees && can("payroll.confirm");
  const showActions = canManage || canPay || canConfirm;
  const payable = (row: PayrollDisplayRow) => Number(row.payable) > 0 && Number(row.remaining) > 0;
  const canSettleRow = (row: PayrollDisplayRow) => !row.placeholder && !row.locked_at && Number(row.payable) === 0;
  const actionWidth = mobile ? undefined : actionColumnWidth(displayRows, row => [
    canManage && !row.locked_at && 76, canPay && payable(row) && 72, canConfirm && canSettleRow(row) && 72,
  ]);
  const desktopPayment = !mobile && action === "payment";
  const actionIcon = {
    item: <DollarCircleOutlined aria-hidden />,
    payment: <WalletOutlined aria-hidden />,
    project: <FormOutlined aria-hidden />,
    settings: <CalendarOutlined aria-hidden />,
  }[action ?? "item"];
  const submitDisabled = action === "payment" && !fundsReady;
  const submitLabel = mobile || !action ? "确认" : {
    item: isHistorical ? "确认" : "确认登记",
    payment: "确认登记发放",
    project: projectEdit ? "确认" : "确认新增",
    settings: "保存设置",
  }[action];
  const { arrange, view: listView } = useListViewColumns("PAYROLL", !mobile);
  const moneyCell = { align: "right" as const, render: (value: string) => <MoneyText value={value} /> };
  const summaryMoney = { ...moneyCell, render: (value: string) => <MoneyText value={value} yuan={mobile} /> };
  const columns: ColumnsType<PayrollDisplayRow> = [
    { title: "员工", dataIndex: "user_name" },
    { title: "分润", dataIndex: "profit", ...moneyCell },
    { title: "奖金", dataIndex: "bonus", ...moneyCell },
    { title: "扣款", dataIndex: "deduction", ...moneyCell },
    { title: "上期结转", dataIndex: "carry", ...moneyCell },
    { title: "扣款前工资", dataIndex: "gross", ...moneyCell },
    { title: mobile ? "应发" : "应付实发", dataIndex: "payable", ...summaryMoney },
    { title: "已发", dataIndex: "paid", ...moneyCell },
    { title: "待发", dataIndex: "remaining", ...moneyCell, render: (value: string) =>
      mobile && compareMoney(value, "0") === 1
        ? <span className="payroll-outstanding"><MoneyText value={value} yuan /></span> : summaryMoney.render(value) },
    { title: "状态", dataIndex: "status", render: (value: PayrollRow["status"], row) => {
      const label = row.placeholder ? "未登记" : (row.pending_order_count ?? row.pending_orders.length) ? "分润待处理" : STATUS[value];
      const color = row.placeholder ? "default" : (row.pending_order_count ?? row.pending_orders.length) ? "warning"
        : value === "PAID" ? "success" : value === "PARTIAL" || value === "UNPAID" ? "processing" : "default";
      return <StatusTag status={value} color={color} label={label} />;
    } },
    { title: "操作", key: "actions", width: actionWidth, render: (_: unknown, row: PayrollDisplayRow) => <Space wrap size={8}>
      {canManage && !row.locked_at && <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => open("item", row)}>奖金/扣款</PermissionButton>}
      {canPay && payable(row) && <PermissionButton permission="payroll.pay" size="small" type="primary" disabled={!fundsReady || actionsBlocked || (!row.locked_at && Boolean((row.pending_order_count ?? row.pending_orders.length) || unknownOrders.length))} onClick={() => open("payment", row)}>登记发放</PermissionButton>}
      {canConfirm && canSettleRow(row) && <PermissionButton permission="payroll.confirm" size="small" disabled={actionsBlocked || Boolean((row.pending_order_count ?? row.pending_orders.length) || unknownOrders.length)} onClick={() => void execute(() => payrollApi.settle(month, row.user_id, row.revision))} loading={write.pending}>确认结算</PermissionButton>}
    </Space> },
  ];

  const renderDetails = (row: PayrollRow) => <div className={mobile ? "payroll-history" : "payroll-detail payroll-detail--desktop"}>
    {mobile && !row.pending_orders.length && !row.orders.length && !row.items.length && !row.payments.length &&
      <div className="muted">本期暂无工资明细</div>}
    {mobile ? row.pending_orders.map(item => <Alert key={item.order_id} type="warning" showIcon message={<>订单 {item.order_no ?? item.order_id} 分润{item.reason}，<a href={`#/business/ledger?allocation_order_id=${item.order_id}`}>前往处理</a>。</>} />) : row.pending_orders.length > 0 && (
      <Alert type="warning" showIcon message={
        <div className="payroll-detail__pending">
          <strong>分润待处理（{row.pending_orders.length} 笔）</strong>
          {row.pending_orders.map(item => (
            <a key={item.order_id} href={`#/business/ledger?allocation_order_id=${item.order_id}`}>
              {item.order_no ?? item.order_id} · {item.reason}
            </a>
          ))}
        </div>
      } />
    )}
    <PayrollDetailGroup title="订单分润" icon={<ApartmentOutlined />} mobile={mobile}>
      {row.orders.map(item => {
        const rule = profitRuleLabel(item.rule, item.direction)
          + (item.deferred_from ? ` · 补录分润（原期 ${item.deferred_from} 起）` : "");
        return mobile ? <div key={item.order_id}>订单 {item.order_no} · {rule} <MoneyText value={item.amount} yuan /></div> : (
          <div key={item.order_id} className="payroll-detail__entry">
            <div>订单 {item.order_no && <CopyableValue inline label="订单编号" value={item.order_no} />}<small>{rule}</small></div>
            <strong><MoneyText value={item.amount} /></strong>
          </div>
        );
      })}
    </PayrollDetailGroup>
    <PayrollDetailGroup title="奖金和扣款" icon={<GiftOutlined />} mobile={mobile}>
      {row.items.map(item => {
        const amount = <>{item.kind === "BONUS" ? "+" : "−"}<MoneyText value={item.amount} /></>;
        const remove = canManage && !row.locked_at && <ConfirmButton dialog permission="payroll.manage" size="small" danger disabled={actionsBlocked} title={`删除${item.name}？`} description="删除后该笔奖金或扣款将从工资中移除。" details={[{ label: "员工", value: row.user_name }, { label: "工资期次", value: month }, { label: item.name, value: <MoneyText value={item.amount} yuan /> }]} okText="确认删除" onConfirm={() => execute(() => payrollApi.removeItem(item.id))}>删除</ConfirmButton>;
        return mobile ? <H5Actions as="div" key={item.id}>
          {item.name} {amount}{item.note && <span className="payroll-detail__note"> · {item.note}</span>} {remove}
        </H5Actions> : (
          <div key={item.id} className="payroll-detail__entry">
            <div>{item.name}<small>{item.note || "无备注"}</small></div>
            <strong>{amount}</strong>
            {remove}
          </div>
        );
      })}
    </PayrollDetailGroup>
    <PayrollDetailGroup title="发放记录" icon={<WalletOutlined />} mobile={mobile}>
      {row.payments.map(item => mobile ? <div key={item.id}>
        {item.occurred_on} · {poolName(item.pool_id)} <MoneyText value={item.amount} yuan />
        <div className="payroll-detail__note">流水 {item.flow_no} · 操作人 {item.operator} · {item.voided_at ? "历史已撤销" : "已锁定"}</div>
        {item.deduction_flow_no && <div className="payroll-detail__note">应发 {item.gross_amount} · 扣款 {item.deduction_amount} · 流水 {item.deduction_flow_no}</div>}
        {item.note && <div className="payroll-detail__note">{item.note}</div>}
      </div> : (
        <div key={item.id} className="payroll-detail__entry payroll-detail__payment">
          <div>{item.occurred_on}<small>流水 <CopyableValue inline label="流水编号" value={item.flow_no} /></small>
            {item.deduction_flow_no && <small>应发 {item.gross_amount} · 扣款 {item.deduction_amount} · 流水 <CopyableValue inline label="扣款流水编号" value={item.deduction_flow_no} /></small>}</div>
          <div>{poolName(item.pool_id)}<small>操作人 {item.operator}</small></div>
          <strong><MoneyText value={item.amount} /></strong>
          <StatusTag status={item.voided_at ? "VOIDED" : "LOCKED"} label={item.voided_at ? "历史已撤销" : "已锁定"} />
          {item.note && <small className="payroll-detail__note">{item.note}</small>}
        </div>
      ))}
    </PayrollDetailGroup>
    {row.locked_at && <div className="payroll-detail__locked">锁定时间：{formatDateTimeMinute(row.locked_at)}</div>}
  </div>;

  const renderExpandedDetail = (row: PayrollDisplayRow) => row.detail_required
    ? !loading && <PayrollEmployeeDetails key={month + ":" + row.user_id} month={month} employee={row.user_id} render={renderDetails} />
    : renderDetails(row);

  const choosingEmployee = action === "item" && !target;
  const employeeNotice = <ErrorBanner error={employeeError ? { ...employeeError, message: "员工名单加载失败" } : null}
    onRetry={() => void reloadFresh().catch(() => undefined)} retrying={employeesLoading} />;
  const help = <>
    {payday === null && "尚未设置发薪日。"}
    {payday && `每月 ${payday} 日发薪，当月没有这一天时按月末计算。每期结束后的首个发薪日起提醒，直至该期结清。`}
    工资按系统业务期次核算。请填写员工实得金额，系统不会自动转账。
  </>;
  const period = <span className="payroll-period">{month && periodEnd ? `${month} 至 ${periodEnd}` : "正在加载工资期次"}</span>;
  const datePicker = <DateField className={mobile ? undefined : "ui-control-width-140"} value={month ? dayjs(month) : null} allowClear={false} disabled={periodLocked} aria-label="选择工资期次日期" onChange={value => value && void selectPeriod(value.format("YYYY-MM-DD"))} />;
  const shortcuts = <>
    <PermissionButton permission="payroll.read" disabled={!month || periodLocked} onClick={() => void selectPeriod(dayjs(month).subtract(1, "day").format("YYYY-MM-DD"))}>上一期</PermissionButton>
    <PermissionButton permission="payroll.read" disabled={!periodEnd || periodLocked} onClick={() => void selectPeriod(dayjs(periodEnd).add(1, "day").format("YYYY-MM-DD"))}>下一期</PermissionButton>
    <PermissionButton permission="payroll.read" disabled={periodLocked} onClick={() => void selectPeriod()}>本期</PermissionButton>
  </>;
  const tools = canManage && <>
    <ListActionButton permission="payroll.manage" disabled={!month || actionsBlocked}
      onClick={() => open("item")}>{isHistorical ? "登记历史工资" : "登记奖金/扣款"}</ListActionButton>
    <PermissionButton permission="payroll.manage" disabled={actionsBlocked} onClick={() => open("project")}>新增工资项目</PermissionButton>
    <PermissionButton permission="payroll.manage" disabled={actionsBlocked} onClick={() => open("settings")}>发薪日设置</PermissionButton>
  </>;
  const visibleColumns = arrange(showActions ? columns : columns.filter(column => column.key !== "actions"));
  const pageSize = listView?.page_size ?? 20;
  const table = (!mobile || !error || displayRows.length > 0) && <DataTable<PayrollDisplayRow>
    key={month} rowKey={row => String(row.user_id)} loading={loading} rows={displayRows}
    loadFailed={Boolean(error)} emptyText={error ? "工资数据不可用，请点击重试" : undefined}
    pageSize={pageSize} pagination={mobile ? h5FinancePagination(1, pageSize, displayRows.length) : undefined}
    {...(mobile ? h5PayrollLayout(visibleColumns, renderExpandedDetail) : {
      columns: visibleColumns, expandable: {
        expandedRowRender: (row, _index, _indent, isExpanded) => isExpanded && renderExpandedDetail(row),
      },
    })} />;
  const pendingLinks = <Space wrap className={mobile ? "h5-detail-panel" : undefined}>
    {unknownOrders.map(item => <a key={item.order_id} href={`#/business/ledger?allocation_order_id=${item.order_id}`}>{item.order_no ?? item.order_id}：{item.reason}</a>)}
  </Space>;
  const content = <>
    {mobile ? canManage && <div className="payroll-toolbar">{tools}</div> :
      <DesktopToolbar className="payroll-toolbar" criteria={<>{datePicker}{period}{shortcuts}</>} tools={tools} />}
    {payday === null && <Typography.Paragraph type="secondary">尚未设置发薪日。</Typography.Paragraph>}
    {isHistorical && <Typography.Paragraph type="secondary">历史期次手工登记工资，发放后才生成资金流水。</Typography.Paragraph>}
    {!mobile && summary?.payment_due && <Alert type="info" showIcon message="所选期次已到发薪日，请核对工资并登记发放或确认结算。" />}
    <ErrorBanner error={error} retrying={loading || periodChanging} retryText={mobile ? "重试" : fundsReady ? undefined : "重新加载工资"} onRetry={can("payroll.read") ? () => {
      const selection = lastPeriodSelection.current;
      void (periodLookupFailed && selection ? selectPeriod(selection.on, selection.previous) : month ? reload() : selectPeriod(undefined, true));
    } : undefined} />
    {!choosingEmployee && employeeNotice}
    {!action && <InlineError error={write.error} />}
    {mobile && summary && !loading && !error && <H5PayrollTotals summary={summary} />}
    {mobile && unknownOrders.length > 0 && <H5PayrollPending count={unknownOrders.length}>{pendingLinks}</H5PayrollPending>}
    {!mobile && unknownOrders.length > 0 && <Alert className="payroll-pending-warning" type="warning" showIcon message="存在无法确定分润人员的待处理订单，请先处理后再结算工资。" description={
      <H5Disclosure summary={<>查看 {unknownOrders.length} 笔待处理订单</>}>
        {pendingLinks}
      </H5Disclosure>
    } />}
    {!mobile && summary && !loading && !error && <StatRow
      illustrations={[["wallet", "blue"], ["coins", "green"], ["clock", "orange"]]} items={[
        { label: "应发", amount: summary.payable },
        { label: "已发", amount: summary.paid },
        { label: "待发", amount: summary.remaining },
      ]} />}
    {mobile ? <H5FinanceList className="h5-payroll-list" title="工资明细" unit="人"
      count={loading || !salary || error ? null : displayRows.length}
      extra={<HelpHint label="工资发放">{help}</HelpHint>}>
      {table}
    </H5FinanceList> : table}
    {(!mobile || projects.length > 0) && <section className="payroll-projects">
      <Typography.Title level={3} className="ui-section-heading">工资项目</Typography.Title>
      {!mobile && !loading && !error && projects.length === 0 && <Typography.Text type="secondary">暂无工资项目</Typography.Text>}
      <Space wrap>{projects.map(project => {
        const buttons = canManage && <>
          <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => { if (!open("project")) return; setProjectEdit(project); form.setFieldsValue({ name: project.name, kind: project.kind }); }}>编辑</PermissionButton>
          <PermissionButton permission="payroll.manage" size="small" disabled={actionsBlocked} onClick={() => void execute(() => payrollApi.updateProject(project.id, project.name, !project.active))}>{project.active ? "停用" : "启用"}</PermissionButton>
        </>;
        return <span key={project.id} className="payroll-project">
          <span>{project.name}（{project.kind === "BONUS" ? "奖金" : "扣款"}{project.active ? "" : "，已停用"}）</span>
          {mobile ? <H5Actions as="span">{buttons}</H5Actions> : buttons}
        </span>;
      })}</Space>
    </section>}
  </>;
  return <>
    <ListPanelCard desktopLayout="summary" className="payroll-panel" title="工资发放"
      help={mobile ? undefined : help}
      primaryControl={mobile && <div className="payroll-range"><CalendarOutlined aria-hidden />{period}</div>}
      filters={mobile && <>{datePicker}{shortcuts}</>} filterClassName="payroll-filters" filterLayout="flex">
      {content}
    </ListPanelCard>
    <BusinessRegistrationModal desktopMinWidth={action === "item" || action === "payment" ? 900 : undefined} fieldCount={4} title={{ item: isHistorical ? "登记历史工资" : "登记奖金/扣款", payment: "登记工资发放", project: projectEdit ? "编辑工资项目" : "新增工资项目", settings: "设置发薪日" }[action ?? "item"]}
      h5FormCards h5Sheet="adaptive" footer={mobile ? null : undefined}
      desktopPresentation={{
        icon: actionIcon,
        hint: desktopPayment ? "仅登记发放，不自动转账" : undefined,
      }}
      wrapClassName="payroll-modal registration-design" open={Boolean(action)}
      okText={submitLabel} cancelText="取消"
      onCancel={close} onOk={() => form.submit()} confirmLoading={write.pending}
      okButtonProps={{ disabled: submitDisabled }}
      cancelButtonProps={{ disabled: desktopPayment && write.pending }}
      maskClosable={!write.pending} closable={!write.pending} destroyOnHidden
      formProps={{
        form,
        onFinish: values => void submit(values),
        disabled: write.pending,
      }}
      renderContent={(registrationForm) => (
        <>
          <InlineError error={write.error} />
          {action === "payment" && !fundsReady && <Alert type="warning" showIcon message="资金账户或余额未就绪，请重新加载后再登记发放。" />}
          {choosingEmployee && employeeNotice}
          {registrationForm}
        </>
      )}
    >
      {target && (action === "payment" ? (
        <div className="payroll-payment-summary">
          <div><strong>{target.user_name}</strong><span>{month} 至 {periodEnd}</span></div>
          <div><span>待发金额</span><strong>¥ <MoneyText value={target.remaining} /></strong></div>
          {mobile && <span>仅登记发放，不自动转账</span>}
        </div>
      ) : <Typography.Paragraph>{target.user_name} · {month} 工资</Typography.Paragraph>)}
      <BusinessRegistrationSection title="工资信息" h5Icon={actionIcon} h5Submit={
        <CompactActions divider={false} cancelDisabled={write.pending}>
          <PermissionButton permission={action === "payment" ? "payroll.pay" : "payroll.manage"} type="primary"
            htmlType="submit" className="h5-form-submit" loading={write.pending} disabled={submitDisabled}>{submitLabel}</PermissionButton>
        </CompactActions>
      }>
      {action === "item" && <>
        {!target && <Form.Item name="user_id" label="员工" rules={[{ required: true }]}>
          {mobile || isHistorical
            ? <Select showSearch loading={employeesLoading} disabled={employeesLoading || Boolean(employeeError) || write.pending}
                optionFilterProp="label" options={employees.map(item => ({ value: item.id, label: item.display_name || item.username }))} />
            : <EmployeeSelectControl employees={activeEmployees} loading={employeesLoading}
                disabled={!employeesSettled || Boolean(employeeError) || write.pending} />}
        </Form.Item>}
        <Form.Item name="project_id" label="工资项目" rules={[{ required: true }]}><Select options={projects.filter(item => item.active).map(item => ({ value: item.id, label: `${item.name}（${item.kind === "BONUS" ? "奖金" : "扣款"}）` }))} /></Form.Item>
      </>}
      {action === "payment" && <>
        <Form.Item name="pool_id" label="付款账户" rules={[{ required: true }]}>
          <Select placeholder={desktopPayment ? "请选择付款账户" : undefined} options={pools.map(pool => ({ value: pool.id, label: pool.name, disabled: pool.status !== "ACTIVE" }))} />
        </Form.Item>
        <Form.Item hidden name="occurred_on" label="发放日期" rules={[{ required: true }]}><DateField /></Form.Item>
      </>}
      {action === "payment" && paymentAmount !== null && available !== null && paymentAmount > available ? <Alert type="warning" showIcon message="该账户可用余额不足，登记后余额可能为负。" /> : null}
      {["item", "payment"].includes(action ?? "") && <Form.Item name="amount" label={action === "payment" ? "员工实发金额" : "金额"} rules={requiredPositiveMoneyRules("金额", { maxIntegerDigits: 16 })}><MoneyInput /></Form.Item>}
      {(action === "item" || action === "payment") && <Form.Item name="note" label="备注"><Input.TextArea placeholder={desktopPayment ? "选填" : undefined} /></Form.Item>}
      {action === "project" && <><Form.Item name="name" label="项目名称" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="kind" label="类型" rules={[{ required: true }]}><Select disabled={Boolean(projectEdit)} options={[{ value: "BONUS", label: "奖金" }, { value: "DEDUCTION", label: "扣款" }]} /></Form.Item></>}
      {action === "settings" && <Form.Item name="payday" label="每月发薪日" rules={[{ required: true }]}><InputNumber min={1} max={31} precision={0} /></Form.Item>}
      </BusinessRegistrationSection>
    </BusinessRegistrationModal>
  </>;
}
