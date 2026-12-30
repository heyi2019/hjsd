import { H5ListSkeleton } from "@h5/shared/ui/H5ListSkeleton";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { usePanelPreload } from "@/shared/hooks/useIdlePreload";
import receipt from "@/shared/ui/statistics/OrderReceipt.svg";
import coins from "@/shared/ui/statistics/EarningsCoins.svg";
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { ApartmentOutlined } from "@ant-design/icons";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import "@h5/operations/reports/commission/H5Commission.css";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { useListDefaults, useListViewColumns } from "@/shared/lib/lists/listColumns";
import { useFilterPagination } from "@/shared/hooks/useFilterPagination";
import { validCommission } from "../reportValidation";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { TimeOrderControl, TimeOrderIndicator } from "../../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../../shared/ui/toolbar/ToolbarSelect";
/** Commission：从 ReportsPage.tsx 拆出的单个报表视图。 */

import { Segmented } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useRef, useState, type ElementRef } from "react";
import { useEmployeeOptions } from "../../../shared/hooks/useEmployeeOptions";
import { peekReport, reportsApi } from "../../../shared/api/reports.api";
import type { CommissionOrderGroup, CommissionReport, CommissionRow } from "../../../shared/api/types/reporting";
import { normalizeError } from "../../../shared/api/client";
import { DataTable, ErrorBanner, HelpHint, MoneyText, StatRow, StatusTag } from "../../../shared/ui";
import { ReportEmpty, type ReportRange, useReport } from "../shared";
import { ReportExportButton } from "../ReportExportButton";
import { CommissionDetailsTable } from "./CommissionDetailsTable";
import { useSession } from "../../../shared/state/session";
import { OrderDetailLauncher, type OrderDetailHandle } from "@/business/shared/order_detail/OrderDetailLauncher";

function pendingLabel(row: CommissionOrderGroup) {
  return row.allocation_unconfigured ? "未配置" : row.needs_adjustment ? "待调整" : null;
}

export function Commission({ range, mine: requestedMine = false, onMineChange }: { range: ReportRange; mine?: boolean; onMineChange?: (mine: boolean) => void }) {
  const mobile = useH5Viewport();
  const { params, picker } = range;
  const personFocus = useRef<ElementRef<typeof ToolbarSelect>>(null);
  const { can, role, ownerScope } = useSession();
  const canViewAll = role === "admin" || ownerScope === "ALL";
  const mine = requestedMine || !canViewAll;
  const { sortDesc, setSortDesc, pageSize: defaultPageSize } = useListDefaults("RPT_COMMISSION");
  const dialog = useRef<OrderDetailHandle>(null);
  const [selectedUserId, setSelectedUserId] = useState<number>(0);
  const [summaryOpen, setSummaryOpen] = useState<boolean>();
  const expanded = summaryOpen ?? !mobile;
  const [summaryOrigin, setSummaryOrigin] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const { page, pageSize, onPageChange } = useFilterPagination(JSON.stringify([params.from, params.to, mine, status, selectedUserId, sortDesc]), defaultPageSize);
  const commissionParams = {
    ...(params.from ? { from: params.from } : {}),
    ...(params.to ? { to: params.to } : {}),
    ...(status ? { allocation_status: status } : {}),
    ...(mine ? { mine: true } : {}),
    ...(!mine ? { all_people: true } : {}),
    ...(!mine && selectedUserId ? { user_id: selectedUserId } : {}),
  };
  const query = { ...commissionParams, limit: pageSize, offset: (page - 1) * pageSize, sort_desc: sortDesc };
  const { data, loading, error, reload } = useReport<CommissionReport>(
    () => reportsApi.commission(query),
    [params.from, params.to, mine, status, selectedUserId, page, pageSize, sortDesc],
    validCommission, true, () => peekReport("commission", query),
  );
  usePanelPreload(data !== null && !loading);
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
  const { arrange: arrangeCommission, isVisible } = useListViewColumns("RPT_COMMISSION");


  const openOrder = (row: CommissionOrderGroup) => {
    const number = isVisible("order_no") && row.order_no;
    if (number && isVisible("outbound_date") && row.outbound_date) {
      dialog.current?.open(row.order_id, { number, dateLabel: "出库日期", date: row.outbound_date });
    } else if (number && isVisible("inventory_date") && row.inventory_date) {
      dialog.current?.open(row.order_id, { number, dateLabel: "入库日期", date: row.inventory_date });
    } else {
      dialog.current?.open(row.order_id);
    }
  };
  const orderLink = (row: CommissionOrderGroup, text: string, label = text) => (
    <LocalActionButton type="link" aria-label={label} onView={(event) => { event.stopPropagation(); openOrder(row); }}>{text}</LocalActionButton>
  );
  const columns: ColumnsType<CommissionOrderGroup> = [
    { title: "订单号", key: "order_no", dataIndex: "order_no", width: 160, render: (value: string, row) => {
      const status = pendingLabel(row);
      const label = status ? `${value}（${status}）` : value;
      // 手机合计列已经提示状态。该列隐藏时，保留订单号旁的提示。
      const text = mobile && isVisible("profit_base") ? value : label;
      return orderLink(row, text, label);
    } },
    { title: mobile ? "入库" : "入库日期", key: "inventory_date", dataIndex: "inventory_date", width: 120, render: (v: string | null) => dateText(v) },
    { title: mobile ? "出库" : "出库日期", key: "outbound_date", dataIndex: "outbound_date", width: 120, render: (v: string | null) => dateText(v) },
    { title: "分润人员", key: "user_name", width: 180, render: (_value, row) => peopleText(row) || "—" },
    { title: "分润合计", key: "profit_base", dataIndex: "profit_base", align: "right", render: (v: string | null, row) => {
      const status = pendingLabel(row);
      if (!status) return <MoneyText value={v} />;
      return mobile ? <StatusTag status={row.allocation_unconfigured ? "UNCONFIGURED" : "NEEDS_ADJUSTMENT"}
        label={status} color={row.allocation_unconfigured ? "default" : "warning"} /> : status;
    } },
  ];
  const renderDetails = (row: CommissionOrderGroup) => {
    const status = pendingLabel(row);
    const fullOrder = !mine && !selectedUserId;
    const company = fullOrder && row.orders.find(item => item.user_id == null &&
      (item.allocation_type === "COMPANY" || (!item.allocation_type && personName(item) === "公司")));
    const people = new Set(row.orders.flatMap(item => item.user_id == null ? [] : [item.user_id]));
    const showPeople = isVisible("user_name") && fullOrder;
    const showAmount = isVisible("profit_base");
    const details = <>
        <div className="commission-context">
          {isVisible("inventory_date") && <span>入库 {dateText(row.inventory_date)}</span>}
          {isVisible("outbound_date") && <span>出库 {dateText(row.outbound_date)}</span>}
          {orderLink(row, "查看订单详情")}
        </div>
        {showAmount && (status
          ? <div className="commission-pending">分润{status}，本单暂未计入已确认金额。</div>
          : <dl className="commission-amounts">
              <div><dt>{fullOrder ? "整单分润" : mine ? "我的收益" : "所选人员分润"}</dt>
                <dd><MoneyText value={row.profit_base} yuan strong emptyText="—" /></dd></div>
              {fullOrder && <>
                <div><dt>公司分润</dt><dd><MoneyText value={company ? company.profit_base : null} yuan emptyText="—" /></dd></div>
                <div><dt>人员分润</dt><dd><MoneyText value={row.personnel_profit_base} yuan emptyText="—" /></dd></div>
              </>}
            </dl>)}
        <CommissionDetailsTable row={row} personName={personName} showRole={!mobile} />
    </>;
    if (mobile) return <div className="h5-detail-panel ui-stack">{details}</div>;
    return (
      <ExpandedDetailSection title="分润明细" icon={<ApartmentOutlined />}
        count={`${showPeople ? `${people.size} 人 · ` : ""}${row.orders.length} 笔`}
        identifier={isVisible("order_no") && row.order_no ? { label: "订单编号", value: row.order_no } : undefined}>
        {details}
      </ExpandedDetailSection>
    );
  };
  const records = <DataTable<CommissionOrderGroup> loadFailed={Boolean(error)}
     h5Summary={["order_no", "profit_base", "user_name", "outbound_date"]}
     h5Details={mobile ? renderDetails : undefined}
     className="commission-records h5-paired-records"
     columns={arrangeCommission(columns)}
     rows={data?.order_groups ?? []}
     loading={loading || correctingPage}
     controlledPaging
     page={page}
     pageSize={pageSize}
     total={count}
     rowKey="order_id"
     expandable={mobile ? undefined : { expandRowByClick: true, expandedRowRender: renderDetails }}
     emptyText={error ? "分润数据不可用，请点击重新加载" : <ReportEmpty message="所选区间无分润记录" range={range}
       personFocus={personFocus} clearPerson={!mine && selectedUserId ? () => setSelectedUserId(0) : undefined} />}
     onPageChange={onPageChange}
  />;
  return (
    <ListPanelCard desktopLayout="report" className="commission-layout" filterClassName="commission-filters" stats={<StatRow items={[
          { label: "订单数", icon: mine ? <img className="desktop-metric-icon metric-art" data-tint="blue" src={receipt} alt="" /> : <span className="desktop-metric-icon metric-art" data-tint="blue"><OrderMetricArt kind="total" /></span>, kind: "count", amount: data ? String(data.total.order_count) : null },
          { label: mine ? "收益合计" : "分润合计", icon: mine ? <img className="desktop-metric-icon metric-art" data-tint="teal" src={coins} alt="" /> : <IndicatorArt kind="commission" />, amount: data?.total.profit_base ?? "-", hint: mine ? undefined : "待调整和未配置订单不计入已确认分润合计。" },
          ...(!mine ? [
            { label: "待调整", icon: <IndicatorArt kind="pending" />, kind: "count" as const, onClick: data ? () => setStatus("pending") : undefined, amount: data ? data.pending_order_count ?? 0 : null },
            { label: "未配置", icon: <IndicatorArt kind="unconfigured" />, kind: "count" as const, onClick: data ? () => setStatus("unconfigured") : undefined, amount: data ? data.unconfigured_order_count ?? 0 : null },
          ] : []),
        ]}
      />} title={mine ? "我的收益" : "分润对账"} hideTitle={!mine} help={mine ? "仅展示当前登录用户在分润配置中获得的收益。" : undefined} periodControl={picker}
      activeFilterCount={Number(mine || Boolean(selectedUserId)) + Number(Boolean(status))}
      periodSuffix={<TimeOrderIndicator descending={sortDesc} />}
      sortAction={<TimeOrderControl descending={sortDesc} onChange={setSortDesc} />}
      filters={
        <>
          <ToolbarSelect aria-label="分润状态" value={status} onChange={value => setStatus(String(value))}
            options={[{ value: "", label: "全部状态" }, { value: "confirmed", label: "已配置" },
              { value: "pending", label: "待调整" }, { value: "unconfigured", label: "未配置" }]} />
          {onMineChange && can("report.read") && canViewAll ? <Segmented aria-label="分润范围" value={mine ? "mine" : "all"}
            options={[{ label: "我的收益", value: "mine" }, { label: "全员分润", value: "all" }]}
            onChange={(value) => onMineChange(value === "mine")} /> : null}
          {!mine ? (
            <ToolbarSelect
              ref={personFocus}
              aria-label="分润人员筛选"
              value={selectedUserId}
              onChange={(value) => { setSummaryOrigin(null); setSelectedUserId((value as number) || 0); }}
              options={personOptions}
            />
          ) : null}
        </>
      }
      exportAction={<ReportExportButton disabled={loading || Boolean(error) || correctingPage} name="commission" personName={employeeOptions.get(selectedUserId)?.name} params={{ ...commissionParams, sort_desc: sortDesc }} />}
      notices={<>
        <ErrorBanner error={error} onRetry={reload} retrying={loading} />
        <ErrorBanner error={employeeError} onRetry={() => { void reloadEmployees().catch(() => undefined); }} />
      </>}
    >

      {!mine && !selectedUserId && data?.people_summary && <section className="visual-panel" aria-label="人员分润汇总">
        <HelpHint label="人员分润汇总" text={<PermissionButton permission="report.read" type="text" aria-expanded={expanded} onClick={() => setSummaryOpen(!expanded)}>
          <span>人员分润汇总</span> · {expanded ? "收起" : "展开"}</PermissionButton>}>仅统计已确认的人员分润，公司分润不包含在内。</HelpHint>
        {expanded && (data.people_summary.length ? <ul className="commission-person-list">{data.people_summary.map(person =>
          <li key={person.user_id}><PermissionButton permission="report.read" type="link" onClick={() => { setSummaryOrigin(status); setStatus("confirmed"); setSelectedUserId(person.user_id); }}>
            {person.user_name}</PermissionButton><span>{person.order_count} 单</span><MoneyText value={person.profit_base} tone="auto" /></li>)}</ul>
          : <p className="muted">所选范围暂无已确认人员分润</p>)}
      </section>}
      {!mine && selectedUserId > 0 && <PermissionButton type="link" permission="report.read" onClick={() => { setSelectedUserId(0); if (summaryOrigin != null) setStatus(summaryOrigin); setSummaryOrigin(null); }}>
        {employeeOptions.get(selectedUserId)?.name} · 返回全部人员</PermissionButton>}
      <OrderDetailLauncher ref={dialog} onChanged={reload} />
      {mobile && loading && !mine ? <H5ListSkeleton rows={3} /> : mobile ? <section aria-label="订单分润明细" className="h5-commission-orders">
        <h3>订单分润明细</h3>
        {records}
      </section> : (!loading || mine) && records}
    </ListPanelCard>
  );
}
