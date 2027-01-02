import { ModalLoading } from "@/shared/ui/modals/ModalLoading";
import { BalanceDetailModal } from "./BalanceDetailModal";
import { BalanceNavigation } from "./balanceReturn";
import { useSession } from "@/shared/state/session";
import { sumMoney } from "@/shared/lib/money";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { DailyFundsTrend } from "./DailyFundsTrend";
import { H5FundsCapital, H5FundsPeriod } from "@h5/finance/overview/H5FundsOverview";
import { H5FundsAccounts } from "@h5/finance/overview/H5FundsAccounts";
import { OccupiedOrdersModal, type OccupationKind } from "./OccupiedOrdersModal";
import { memo, startTransition, useEffect, useContext, useDeferredValue, useId, useLayoutEffect, useRef, useCallback, useState } from "react";
import { useOverviewPools } from "./useOverviewPools";
import { Skeleton } from "antd";
import { SwapOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { BalanceBar, DesktopFundsCapital, DesktopFundsPeriod, DesktopPoolName } from "./DesktopFundsOverview";
import type { ColumnsType } from "antd/es/table";
import { DataTable, MoneyText, PermissionButton, PermissionGate, StatRow, StatusTag } from "../../shared/ui";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import type { FinancePageController } from "../controller/useFinancePageController";
import { POOL_STATUS_LABEL } from "../../shared/lib/labels";
import { money } from "../../shared/lib/format";
import type { FinanceOverview, Pool } from "../../shared/api/types/finance";


const transitHint = "在途成本不含押金收支，按当前在库订单已入账的累计支出减收入计算。";
const installmentHint = "分期资金占用按未结束的分期逐单计算尚未收回的投入，已回本按零计。";

function FundsComposition({ overview, active = true, mobile = false, onDeposit, onAccount, prepareAccount, onOccupation }: { active?: boolean; overview: FinanceOverview; mobile?: boolean; onDeposit?: () => void; onAccount?: (id: number, day?: string) => void; prepareAccount?: () => void; onOccupation: (kind: OccupationKind) => void }) {
  const { restore } = useContext(BalanceNavigation);
  const [balanceOpen, setBalanceOpen] = useState(!mobile && !!restore && !restore.day);
  useLayoutEffect(() => { if (!active) setBalanceOpen(false); }, [active]);
  const { available, deposit_held, in_transit_cost } = overview;
  const items = [
    { label: "可用余额", value: available, onClick: () => {
      setBalanceOpen(true);
      if (onAccount && overview.items.length) prepareAccount?.();
    } },
    { label: "在途成本", value: in_transit_cost, hint: transitHint, onClick: () => onOccupation("transit") },
    { label: "押金占用", value: deposit_held, onClick: onDeposit },
    { label: "分期资金占用", value: overview.installment_occupied, hint: installmentHint + "在库订单、押金和内部划转不计入。", onClick: () => onOccupation("installment") },
  ];
  const help = transitHint + "押金占用为当前在押余额。" + installmentHint;
  const Capital = mobile ? H5FundsCapital : DesktopFundsCapital;
  return <><Capital overview={overview} items={items} help={help} />
    {balanceOpen && !mobile && <BalanceDetailModal overview={overview} onAccount={onAccount} close={() => setBalanceOpen(false)} />}
    {balanceOpen && mobile && <BusinessActionModal open title="可用余额明细" onCancel={() => setBalanceOpen(false)}
      footer={<button type="button" className="funds-detail-link" onClick={() => setBalanceOpen(false)}>返回总览</button>}>
      <p>可用余额合计 <MoneyText value={available} yuan strong /></p>
      <DataTable rows={overview.items} rowKey="pool_id" pagination={false} h5Summary={["account", "balance"]}
        emptyText="暂无可见资金账户" columns={[
          { key: "account", title: "资金账户", dataIndex: "pool_name" },
          { key: "balance", title: "可用余额", align: "right", render: (_, row) => onAccount
            ? <button type="button" className="funds-detail-link" onClick={() => onAccount(row.pool_id)}><MoneyText value={row.available} yuan /></button>
            : <MoneyText value={row.available} yuan /> },
        ]} />
    </BusinessActionModal>}
  </>;
}

type OverviewActions = { prepareAccount?: () => void; onDay?: (day: string, direction: "inflow" | "outflow") => void; onDeposit?: (pool?: number) => void; onAccount?: (id: number, day?: string, direction?: "IN" | "OUT") => void; onInflow?: () => void; onOutflow?: () => void; onPending?: () => void };

function PeriodSummary({ overview, mobile = false, onInflow, onOutflow, onPending }: OverviewActions & { overview: FinanceOverview; mobile?: boolean }) {
  const { period } = overview;
  const items = [
    { label: "期初余额", amount: period.opening },
    { label: "流入", amount: period.inflow, onClick: onInflow },
    { label: "流出", amount: period.outflow, onClick: onOutflow },
    { label: "净流入", amount: period.net },
  ];
  const periodHelp = `统计至 ${period.as_of}，本期流入和流出均不含内部划转。`;
  if (mobile) return <H5FundsPeriod onPending={onPending} overview={overview} items={items} help={periodHelp} />;
  return <DesktopFundsPeriod onPending={onPending} overview={overview} items={items} help={periodHelp} />;
}

const TrendSkeleton = memo(function TrendSkeleton() {
  return <ListPanelCard title="每日收支趋势" className="daily-funds-trend-card" showH5Title>
    <Skeleton paragraph={{ rows: 4 }} />
  </ListPanelCard>;
});

function OverviewSkeleton({ mobile = false }: { mobile?: boolean }) {
  const panels = <>
    <section className={mobile ? "h5-funds-capital" : "visual-panel"} aria-busy="true" aria-label="正在加载资金构成">
      <Skeleton avatar={{ size: 72 }} paragraph={{ rows: 4 }} />
    </section>
    <section className={mobile ? "h5-funds-period" : "visual-panel"} aria-busy="true" aria-label="正在加载本期资金变化">
      <Skeleton paragraph={{ rows: 4 }} />
    </section>
  </>;
  return mobile ? panels : <div className="desktop-visuals">{panels}</div>;
}

type OverviewFunds = { refreshingOverview?: FinanceOverview | null } & Pick<FinancePageController["funds"], "pools" | "balances" | "overview" | "totalAvailable" | "totalDeposit" | "openTransfer" | "fundsLoading" | "fundsReady" | "fundsError" | "reloadFunds">;

// 弹窗和员工加载只改变父级操作函数。保持已提交的最新回调，权限移除时立即撤掉入口。
function useOverviewAction<Args extends unknown[]>(action?: (...args: Args) => void) {
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; }, [action]);
  const invoke = useCallback((...args: Args) => latest.current?.(...args), []);
  return action && invoke;
}

export function OverviewTab({ ctrl, active, ...actions }: OverviewActions & { active?: boolean; ctrl: OverviewFunds }) {
  return <OverviewContent {...ctrl} active={active}
    openTransfer={useOverviewAction(ctrl.openTransfer)!}
    prepareAccount={useOverviewAction(actions.prepareAccount)}
    onAccount={useOverviewAction(actions.onAccount)}
    onDeposit={useOverviewAction(actions.onDeposit)}
    onDay={useOverviewAction(actions.onDay)}
    onInflow={useOverviewAction(actions.onInflow)}
    onOutflow={useOverviewAction(actions.onOutflow)}
    onPending={useOverviewAction(actions.onPending)} />;
}

const OverviewContent = memo(function OverviewContent({
  active = true, onAccount, onDeposit, prepareAccount, onDay, onInflow, onOutflow, onPending, ...ctrl
}: OverviewActions & OverviewFunds & { active?: boolean }) {
  const periodActions = { onDay, onInflow, onOutflow, onPending };
  // 重新加载账户会短暂卸载资金构成，订单详情和返回路径在此期间仍需保留。
  const [kind, setKind] = useState<OccupationKind>();
  useLayoutEffect(() => { if (!active) setKind(undefined); }, [active]);
  const occupation = active && kind && <ModalLoading title="占用明细" onCancel={() => setKind(undefined)}>
    <OccupiedOrdersModal kind={kind} close={() => setKind(undefined)} reloadFunds={ctrl.reloadFunds} />
  </ModalLoading>;
  const { pools, balances, totalAvailable, totalDeposit, openTransfer, fundsLoading, fundsReady, fundsError } = ctrl;
  const overview = fundsReady ? ctrl.overview : ctrl.refreshingOverview;
  const ready = !fundsError && overview;
  // 只延后首次绘制下方图表和账户表，不保留上一份余额。
  const accountsReady = Boolean(ready && (fundsReady || pools.length));
  const showDetails = useDeferredValue(accountsReady);
  // 预挂页首次激活后再装配下方区块，不等接口返回。直达页照常展示加载表头。
  const [panelsMounted, setPanelsMounted] = useState(active);
  useEffect(() => {
    if (!active || panelsMounted) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setPanelsMounted(true)));
    });
    return () => cancelAnimationFrame(frame);
  }, [active, panelsMounted]);
  const trend = !fundsError && (ready && panelsMounted && accountsReady
    ? <DailyFundsTrend overview={ready} onAccount={onAccount} onOpen={periodActions.onDay} />
    : <TrendSkeleton />);
  const { rows, canTransferBetweenPools } = useOverviewPools(pools);
  const noticeId = useId();
  const unavailable = fundsError ? "不可用" : null;
  const mobile = useH5Viewport();
  const { arrange: arrangeFundPoolColumns, isVisible } = useListViewColumns("FUND_POOLS");
  const { can } = useSession();
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState<string>();
  const search = !mobile && isVisible("pool_code") ? keyword.trim().toLowerCase() : "";
  const state = !mobile && isVisible("status") ? status : undefined;
  const filtered = Boolean(search || state);
  const accounts = mobile ? rows : rows.filter(row =>
    (!state || row.status === state) && (!search || [row.name, row.code].some(text => text.toLowerCase().includes(search))))
    .sort((a, b) => Number(b.status === "ACTIVE") - Number(a.status === "ACTIVE"));
  const filters = (isVisible("pool_code") || isVisible("status")) && <>
    {isVisible("pool_code") && <SearchField className="ui-filter-search" aria-label="资金账户搜索" placeholder="账户名称 / 编号" value={keyword}
      onChange={event => setKeyword(event.target.value)} />}
    {isVisible("status") && <ToolbarSelect aria-label="资金账户状态" placeholder="全部状态" value={status} allowClear
      options={Object.entries(POOL_STATUS_LABEL).map(([value, label]) => ({ value, label }))} onChange={setStatus} />}
    {filtered && fundsReady && !fundsError && isVisible("available") && accounts.every(row => balances[row.id]?.available != null) &&
      <span className="funds-account-subtotal">可用余额小计 <MoneyText value={sumMoney(accounts.map(row => balances[row.id].available))} yuan /></span>}
  </>;
  const transferDisabled = !fundsReady || fundsLoading || Boolean(fundsError) || !canTransferBetweenPools;
  const showBars = !mobile && isVisible("pool_code") && isVisible("available");
  const maximum = showBars && overview
    ? overview.items.reduce((max, item) => Math.max(max, Math.abs(Number(item.available))), 0) : 0;
  function accountAmount(value?: string, strong = false) {
    const amount = <MoneyText value={value} strong={strong} yuan={mobile} />;
    if (!mobile && strong && value?.startsWith("-") && !/^-0+(?:\.0+)?$/.test(value)) return <span className="funds-negative">{amount}</span>;
    return mobile && money(value).length >= 12 ? <span className="h5-account-long">{amount}</span> : amount;
  }
  function flowAmount(row: Pool, direction: "IN" | "OUT") {
    const income = direction === "IN";
    const value = balances[row.id]?.[income ? "income" : "expense"];
    if (mobile || value == null) return accountAmount(value);
    const amount = <MoneyText value={value} tone={/^-?0+(?:\.0+)?$/.test(value) ? "plain" : income ? "income" : "expense"} />;
    return onAccount ? <button type="button" className="funds-detail-link" aria-label={`查看${row.name}${income ? "收入" : "支出"}流水`}
      onClick={() => onAccount(row.id, undefined, direction)}>{amount}</button> : amount;
  }
  const accountHelp = "各账户收入、支出累计至今天，含内部划转。";
  const poolColumns: ColumnsType<Pool> = [
    {
      title: "资金账户",
      key: "pool_code",
      dataIndex: "name",
      render: (_v, row) => mobile ? row.name : <><DesktopPoolName name={row.name} />{row.is_default && <StatusTag status="DEFAULT" color="blue" label="默认" />}</>,
      className: "ui-col-wrap",
      onCell: () => ({ className: "ui-col-wrap" }),
    },
    { title: "状态", dataIndex: "status", width: 100, render: (v: string) => <StatusTag status={v} label={POOL_STATUS_LABEL[v]} optionSet="POOL_STATUS" /> },
    { title: "收入", key: "income", align: "right", width: mobile ? undefined : 132, render: (_v, row) => flowAmount(row, "IN") },
    { title: "支出", key: "expense", align: "right", width: mobile ? undefined : 132, render: (_v, row) => flowAmount(row, "OUT") },
    { title: "押金", key: "deposit_held", align: "right", width: mobile ? undefined : 132, render: (_v, row) => onDeposit && balances[row.id]
      ? <button type="button" className="funds-detail-link" aria-label={`查看${row.name}押金占用`}
        onClick={event => { event.stopPropagation(); onDeposit(row.id); }}>{accountAmount(balances[row.id].deposit_held)}</button>
      : accountAmount(balances[row.id]?.deposit_held) },
    { title: "可用余额", key: "available", align: "right", width: mobile ? undefined : 132, render: (_v, row, index) => <>
      {onAccount && balances[row.id] ? <button type="button" className="funds-detail-link" aria-label={`查看${row.name}账户明细`}
        onClick={event => { event.stopPropagation(); onAccount(row.id); }}>{accountAmount(balances[row.id].available, true)}</button>
        : accountAmount(balances[row.id]?.available, true)}
      {showBars && maximum > 0 && balances[row.id] && <BalanceBar value={balances[row.id].available} maximum={maximum} index={index} />}
      {balances[row.id]?.adjustment && !/^-?0+(?:\.0+)?$/.test(balances[row.id].adjustment!) &&
        <div className="muted">含累计校准 <MoneyText value={balances[row.id].adjustment} yuan={mobile} /></div>}
    </> },
    { title: "操作", key: "actions", width: 88, render: (_, row) => row.status === "ACTIVE" &&
      <PermissionButton permission="finance.transfer" size="small" aria-label={`从${row.name}划转`}
        disabled={transferDisabled} onClick={() => openTransfer(row.id)}>划转</PermissionButton> },
  ];
  const columns = arrangeFundPoolColumns(poolColumns).filter(column => column.key !== "actions" || (!mobile && can("finance.transfer")));
  const table = {
    className: "finance-overview-records",
    columns,
    rows: ready && columns.length ? accounts : [],
    pagination: false as const,
    loadFailed: Boolean(fundsError),
    emptyText: fundsError ? "资金数据不可用，请点击重新加载" : columns.length ? (filtered ? "没有符合条件的资金账户" : "暂无可见资金账户") : "当前没有可显示的列",
    loading: !accountsReady && !fundsError,
  };
  const insufficient = fundsReady && !fundsLoading && !fundsError && !canTransferBetweenPools;
  const transferNotice = insufficient && <PermissionGate permission="finance.transfer">
    <p className="muted" id={noticeId}>划转需要至少两个启用的资金账户</p>
  </PermissionGate>;
  const transfer = <ListActionButton permission="finance.transfer"
    icon={<SwapOutlined aria-hidden />}
    aria-describedby={insufficient ? noticeId : undefined}
    disabled={transferDisabled} onClick={() => openTransfer()}>
    划转
  </ListActionButton>;

  if (mobile) return <ListPanelCard title="总览" className="funds-overview">
    {ready ? <>
      <FundsComposition prepareAccount={prepareAccount} active={active} overview={ready} onAccount={onAccount} onDeposit={onDeposit && (() => onDeposit())} onOccupation={setKind} mobile />
      <PeriodSummary {...periodActions} overview={ready} mobile />
    </> : fundsError ? <H5FundsCapital failed /> : <OverviewSkeleton mobile />}
    {trend}
    {panelsMounted && (accountsReady || fundsError) && <H5FundsAccounts {...table} rows={showDetails ? table.rows : []} loading={table.loading || Boolean(ready && !showDetails)}
      transferNotice={transferNotice} count={ready ? ready.items.length : null}
      help={accountHelp} transfer={transfer} />}
    {occupation}
  </ListPanelCard>;
  return <div className="funds-dashboard">
    <h2 className="ui-visually-hidden">资金总览</h2>
    {ready ? <div className="desktop-visuals">
      <FundsComposition prepareAccount={prepareAccount} active={active} overview={ready} onAccount={onAccount} onDeposit={onDeposit && (() => onDeposit())} onOccupation={setKind} />
      <PeriodSummary {...periodActions} overview={ready} />
    </div> : !fundsError ? <OverviewSkeleton /> : <div className="finance-capital-panel" aria-busy={fundsLoading}>
      <StatRow className="finance-capital" items={[
        { label: "资金总额", amount: unavailable },
        { label: "可用余额", amount: totalAvailable },
        { label: "押金占用", amount: totalDeposit },
        { label: "在途成本", amount: unavailable },
        { label: "分期资金占用", amount: unavailable },
      ]} />
    </div>}
    {trend}
    {panelsMounted && <section aria-label="资金账户">
      <ListPanelCard title="资金账户" help={accountHelp} filters={filters} filterLayout="flex" className="funds-overview" headingLevel={3} notices={transferNotice}
        titleExtra={fundsReady && <span className="desk-count">{accounts.length} 个</span>} createAction={transfer}>
        <DataTable<Pool> {...table} />
      </ListPanelCard>
    </section>}
    {occupation}
  </div>;
});
