import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useRef, useState, type ElementRef } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { reportsApi } from "@/shared/api/reports.api";
import type { PayrollExpenseRow } from "@/shared/api/types/reporting";
import { useListDefaults, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { DataTable, ErrorBanner, MoneyText, StatRow } from "@/shared/ui";
import { PageLoading } from "@/shared/ui/PageLoading";
import { ChartRegion } from "@/shared/ui/charts/ChartRegion";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { TimeOrderControl, TimeOrderIndicator } from "@/shared/ui/TimeOrderControl";
import { ToolbarSelect } from "@/shared/ui/toolbar/ToolbarSelect";
import { validPayrollExpenses } from "../reportValidation";
import { ReportEmpty, type ReportRange, useReport } from "../shared";
import { PayrollTrendChart } from "./PayrollTrendChart";

const allPeople = { value: "", label: "全部人员" };
const noPayments = { gross: "0.00", deduction: "0.00", net: "0.00" };

export default function PayrollExpensesReport({ range }: { range: ReportRange }) {
  const mobile = useH5Viewport();
  const { params, picker } = range;
  const { data, loading, error, reload } = useReport(
    () => reportsApi.payrollExpenses(params), [params.from, params.to], validPayrollExpenses,
  );
  // 仅记录已展示的期间。回访仍重新校验全员工资权限，短请求不闪现图表骨架。
  const periodKey = JSON.stringify([params.from, params.to]);
  const [shownPeriod, setShownPeriod] = useState<string>();
  useEffect(() => {
    if (data) setShownPeriod(periodKey);
  }, [data, periodKey]);
  const { sortDesc, setSortDesc, pageSize } = useListDefaults("RPT_PAYROLL_EXPENSES");
  const { arrange } = useListViewColumns("RPT_PAYROLL_EXPENSES");
  const personFocus = useRef<ElementRef<typeof ToolbarSelect>>(null);
  const [employee, setEmployee] = useState(allPeople);
  const filter = employee.value;
  const people = data?.people ?? [];
  const selected = people.find(person => String(person.employee_id) === filter);
  // 换期时保留人员筛选，没有发放记录时不能回退到全员合计。
  const total = data && filter ? selected ?? noPayments : data?.total;
  const items = data?.items ?? [];
  const rows = filter ? items.filter(row => String(row.employee_id) === filter) : items;
  const options = people.map(person => ({
    value: String(person.employee_id),
    label: people.some(other => other.employee_id !== person.employee_id && other.employee_name === person.employee_name)
      ? `${person.employee_name}（ID ${person.employee_id}）` : person.employee_name,
  }));
  if (filter && !selected) options.unshift(employee);
  const columns: ColumnsType<PayrollExpenseRow> = [
    { title: "员工", dataIndex: "employee_name" },
    { title: "工资所属期", dataIndex: "period_start", className: "ui-cell-date",
      render: (_, row) => row.period_start && row.period_end
        ? <><time>{row.period_start}</time> 至 <time>{row.period_end}</time></> : "—" },
    { title: "发放日期", dataIndex: "paid_on" },
    { title: "利润核算日", dataIndex: "recognized_on" },
    { title: "工资支出", dataIndex: "gross", align: "right", render: value => <MoneyText value={value} /> },
    { title: "工资扣款", dataIndex: "deduction", align: "right", render: value => <MoneyText value={value} /> },
    { title: "实发工资", dataIndex: "net", align: "right", render: value => <MoneyText value={value} strong /> },
  ];
  return <div className="ui-stack">
    <ListPanelCard desktopLayout="report" title="人员薪资明细" showH5Title h5ToolbarAboveTitle
      help="按利润核算日筛选已发工资。提前发放计入工资所属期首日，跨期补发计入期末。工资支出计入工作室支出，扣款计入工作室收入，退回的扣款抵减收入。"
      periodControl={picker} periodSuffix={<TimeOrderIndicator descending={sortDesc} />}
      sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
      activeFilterCount={filter ? 1 : 0}
      filters={<ToolbarSelect ref={personFocus} aria-label="薪资人员筛选" showSearch optionFilterProp="label"
        value={filter} onChange={value => setEmployee(options.find(option => option.value === value) ?? allPeople)}
        options={[allPeople, ...options]} />}
      notices={<ErrorBanner error={error} onRetry={reload} retrying={loading} />}
      stats={<StatRow items={[
          { label: "工资支出", icon: <IndicatorArt kind="payrollExpense" />, amount: total?.gross, hint: "扣款前的已发工资，已计入工作室支出。" },
          { label: "工资扣款", icon: <IndicatorArt kind="deduction" />, amount: total?.deduction, hint: "已扣金额减去退回的扣款。" },
          { label: "实发工资", icon: <FinanceMetricArt kind="paid" />, amount: total?.net, hint: "工资支出减去工资扣款，已在经营利润中扣除。" },
          { label: "明细笔数", icon: <IndicatorArt kind="payrollCount" />, amount: data ? rows.length : null, kind: "count", hint: "分次发放逐笔统计，未关联工资单的历史流水单独列示。" },
        ]} />}>
      {loading && shownPeriod === periodKey ? <PageLoading message="正在更新人员薪资…" /> :
      <ChartRegion loading={loading} height={mobile ? 255 : 235} bypass={!loading}>
        {rows.length > 0 && !error && <PayrollTrendChart key={periodKey}
          rows={rows} period={params} employee={filter} />}
      </ChartRegion>}
      {!loading && !error && <DataTable<PayrollExpenseRow> columns={arrange(columns)} rows={sortDesc ? rows : [...rows].reverse()}
        className="payroll-expense-records" rowKey="id" total={rows.length} pageSize={pageSize}
        h5Summary={["employee_name", "net", "paid_on", "recognized_on"]}
        resetKey={JSON.stringify([params.from, params.to, sortDesc, filter])}
        emptyText={<ReportEmpty range={range} personFocus={personFocus}
          message={filter ? "该员工在所选区间无工资发放记录" : "所选区间无工资发放记录"}
          clearPerson={filter ? () => setEmployee(allPeople) : undefined} />} />}
    </ListPanelCard>
  </div>;
}
