import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { MetricBars } from "../../shared/ui/MetricCharts";
import { useListDefaults } from "@/shared/lib/listColumns";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { validCommission } from "./reportValidation";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
/** Commission：从 ReportsPage.tsx 拆出的单个报表视图。 */

import { Button, Segmented } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useRef, useState, type ElementRef } from "react";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { reportsApi } from "../../shared/api/reports.api";
import type { CommissionOrderGroup, CommissionReport, CommissionRow } from "../../shared/api/types/reporting";
import { normalizeError } from "../../shared/api/client";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { DataTable, ErrorBanner, HelpHint, MoneyText, StatRow } from "../../shared/ui";
import { ReportEmpty, type ReportRange, useReport } from "./shared";
import { ReportExportButton } from "./ReportExportButton";
import { CommissionDetailsTable } from "./CommissionDetailsTable";
import { useSession } from "../../shared/state/session";
import { OrderDetailDialog } from "../../business/shared/order_detail/OrderDetailDialog";

export function Commission({ range, mine: requestedMine = false, onMineChange }: { range: ReportRange; mine?: boolean; onMineChange?: (mine: boolean) => void }) {
  const mobile = useH5Viewport();
  const { params, picker } = range;
  const personFocus = useRef<ElementRef<typeof ToolbarSelect>>(null);
  const { can, role, ownerScope } = useSession();
  const canViewAll = role === "admin" || ownerScope === "ALL";
  const mine = requestedMine || !canViewAll;
  const { sortDesc, setSortDesc, pageSize: defaultPageSize } = useListDefaults("RPT_COMMISSION");
  const [detailOrderId, setDetailOrderId] = useState<number | null>(null);
  const [selectedUserId, setSelectedUserId] = useState<number>(0);
  const { page, pageSize, onPageChange } = useFilterPagination(JSON.stringify([params.from, params.to, mine, selectedUserId, sortDesc]), defaultPageSize);
  const commissionParams = {
    ...(params.from ? { from: params.from } : {}),
    ...(params.to ? { to: params.to } : {}),
    ...(mine ? { mine: true } : {}),
    ...(!mine ? { all_people: true } : {}),
    ...(!mine && selectedUserId ? { user_id: selectedUserId } : {}),
  };
  const { data, loading, error, reload } = useReport<CommissionReport>(
    () => reportsApi.commission({ ...commissionParams, limit: pageSize, offset: (page - 1) * pageSize, sort_desc: sortDesc }),
    [params.from, params.to, mine, selectedUserId, page, pageSize, sortDesc],
    validCommission,
  );
  const needsEmployeeDirectory = !mine || Boolean(data?.order_groups.some((group) => group.orders.some((row) =>
    row.user_id != null && !row.user_name && !data.people?.some((person) => person.user_id === row.user_id),
  )));
  const { employees, error: employeeCause, reloadFresh: reloadEmployees } = useEmployeeOptions(needsEmployeeDirectory);
  const employeeError = needsEmployeeDirectory && employeeCause ? { ...normalizeError(employeeCause), message: `员工目录加载失败：${normalizeError(employeeCause).message}` } : null;
  const count = data?.total.order_count ?? 0;
  const correctingPage = usePageCorrection(page, pageSize, data ? count : undefined,
    next => onPageChange(next, pageSize), { includeMobile: true });
  const employeeOptions = new Map(employees.map((employee) => [employee.id, { name: employee.display_name, isActive: employee.is_active }]));
  for (const person of data?.people ?? []) {
    employeeOptions.set(person.user_id, { name: person.user_name, isActive: person.is_active });
  }
  const personOptions = [
    { value: 0, label: "全部" },
    ...Array.from(employeeOptions, ([id, employee]) => ({ value: id, label: `${employee.name}${employee.isActive ? "" : "（已停用）"}` })),
  ];
  const personName = (row: CommissionRow) => row.user_id == null ? row.user_name || "公司" : row.user_name || employeeOptions.get(row.user_id)?.name || `人员${row.user_id}`;
  const peopleText = (row: CommissionOrderGroup) => Array.from(new Set(row.orders
    .filter((item) => item.user_id != null || personName(item) !== "公司")
    .map(personName))).join("、");
  const dateText = (value?: string | null) => value || "—";
  const { arrange: arrangeCommission } = useListViewColumns("RPT_COMMISSION");
  const summaryHelp = <HelpHint label="人员分润汇总">仅统计已确认的人员分润，公司分润不包含在内。</HelpHint>;
  const showSummaryChart = !mobile && Boolean(data?.people_summary?.length);
  const columns: ColumnsType<CommissionOrderGroup> = [
    { title: "订单号", key: "order_no", dataIndex: "order_no", width: 160, render: (value: string, row) => <Button type="link" onClick={(event) => { event.stopPropagation(); setDetailOrderId(row.order_id); }}>{row.allocation_unconfigured ? `${value}（未配置）` : row.needs_adjustment ? `${value}（待调整）` : value}</Button> },
    { title: "入库日期", key: "inventory_date", dataIndex: "inventory_date", width: 120, render: (v: string | null) => dateText(v) },
    { title: "出库日期", key: "outbound_date", dataIndex: "outbound_date", width: 120, render: (v: string | null) => dateText(v) },
    { title: "分润人员", key: "user_name", width: 180, render: (_value, row) => peopleText(row) || "—" },
    { title: "分润合计", key: "profit_base", dataIndex: "profit_base", align: "right", render: (v: string | null, row) => row.allocation_unconfigured ? "未配置" : row.needs_adjustment ? "待调整" : <MoneyText value={v} /> },
  ];
  return (
    <ListPanelCard desktopLayout="report" className="commission-layout" filterClassName="commission-filters" stats={<StatRow illustrations={["list", "coins", "clock", "shield"]}
        items={[
          { label: mine ? "收益订单数" : "订单数", kind: "count", amount: data ? String(data.total.order_count) : null },
          { label: mine ? "我的收益" : "分润合计", amount: data?.total.profit_base ?? "-" },
          ...(!mobile && !mine && data ? [
            { label: "待调整", kind: "count" as const, amount: data.pending_order_count ?? 0 },
            { label: "未配置", kind: "count" as const, amount: data.unconfigured_order_count ?? 0 },
          ] : []),
        ]}
      />} title={mine ? "我的收益" : "分润对账"} help={mine ? "仅展示当前登录用户在分润配置中获得的收益。" : undefined} periodControl={picker}
      activeFilterCount={Number(mine || Boolean(selectedUserId))}
      sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
      filters={
        <>
          {onMineChange && can("report.read") && canViewAll ? <Segmented aria-label="分润范围" value={mine ? "mine" : "all"}
            options={[{ label: "我的收益", value: "mine" }, { label: "全员分润", value: "all" }]}
            onChange={(value) => onMineChange(value === "mine")} /> : null}
          {!mine ? (
            <ToolbarSelect
              ref={personFocus}
              aria-label="分润人员筛选"
              value={selectedUserId}
              onChange={(value) => setSelectedUserId((value as number) || 0)}
              options={personOptions}
            />
          ) : null}
        </>
      }
      exportAction={<ReportExportButton name="commission" params={{ ...commissionParams, sort_desc: sortDesc }} />}
      notices={<>
        <ErrorBanner error={error} onRetry={reload} retrying={loading} />
        <ErrorBanner error={employeeError} onRetry={() => { void reloadEmployees().catch(() => undefined); }} />
      </>}
    >

      {!mine && data?.people_summary ? <section aria-label="人员分润汇总">
        {!showSummaryChart && <h3>人员分润汇总{summaryHelp}</h3>}
        {((data.pending_order_count ?? 0) > 0 || (data.unconfigured_order_count ?? 0) > 0) ? <p className="muted">待调整 {data.pending_order_count ?? 0} 单，未配置 {data.unconfigured_order_count ?? 0} 单，未计入已确认金额。</p> : null}
        {showSummaryChart ? <MetricBars title="人员分润汇总" help={summaryHelp} items={data.people_summary.map(person => ({
          label: person.user_name + "（" + person.order_count + " 单）", value: person.profit_base,
        }))} /> : data.people_summary.length ? <StatRow items={data.people_summary.map((person) => ({
          label: `${person.user_name}（${person.order_count} 单）`, amount: person.profit_base, tone: "auto" as const,
        }))} /> : <p className="muted">所选范围暂无已确认人员分润</p>}
      </section> : null}
      {detailOrderId != null && <OrderDetailDialog orderId={detailOrderId} onClose={() => setDetailOrderId(null)} onChanged={reload} />}
      <DataTable<CommissionOrderGroup> loadFailed={Boolean(error)}
         h5Summary={["order_no", "profit_base", "user_name", "inventory_date", "outbound_date"]}
         h5ExpandRight
         className="ui-datatable--expandable commission-records"
         columns={arrangeCommission(columns)}
         rows={data?.order_groups ?? []}
         loading={loading || correctingPage}
         controlledPaging
         page={page}
         pageSize={pageSize}
         total={count}
         rowKey="order_id"
         expandable={{
           expandRowByClick: true,
           expandedRowRender: (row) => (
             <CommissionDetailsTable row={row} personName={personName} />
           ),
         }}
         emptyText={error ? "分润数据不可用，请点击重新加载" : <ReportEmpty message="所选区间无分润记录" range={range}
           personFocus={personFocus} clearPerson={!mine && selectedUserId ? () => setSelectedUserId(0) : undefined} />}
         onPageChange={onPageChange}
      />
    </ListPanelCard>
  );
}
