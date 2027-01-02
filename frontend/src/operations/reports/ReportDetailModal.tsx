import { reportDetailIcons } from "./reportDetailIcons";
import "./ReportDetailModal.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5AnalysisTitle, H5AnalysisTotals, h5ReportCashflow } from "@h5/operations/reports/H5AnalysisDetail";
import { RightOutlined } from "@ant-design/icons";
import { H5PeriodSummary } from "@h5/operations/reports/data_center/H5ReportDetail";
import "@h5/shared/ui/H5PeriodReport.css";
import { formatHundredths, hundredths } from "@/shared/lib/money";
import { useRef, useState } from "react";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";
import { CashflowRecordModal } from "@/finance/cashflow/CashflowRecordLink";
import { useSession } from "@/shared/state/session";
import { CASHFLOW_CATEGORY_LABEL } from "@/shared/lib/labels";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import { reportsApi } from "@/shared/api/reports.api";
import type { AnalysisDimension, StockGroup, MonthlyDetailMetric, ReportDetailRow } from "@/shared/api/types/reporting";
import { DataTable, ErrorBanner, MoneyText } from "@/shared/ui";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { type ReportRange, useReport } from "./shared";

export type DetailSelection =
  | { title: string; metric: MonthlyDetailMetric | "sold_cost" }
  | { title: string; direction: "IN" | "OUT" }
  | { title: string; dimension: AnalysisDimension; group: string; stockGroup?: StockGroup; month?: string; day?: string; customerOrders?: boolean; customerId?: number; cycle?: boolean; overdue?: boolean };

function analysisIllustration(selection: DetailSelection) {
  if ("metric" in selection) {
    if (selection.metric === "sold_cost") return "cost";
    return selection.metric === "recognized_expense" || selection.metric === "studio_expense" ? "expense" : "income";
  }
  if ("direction" in selection) return selection.direction === "IN" ? "investment" : "withdrawal";
  if (selection.dimension === "stock" || selection.dimension === "age") return selection.overdue ? "overdue" : "stock";
  if (selection.cycle) return "cycle";
  return selection.customerOrders ? "orders" : "loss";
}

export function ReportDetailModal({ selection, period, onClose, monthlyAmount, amountLabel, onChanged }: {
  selection: DetailSelection; period: ReportRange["params"]; onClose: () => void; monthlyAmount?: string; amountLabel?: string; onChanged?: () => void;
}) {
  const dialog = useRef<OrderDetailHandle>(null);
  const [record, setRecord] = useState<ReportDetailRow | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const { can } = useSession();
  const capital = "direction" in selection;
  const monthly = "metric" in selection;
  const mobile = useH5Viewport();
  const studioExpense = !mobile && monthly && selection.metric === "studio_expense";
  const showPeriodSummary = mobile && monthly && amountLabel !== undefined;
  const showMonthlySummary = mobile && monthly && amountLabel === undefined && selection.metric !== "sold_cost";
  const detailKind = analysisIllustration(selection);
  const expense = detailKind === "expense";
  const studioIncome = monthly && selection.metric === "studio_other_income";
  const cycle = "cycle" in selection && selection.cycle;
  const inventory = !monthly && !capital && (selection.dimension === "stock" || selection.dimension === "age");
  const analysisKind = mobile && (!monthly || showMonthlySummary) ? detailKind : undefined;
  const analysisLayout = inventory ? "stock" : capital ? "capital" : analysisKind;
  const { data, error, loading, reload } = useReport(async () => {
    if (monthly) return reportsApi.monthlyDetails({ ...period, metric: selection.metric });
    if (capital) return reportsApi.investmentFlows({ ...period, direction: selection.direction });
    if (selection.dimension === "stock" || selection.dimension === "age") return reportsApi.inventoryOrders({
      ...period, dimension: selection.dimension, group: selection.group, overdue: selection.overdue, stock_group: selection.stockGroup,
    });
    const items = selection.dimension === "risk" && selection.day ? await reportsApi.lossOrders(selection.day) : await reportsApi.analysisOrders({ ...period, dimension: selection.dimension, group: selection.group,
        ...(selection.customerId ? { customer_id: selection.customerId } : {}), overdue: selection.overdue, cycle: selection.cycle, ...(selection.customerOrders ? { customer_orders: true } : {}) });
    return { items, total: null, by_source: {} as Record<string, string> };
  }, [selection, period.from, period.to], result => Array.isArray(result.items));
  const filterSources = monthly && (selection.metric === "recognized_income" || selection.metric === "recognized_expense");
  const compareAmounts = capital || filterSources || (monthly && selection.metric === "sold_cost");
  const rows = filterSources && source !== null ? data?.items.filter(row => (row.source || "其他") === source) ?? [] : data?.items ?? [];
  const chooseSource = (value: string | null) => { setSource(value); setPage(1); };
  const reported = compareAmounts && monthlyAmount != null ? hundredths(monthlyAmount) : null;
  const flows = compareAmounts && data?.total != null ? hundredths(data.total) : null;
  const difference = reported != null && flows != null ? reported - flows : null;
  const money = (title: string, key: keyof ReportDetailRow) => ({
    title, key, dataIndex: key, align: "right" as const, render: (v: string) => <MoneyText value={v} />,
  });
  const recordPermission = (row: ReportDetailRow) => row.pool_id == null ? "order.read"
    : monthly && (selection.metric === "recognized_income" || selection.metric === "recognized_expense") ? "cashflow.read" : "cashflow.read.studio";
  const permission = record ? recordPermission(record) : "order.read";
  const daysLabel = inventory ? "库龄" : "周期";
  const duration = {
    title: mobile ? daysLabel : daysLabel + "（天）", key: "days", dataIndex: "days",
    render: (days?: number) => mobile && days != null
      ? <span className={inventory && days > 30 ? "h5-analysis-overdue" : undefined}>{days}<small>天</small></span> : days,
  };
  const columns: ColumnsType<ReportDetailRow> = [
    ...(monthly ? [{ title: "来源", key: "source", dataIndex: "source", render: (value: string) => CASHFLOW_CATEGORY_LABEL[value] ?? value }] : []),
    { title: monthly ? "单据编号" : capital ? "流水号" : "订单号", key: "number", dataIndex: "number",
      render: (number, row) => row.id > 0 && can(recordPermission(row)) && (!capital || row.pool_id != null)
        ? <PermissionButton type="link" className="report-value-link" permission={recordPermission(row)} onClick={() => row.pool_id == null ? dialog.current?.open(row.id) : setRecord(row)}>
          {number}{analysisKind && <RightOutlined aria-hidden />}
        </PermissionButton> : number },
    { title: monthly ? "归期日期" : capital ? "收支日期" : inventory ? "入库日期" : "核算日期", key: "day", dataIndex: "day" },
    ...(cycle ? [
      { title: "交易日期", key: "trade_date", dataIndex: "trade_date" },
      duration,
    ] : monthly || capital ? [money("金额", "amount")] : inventory ? [
      duration, money("在库占用", "cost"),
    ] : [money("收入", "income"), money("支出", "cost"), money("订单利润", "profit")]),
  ];
  const [heading, periodLabel] = selection.title.split(" · ");
  const lossSummary = "dimension" in selection && selection.dimension === "risk" && (selection.day || selection.month) && data
    ? { count: data.items.length, total: formatHundredths(data.items.reduce((total, row) => total + (hundredths(row.profit ?? "") ?? 0n), 0n)) }
    : null;
  const separatePeriod = capital || showMonthlySummary;
  const differenceText = difference != null && difference !== 0n &&
    <>{mobile && separatePeriod ? "" : "　"}{capital ? "差额（报表减流水）" : "差额（报表减明细）"} <MoneyText value={formatHundredths(difference)} /></>;
  const sourceEntries = monthly && data ? Object.entries(data.by_source) : [];
  const sources = !filterSources && sourceEntries.length > 0 && sourceEntries.map(([key, amount]) =>
    <span key={key}>{CASHFLOW_CATEGORY_LABEL[key] ?? key} <MoneyText value={amount} />{!showMonthlySummary && "　"}</span>);
  return <><OrderDetailLauncher ref={dialog} enabled={can("order.read")} onChanged={() => { reload(); onChanged?.(); }}>
    <BusinessActionModal open={!record || !can(permission)}
    wrapClassName={studioExpense ? "studio-expense-detail" : showPeriodSummary ? `h5-report-detail${expense ? " h5-report-detail--expense" : studioIncome ? " h5-report-detail--studio-income" : ""}`
      : analysisKind ? `h5-analysis-detail h5-analysis-detail--${analysisLayout}` : undefined}
    desktopPresentation={{ icon: reportDetailIcons[detailKind] }}
    title={showPeriodSummary ? heading
      : analysisKind ? <H5AnalysisTitle kind={analysisKind} title={separatePeriod ? heading : selection.title}
        period={separatePeriod ? periodLabel : undefined} /> : selection.title}
    onCancel={onClose} footer={null} width={840}>
    <ErrorBanner error={error} onRetry={reload} retrying={loading} />
    {lossSummary && (mobile ? <H5AnalysisTotals kind="loss" {...lossSummary} />
      : <p>亏损单数 {lossSummary.count} 单　亏损金额 <MoneyText value={lossSummary.total} /></p>)}
    {(inventory || capital) && data && (mobile
      ? <H5AnalysisTotals kind={inventory ? "stock" : "capital"} count={data.items.length} amount={monthlyAmount} total={data.total} difference={differenceText} />
      : inventory ? <p>在库数 {data.items.length} 单　在库占用合计 <MoneyText value={data.total} /></p>
      : <p>报表金额 <MoneyText value={monthlyAmount} />　流水合计 <MoneyText value={data.total} />{differenceText}</p>)}
    {monthly && data && <div>
      {showPeriodSummary ? <H5PeriodSummary period={periodLabel} label={amountLabel} amount={monthlyAmount}
        total={data.total} difference={differenceText}>{sources}</H5PeriodSummary> :
        showMonthlySummary ? <H5AnalysisTotals kind="monthly" amount={monthlyAmount} total={data.total}
          difference={differenceText} sources={sources} /> :
        <p className={studioExpense ? "studio-expense-detail__totals" : undefined}>{amountLabel ?? "月报金额"} <MoneyText value={monthlyAmount ?? "—"} />　明细合计 <MoneyText value={data.total} />{differenceText}</p>}
      {filterSources ? <><Space wrap role="group" aria-label="按来源筛选"
        className={showMonthlySummary && sourceEntries.length > 2 ? "h5-monthly-filter-grid" : undefined}>
        <PermissionButton permission="cashflow.read" type={source === null ? "primary" : "default"} aria-pressed={source === null} onClick={() => chooseSource(null)}>全部来源</PermissionButton>
        {sourceEntries.map(([key, amount]) => <PermissionButton permission="cashflow.read" key={key} aria-pressed={source === key}
          type={source === key ? "primary" : "default"} onClick={() => chooseSource(key)}>
          {CASHFLOW_CATEGORY_LABEL[key] ?? key} <MoneyText value={amount} /></PermissionButton>)}
      </Space>{source !== null && <p>当前来源合计 <MoneyText value={data.by_source[source] ?? "0.00"} /></p>}</> :
      !showPeriodSummary && !showMonthlySummary && sources}</div>}
    <DataTable<ReportDetailRow> h5HideSinglePage columns={columns} rows={rows} rowKey={row => row.id < 0 ? String(row.id) : [row.source, row.number].join("-")} pageSize={20}
      pagination={studioExpense && rows.length <= 20 ? false : filterSources ? { current: Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize))), pageSize, total: rows.length,
        showSizeChanger: true, onChange: (next, size) => { setPage(size === pageSize ? next : 1); setPageSize(size); } } : undefined}
      className="h5-paired-records" h5Summary={cycle ? ["number", "days", "trade_date", "day"] :
        monthly || capital ? ["number", "amount", "day", "source"] :
          inventory ? ["number", "cost", "day", "days"] : ["number", "profit", "day", "income", "cost"]} loading={loading} loadFailed={!!error} />
  </BusinessActionModal>
  </OrderDetailLauncher>
    {record && can(permission) && record.pool_id != null && <CashflowRecordModal number={record.number} poolId={record.pool_id} poolName={record.pool_name ?? "—"}
        presentation={mobile ? h5ReportCashflow : undefined} close={() => setRecord(null)} />}
  </>;
}
