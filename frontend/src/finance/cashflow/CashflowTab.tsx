import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { preloadLedgerDetail } from "@/business/shared/order_detail/LedgerOrderDetail";
import { warmLedgerModules } from "@/app/pagePrefetch";
import { canWarmModules } from "@/shared/lib/networkWarmup";
import { openOrderDetail, type OrderDetailRead } from "@/business/shared/order_detail/orderDetailRead";
import { saveHistoryEntryState } from "@/shared/lib/historyEntryState";
import { CashflowRecordLink } from "./CashflowRecordLink";
import { distinguishPools } from "../shared/poolOptions";
import { CalendarOutlined, CloseOutlined } from "@ant-design/icons";
import { useSession } from "../../shared/state/session";
import { ordersApi } from "@/shared/api/orders-api/orders";
import { OrderDetailDialog } from "@/business/shared/order_detail/OrderDetailDialog";
import { Suspense, forwardRef, memo, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { currentReportPeriod, previousReportPeriod, samePeriod } from "../../shared/lib/reportPeriod";
import { usePoolIndex } from "../shared/usePoolIndex";
import { h5FinancePagination } from "@h5/finance/shared/H5FinanceReport";
import { H5CashflowList, h5CashflowLayout } from "@h5/finance/cashflow/H5Cashflow";
import { h5ParentState } from "@h5/shared/ui/h5NavigationState";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import { studioCategories } from "../shared/studioCategories";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { SearchInput } from "@/shared/ui/filters/SearchInput";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/toolbar/ToolbarSelect";
/** 资金明细 Tab：资金流水列表与筛选。 */
import { ListFilterResetButton } from "@/shared/ui/filters/ListFilterResetButton";
import { Typography } from "antd";
import { Link, UNSAFE_LocationContext, useNavigate } from "react-router-dom";
import type { ColumnsType } from "antd/es/table";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DataTable, ErrorBanner, ExportButton, MoneyText } from "../../shared/ui";
import { H5CashflowTotals } from "@h5/finance/shared/H5CashflowTotals";
import { FinanceTotals } from "../shared/FinanceTotals";
import type { AmountCountItem } from "../shared/AmountCountSummary";
import { CashflowProof } from "../shared/ProofGallery";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { CopyableValue } from "../../shared/ui/CopyableValue";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { configurableLabel, useOptionSetWithHistory } from "@/shared/lib/options/optionSets";
import "../shared/CashflowCells.css";
import "./CashflowTab.css";
import { ProofIssueLink } from "./ProofIssueLink";
import {
  ACCOUNTING_ATTRIBUTE_LABEL,
  CASHFLOW_CATEGORY_LABEL,
  FUND_FLOW_SOURCE_LABEL,
  STUDIO_EXPENSE_ITEM_SET,
  STUDIO_INCOME_ITEM_SET,
} from "../../shared/lib/labels";
import type { useCashflowResources } from "./useCashflowResources";
import type { Cashflow, Pool } from "../../shared/api/types/finance";
import { lazyPage } from "@/shared/reload/moduleRecovery";
import { DetailLoading } from "@/shared/ui/PageLoading";
import type { BusinessPeriodPickerProps } from "@/shared/ui/BusinessPeriodPicker";
import type { PeriodState } from "../../shared/state/businessPeriod";
import { cashflowCategoryOptions } from "./cashflowCategoryOptions";

const BusinessPeriodPicker = lazyPage(() => import("../../shared/ui/BusinessPeriodPicker").then(m => ({ default: m.BusinessPeriodPicker })));

// 筛选栏会分别克隆日期范围和快捷选项，必须把 part 传到日期组件。
function CashflowPeriodPicker(props: BusinessPeriodPickerProps) {
  return <Suspense fallback={<DetailLoading compact message="正在加载日期区间…" />}>
    <BusinessPeriodPicker {...props} />
  </Suspense>;
}

const LEDGER_TYPE_LABEL: Record<string, string> = {
  BUSINESS: "业务资金",
  STUDIO: "工作室运营",
};

type CashflowTabResources = Pick<ReturnType<typeof useCashflowResources>,
  "cashflowSortDesc" |
  "setCashflowSortDesc" |
  "cashflows" |
  "cashflowKeyword" |
  "setCashflowKeyword" |
  "cashflowPoolId" |
  "setCashflowPoolId" |
  "fixedDirection" |
  "cashflowDirection" |
  "setCashflowDirection" |
  "cashflowLedgerType" |
  "setCashflowLedgerType" |
  "proofException" | "setProofException" |
  "cashflowAttribute" |
  "setCashflowAttribute" |
  "cashflowCategory" |
  "setCashflowCategory" |
  "flowDirectionOptions" |
  "flowAttributeOptions" |
  "fetchCashflows" |
  "exportCashflows" |
  "cashflowExporting" |
  "cashflowTotal" |
  "cashflowPage" |
  "cashflowPageSize" |
  "setCashflowPage" |
  "cashflowTotals" |
  "cashflowsReady" |
  "cashflowLoading" |
  "cashflowError" |
  "submitCashflowSearch"
> & { pools: Pool[]; fundsReady: boolean; load: () => Promise<void> };

const CashflowOrderLink = memo(function CashflowOrderLink({ orderId, orderNo, flowId, parentState, restoreRef }: {
  orderId: number;
  orderNo: string;
  flowId: number;
  parentState: ReturnType<typeof h5ParentState>;
  restoreRef?: React.Ref<HTMLAnchorElement>;
}) {
  return <Link ref={restoreRef} to={`/business/ledger/${orderId}`} state={parentState}
    onClick={(event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      saveHistoryEntryState({ cashflowOrderTrigger: flowId });
      // 省流时未预热，确认点击后同时加载页面和台账，避免等路由挂载后才下载面板。
      warmLedgerModules();
      // 与路由加载并行，台账通过相同 GET 键接手请求，仍由详情页校验账号绑定和处理失败。
      void ordersApi.ledgerRow(orderId).catch(() => undefined);
      void ordersApi.executionDetail(orderId, { fresh: true, imagePreviews: true }).catch(() => undefined);
    }}>{orderNo}</Link>;
});

type CashflowOrderHandle = { open: (id: number, trigger: HTMLElement) => void };

const CashflowOrderDetail = forwardRef<CashflowOrderHandle, { onChanged: () => void }>(function CashflowOrderDetail({ onChanged }, ref) {
  const [read, setRead] = useState<OrderDetailRead | null>(null);
  const orderTrigger = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (read !== null || !orderTrigger.current) return;
    const target = orderTrigger.current;
    orderTrigger.current = null;
    const frame = requestAnimationFrame(() => {
      if (target.isConnected && document.activeElement === document.body) target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [read]);
  useImperativeHandle(ref, () => ({ open(id, trigger) {
    orderTrigger.current = trigger;
    openOrderDetail(id, setRead);
  } }), []);
  return !read ? null : <CashflowOrderDialog read={read} onClose={() => setRead(null)} onChanged={onChanged} />;
});

function CashflowOrderDialog({ read, onClose, onChanged }: {
  read: OrderDetailRead; onClose: () => void; onChanged: () => void;
}) {
  const navigate = useNavigate();
  return <OrderDetailDialog orderId={read.orderId} initialRead={read} onClose={onClose} onChanged={onChanged}
    onPartyNavigate={(path) => { onClose(); navigate(path); }} />;
}

export function CashflowTab({ active = true, ctrl, periodState, detailTitle, periodDrilldown = false, onLeaveDetail }: { active?: boolean; periodDrilldown?: boolean; detailTitle?: string; onLeaveDetail?: () => void; ctrl: CashflowTabResources; periodState: PeriodState }) {
  const mobile = useH5Viewport();
  const { can, role, ownerScope } = useSession();
  const limited = !can("cashflow.read") || !can("cashflow.read.studio") || (role !== "admin" && role !== "custom_super_admin" && ownerScope !== "ALL");
  const orderDialog = useRef<CashflowOrderHandle>(null);
  const canReadOrder = can("order.read");
  const searchableFields = ["订单号", ...(canReadOrder && can("customer.read") ? ["客户"] : []),
    ...(canReadOrder && can("counterparty.read") ? ["合作方"] : []), "备注"];
  const {
    cashflowSortDesc, setCashflowSortDesc,
    cashflows, cashflowKeyword, setCashflowKeyword, pools, cashflowPoolId, setCashflowPoolId,
    cashflowDirection, setCashflowDirection,
    cashflowLedgerType, setCashflowLedgerType,
    proofException, setProofException, cashflowAttribute, setCashflowAttribute, cashflowCategory, setCashflowCategory, flowDirectionOptions, flowAttributeOptions,
    fetchCashflows, exportCashflows, cashflowExporting, cashflowTotal, cashflowPage, cashflowPageSize, setCashflowPage, cashflowTotals,
    fundsReady, cashflowsReady, cashflowLoading, cashflowError,
  } = ctrl;
  const route = useContext(UNSAFE_LocationContext);
  const location = route?.location;
  const returnLink = useRef<HTMLAnchorElement>(null);
  const restoreFlowId = mobile && route?.navigationType === "POP" && location?.pathname === "/funds"
    ? location.state?.cashflowOrderTrigger : undefined;
  const parentState = useMemo(() => {
    const query = new URLSearchParams(location?.search);
    query.set("tab", "cashflows");
    return h5ParentState(location?.pathname ?? "/funds", `?${query}`);
  }, [location?.pathname, location?.search]);
  // 百条列表只为返回目标注册焦点恢复，其他行共用同一份返回地址。
  useEffect(() => {
    if (!active || cashflowLoading || restoreFlowId == null) return;
    const frame = requestAnimationFrame(() => {
      if (returnLink.current?.getClientRects().length && document.activeElement === document.body) {
        returnLink.current.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, cashflowLoading, cashflows, location?.key, restoreFlowId]);
  const { poolNames } = usePoolIndex(pools);
  const viewLoading = cashflowLoading || (!cashflowsReady && !cashflowError && !periodState.error);
  const cashflowUnavailable = !cashflowsReady || Boolean(cashflowError);
  const summaryStatus = viewLoading && !cashflowsReady ? "loading" : cashflowUnavailable ? "unavailable" : "ready";
  const summaryItems: AmountCountItem[] = [
    { label: limited ? "可见流水收入合计" : "总收入", direction: "income", amount: cashflowTotals.income, count: cashflowTotals.incomeCount },
    { label: limited ? "可见流水支出合计" : "总支出", direction: "expense", amount: cashflowTotals.expense, count: cashflowTotals.expenseCount },
  ];
  const filtersDisabled = mobile ? Boolean(cashflowError) || (!cashflowsReady && !cashflowLoading) : !periodState.ready;
  const { arrange: arrangeCashflowColumns, isVisible } = useListViewColumns("CASHFLOW");
  const hasOrderLink = active && canReadOrder && cashflowsReady && !cashflowError
    && isVisible("order_no") && cashflows.some(row => row.order_id && row.order_no);
  useEffect(() => {
    if (!hasOrderLink || document.hidden || !navigator.onLine || !canWarmModules(false)) return;
    if (mobile) warmLedgerModules();
    void preloadLedgerDetail().catch(() => undefined);
  }, [hasOrderLink, mobile]);
  // 类别筛选使用工作室收支科目配置及历史选项。
  // value 用 category 原文，与后端精确匹配（Cashflow.category == category）对齐。
  const studioExpenseItems = useOptionSetWithHistory(STUDIO_EXPENSE_ITEM_SET);
  const studioIncomeItems = useOptionSetWithHistory(STUDIO_INCOME_ITEM_SET);
  const studio = useMemo(() => studioCategories(studioExpenseItems ?? [], studioIncomeItems ?? []),
    [studioExpenseItems, studioIncomeItems]);
  const allowedLedger = !can("cashflow.read.studio") ? "BUSINESS" : !can("cashflow.read") ? "STUDIO" : "";
  const categoriesFor = (ledger: string, direction?: string) => mobile
    ? cashflowCategoryOptions(studio)
    : cashflowCategoryOptions(studio, ledger || allowedLedger, ctrl.fixedDirection ?? direction, periodDrilldown);
  const categoryOptions = categoriesFor(cashflowLedgerType, cashflowDirection);
  function changeScope(ledger: string, direction?: string) {
    if (!mobile && cashflowCategory && !categoriesFor(ledger, direction).some(group =>
      group.options.some(item => item.value === cashflowCategory))) setCashflowCategory("");
    setCashflowLedgerType(ledger);
    setCashflowDirection(direction);
  }
  const conditions = [
    { label: "日期", dateRange: true, value: !detailTitle && periodState.ready && periodState.period
      ? `${periodState.period.from} 至 ${periodState.period.to}` : "", remove: periodState.useAllPeriods },
    { label: "关键词", value: cashflowKeyword.trim(), remove: () => setCashflowKeyword("") },
    { label: "资金账户", value: cashflowPoolId ? poolNames.get(cashflowPoolId) ?? `账户 ${cashflowPoolId}` : "", remove: () => setCashflowPoolId(undefined) },
    { label: "收支", value: flowDirectionOptions?.find(option => option.value === cashflowDirection)?.label ?? cashflowDirection, remove: () => setCashflowDirection(undefined) },
    { label: "账簿", value: LEDGER_TYPE_LABEL[cashflowLedgerType], remove: () => setCashflowLedgerType("") },
    { label: "支付凭证", value: proofException ? "待核实异常" : "", remove: () => setProofException(false) },
    { label: "核算属性", value: ACCOUNTING_ATTRIBUTE_LABEL[cashflowAttribute] ?? cashflowAttribute, remove: () => setCashflowAttribute("") },
    { label: "类别", value: categoryOptions.flatMap(group => group.options).find(option => option.value === cashflowCategory)?.label ?? cashflowCategory,
      remove: () => setCashflowCategory("") },
  ].filter(condition => condition.value);
  const hasFilters = conditions.length > 0;
  // PC 查询控件已展示条件，保留恢复入口。手机仍可逐项移除标签。
  const showDesktopRestore = detailTitle || conditions.some(condition => !condition.dateRange)
    || (periodState.period && !samePeriod(periodState.period, currentReportPeriod(undefined, periodState.startDay))
      && !samePeriod(periodState.period, previousReportPeriod(undefined, periodState.startDay)));
  const clearConditions = () => conditions.forEach(condition => condition.remove());
  const restorePeriod = <ListFilterResetButton label="恢复本期" periodFocus="currentPeriod" disabled={!periodState.ready} onReset={() => {
    clearConditions();
    periodState.useCurrentPeriod();
    if (detailTitle) onLeaveDetail?.();
  }} />;
  const filterSummary = <div className="cashflow-active-filters" role="group" aria-label="当前筛选条件">
    {conditions.map(({ label, value, remove, dateRange }) => <button type="button" key={label} className="ui-period-shortcut cashflow-filter-chip"
      aria-label={`移除${label}：${value}`} onClick={remove}>
      {mobile && dateRange ? <>
        <CalendarOutlined aria-hidden />
        <span className="h5-cashflow-date">{value}<CloseOutlined aria-hidden /></span>
      </> : <><span>{label}：{value}</span><CloseOutlined aria-hidden /></>}
    </button>)}
    {!detailTitle && periodState.ready && !periodState.period && <span className="muted">全部时间</span>}
    {restorePeriod}
  </div>;
  const poolLabel = (row: Cashflow) => (fundsReady ? poolNames.get(row.pool_id) : undefined) ?? `账户 ${row.pool_id}`;
  const cashflowColumns: ColumnsType<Cashflow> = [
    { title: "账簿", dataIndex: "ledger_type", render: (v: string) => LEDGER_TYPE_LABEL[v] ?? v },
    { title: "资金账户", key: "pool_name", render: (_v, row) => poolLabel(row) },
    { title: "订单号", dataIndex: "order_no", width: mobile ? undefined : 124, render: (v: string | null, row) => {
      if (!v) return "—";
      const orderId = row.order_id;
      if (mobile) return orderId && canReadOrder ? <CashflowOrderLink orderId={orderId} orderNo={v} flowId={row.id}
        parentState={parentState} restoreRef={row.id === restoreFlowId ? returnLink : undefined} /> : v;
      return <span className="cashflow-identifier">
        {orderId && canReadOrder ? <button type="button" className="cashflow-order-button" onClick={(event) => {
          event.stopPropagation();
          orderDialog.current?.open(orderId, event.currentTarget);
        }}>{v}</button> : <span>{v}</span>}
        <CopyableValue inline buttonOnly nativeTitle label="关联订单号" value={v} />
      </span>;
    } },
    { title: "流水号", dataIndex: "flow_no", width: mobile ? undefined : 128,
      render: (v: string, row) => {
        if (!v) return "—";
        const transfer = row.source_type === "TRANSFER";
        const number = transfer ? <CashflowRecordLink number={v} poolId={row.pool_id} poolName={poolLabel(row)}
          onTransferRepaired={ctrl.load} copyLabel="流水号" /> : <span>{v}</span>;
        if (mobile) return number;
        return <span className="cashflow-identifier">{number}
          {!transfer && <CopyableValue inline buttonOnly nativeTitle label="流水号" value={v} />}
        </span>;
      } },
    { title: "日期", dataIndex: "occurred_on", width: mobile ? undefined : 112 },
    { title: "建立时间", dataIndex: "occurred_at", width: mobile ? undefined : 158,
      shouldCellUpdate: (row, previous) => row.occurred_at !== previous.occurred_at, render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "类别", dataIndex: "category", render: (v: string, row) => {
      if (row.ledger_type === "STUDIO" && row.source_type === "MANUAL" && row.entry_source !== "PAYROLL") {
        return studio.label(v, row.direction) ?? CASHFLOW_CATEGORY_LABEL[v] ?? v;
      }
      const label = CASHFLOW_CATEGORY_LABEL[v] ?? v;
      if (mobile && isVisible("direction") && ["BUY", "SELL", "REBATE"].includes(v)) {
        return label + (row.direction === "IN" ? "收入" : "支出");
      }
      return label;
    } },
    {
      title: "核算属性",
      dataIndex: "accounting_attribute",
      render: (v: string | null | undefined) => ACCOUNTING_ATTRIBUTE_LABEL[v ?? ""] ?? v ?? "—",
    },
    {
      title: "收支",
      dataIndex: "direction", width: mobile ? undefined : 72,
      render: (v: string) => (v === "IN" ? "收入" : "支出"),
    },
    { title: "金额", dataIndex: "amount", width: mobile ? undefined : 132,
      align: "right", render: (v: string, row) => row.proof_issues?.length ? <div>
        <MoneyText value={v} /><ProofIssueLink number={row.flow_no} />
      </div> : row.is_reclassification
        ? <span>押金损失 <MoneyText value={v} />（不重复扣款）</span> : <MoneyText value={v} tone={mobile || !isVisible("direction") ? "plain" : row.direction === "IN" ? "income" : "expense"} /> },
    { title: "支付凭证", dataIndex: "proof_files", width: mobile ? undefined : 128,
      render: (_, row) => row.has_proof === false ? "—" :
        <CashflowProof number={row.flow_no} studio={row.ledger_type === "STUDIO"} files={row.proof_files} editable={row.can_edit_proof === true} onChanged={fetchCashflows} /> },
    { title: "来源", dataIndex: "source", render: (v: string | null | undefined, row) => row.entry_source === "PAYROLL" ? `工资发放${row.payroll_month ? ` · ${row.payroll_month} · ${row.payroll_user_name}` : ""}` : row.source_type === "INSTALLMENT" && row.category === "REFUND" ? "分期退款" : configurableLabel("FUND_FLOW_SOURCE", v, FUND_FLOW_SOURCE_LABEL) },
    { title: "操作人", dataIndex: "operator", render: (v: string | null | undefined) => v || "—" },
    { title: "备注", dataIndex: "note", shouldCellUpdate: (row, prev) => row.note !== prev.note, width: mobile ? undefined : 200,
      render: (v: string | null) => mobile || !v ? v || "—" :
        <Typography.Text className="cashflow-note" ellipsis={{ tooltip: v }}>{v}</Typography.Text> },

  ];
  const columns = arrangeCashflowColumns(cashflowColumns);
  const table = (
    <DataTable<Cashflow>
      showHeaderWhileLoading={!mobile && !periodState.ready && !detailTitle}
      {...(mobile ? h5CashflowLayout(columns) : { columns })}
      h5DefaultOpen={row => row.source_type === "TRANSFER"
        && /^TRF-[0-9A-F]{20}$/i.test(cashflowKeyword.trim())
        && row.source_id === cashflowKeyword.trim().toUpperCase()}
      rows={cashflowUnavailable ? [] : cashflows}
      page={cashflowPage}
      pageSize={cashflowPageSize}
      total={cashflowUnavailable ? 0 : cashflowTotal}
      pagination={mobile ? h5FinancePagination(cashflowPage, cashflowPageSize, cashflowTotal) : undefined}
      controlledPaging
      loadFailed={Boolean(cashflowError)}
      emptyText={cashflowUnavailable ? "资金流水数据不可用，请点击重新加载" : hasFilters ? <FilteredListEmpty compact={mobile}
        subject="资金流水" clearLabel="清空资金流水筛选条件" onClear={clearConditions} /> : detailTitle ? "当前范围暂无资金流水" : "暂无资金流水"}
      loading={viewLoading}
      retainResult={cashflowsReady}
      onPageChange={setCashflowPage}
    />
  );
  const search = <SearchInput aria-label="流水搜索" searchButtonLabel="搜索流水" onSearch={() => ctrl.submitCashflowSearch()} value={cashflowKeyword} title={`搜索${[...searchableFields, "流水号", "类别", "金额"].join(" / ")}`} placeholder={searchableFields.join(" / ")} onChange={(event) => setCashflowKeyword(event.target.value)} />;
  const ledger = (
    <ListPanelCard desktopLayout="summary" title={detailTitle ?? "资金明细"} hideTitle={!detailTitle} className="finance-cashflow"
      filterClassName={mobile ? "finance-cashflow-filters" : undefined} filterLayout="period"
      periodControl={!detailTitle ? <CashflowPeriodPicker label="流水日期区间" state={periodState} /> : undefined}
      shortcuts={!mobile && showDesktopRestore && restorePeriod}
      activeFilterCount={conditions.length}
      searchControl={!mobile && search}
      primaryControl={mobile && search}
      sortAction={!mobile && <TimeOrderControl descending={cashflowSortDesc} onChange={setCashflowSortDesc} />}
      filters={(!detailTitle || periodDrilldown) &&
        <>
          <ToolbarSelect aria-label="流水资金账户" allowClear disabled={filtersDisabled || !fundsReady} value={cashflowPoolId} placeholder="全部资金账户" options={distinguishPools(pools).map((pool) => ({ value: pool.id, label: pool.name }))} onChange={setCashflowPoolId} />
          {!detailTitle && <ToolbarSelect aria-label="流水方向" allowClear disabled={filtersDisabled} value={cashflowDirection} placeholder="全部收支" options={flowDirectionOptions ?? []} onChange={value => changeScope(cashflowLedgerType, value)} />}
          <ToolbarSelect aria-label="流水账簿" allowClear disabled={filtersDisabled} value={cashflowLedgerType || undefined} placeholder="全部账簿" options={Object.entries(LEDGER_TYPE_LABEL).filter(([value]) => can(value === "STUDIO" ? "cashflow.read.studio" : "cashflow.read")).map(([value, label]) => ({ value, label }))} onChange={value => changeScope(value ?? "", cashflowDirection)} />
          {can("finance.read") && can("reconciliation.read") && <ToolbarSelect aria-label="支付凭证筛选" placeholder="全部凭证"
            value={proofException ? "pending" : undefined} allowClear options={[{ value: "pending", label: "凭证异常" }]}
            disabled={filtersDisabled} onChange={value => setProofException(value === "pending")} />}
          <ToolbarSelect aria-label="流水核算属性" allowClear disabled={filtersDisabled} value={cashflowAttribute || undefined} placeholder="全部核算属性" options={flowAttributeOptions ?? []} onChange={(value) => setCashflowAttribute(value ?? "")} />
          <ToolbarSelect
            aria-label="流水中类别筛选"
            showSearch
            optionFilterProp="label"
            allowClear
            disabled={filtersDisabled}
            value={cashflowCategory || undefined}
            placeholder="全部类别"
            options={categoryOptions}
            onChange={(value) => setCashflowCategory(value ?? "")}
          />
        </>
      }
      exportAction={
        <ExportButton permission="cashflow.export" disabled={cashflowUnavailable || cashflowLoading} loading={cashflowExporting} onClick={() => void exportCashflows()} />
      }
      notices={
        <>
          <ErrorBanner error={cashflowError} onRetry={() => void fetchCashflows()} retrying={cashflowLoading} />
          {viewLoading ? (
            <Typography.Text className="ui-visually-hidden" type="secondary">正在加载资金流水…</Typography.Text>
          ) : cashflowUnavailable && !cashflowError ? (
            <Typography.Text type="warning">资金流水数据不可用，请点击“重新加载”。</Typography.Text>
          ) : null}
        </>
      }
      stats={mobile
        ? <>{filterSummary}<H5CashflowTotals status={summaryStatus} items={summaryItems} /></>
        : <FinanceTotals scope="cashflow" limited={limited} status={summaryStatus} items={summaryItems} count={cashflowTotal} />}
    >
      {mobile ? <H5CashflowList title={detailTitle ? "资金流水" : undefined} count={summaryStatus === "ready" ? cashflowTotal : null}
        descending={cashflowSortDesc} onChange={setCashflowSortDesc}>
        {table}
      </H5CashflowList> : table}
    </ListPanelCard>
  );
  return (
    <>
      <RetainedPanel viewOnly active={active}>{ledger}</RetainedPanel>
      {!mobile && canReadOrder && <CashflowOrderDetail ref={orderDialog} onChanged={() => void ctrl.load()} />}
    </>
  );
}
