import { ListKeywordFilters } from "@/shared/ui/ListKeywordFilters";
import { useId, useMemo } from "react";
import { H5PartyList } from "@h5/customers/H5PartyList";
import { columnKey } from "../../shared/lib/listColumns";
import { partyDetailPath } from "../../shared/lib/partyNavigation";

import { useH5CustomerNavigation } from "@h5/customers/useH5CustomerNavigation";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { CustomerListSearch } from "../shared/CustomerListSearch";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import "./CustomerPanel.css";
import { PlusOutlined, SearchOutlined } from "@ant-design/icons";
import type { Customer } from "../../shared/api/types/customers";
import { DataTable, ErrorBanner, ExportButton, PermissionButton, PermissionGate, StatRow } from "../../shared/ui";
import { CustomerCreateModal } from "./CustomerCreateModal";
import { CustomerDetailDrawer } from "./CustomerDetailDrawer";
import { CustomerEditModal } from "./CustomerEditModal";
import { CustomerMergeModal } from "./CustomerMergeModal";
import { useCustomerController } from "./useCustomerController";
import { useCustomerList } from "./useCustomerList";
import { useSession } from "../../shared/state/session";
import type { ReactNode } from "react";
import { ToolbarMultiSelect } from "../../shared/ui/ToolbarMultiSelect";
import { Button } from "antd";

function ProfileIcon({ kind }: { kind: "group" | "month" | "today" }) {
  const id = useId();
  const person = <g><circle cx="48" cy="22" r="16" /><path d="M20 69a28 28 0 0 1 56 0Q48 78 20 69Z" /></g>;
  return <svg aria-hidden viewBox="0 0 96 80" data-kind={kind} fill={`url(#${id})`} stroke="white" strokeWidth="1.5">
    <defs><linearGradient id={id} x2="0.7" y2="1">
      <stop stopColor="white"/><stop offset=".6" stopColor="currentColor"/><stop offset="1" stopColor="white"/>
    </linearGradient></defs>
    {kind === "group" && <><g transform="translate(-14 16) scale(.65)">{person}</g><g transform="translate(48 16) scale(.65)">{person}</g></>}
    {kind === "month" ? <g transform="skewX(-7)">
      <rect x="14" y="13" width="68" height="58" rx="12"/><path d="M15 30H81M31 6V20M65 6V20M28 44H36M45 44H53M28 56H36" strokeWidth="5" strokeLinecap="round"/>
    </g> : person}
    {kind !== "group" && <><circle cx="75" cy="58" r="17" fill="currentColor"/><path d="M66 58H84M75 49V67" strokeWidth="4"/></>}
  </svg>;
}

export function CustomerPanel({ active = true, waitingForPeriod = false, focusId, orderFilter, onClearOrderFilter, createdPeriod, onClearCreatedPeriod, createdPicker }: { active?: boolean; waitingForPeriod?: boolean; focusId?: number; orderFilter?: { from?: string; to?: string }; onClearOrderFilter?: () => void; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode }) {
  const { mobile, openH5, h5Id, parent, returnToList } = useH5CustomerNavigation("profiles");
  const { username } = useSession();
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : null, [h5Id]);
  const {
    rows, total, summary, summaryLoading, summaryError, error, loading,
    sortDesc, setSortDesc, page, setPage, pageSize, setPageSize,
    searchInput, setSearchInput, keyword, setKeyword, statusFilter, setStatusFilter,
    creatorFilter, setCreatorFilter, exporting, exportCustomers, load, loadSummary,
  } = useCustomerList({ active, orderFilter, createdPeriod });
  const {
    activeDefs, actionError, actionPending, arrangeColumns, cancelEdit, cancelMerge,
    closeDetail, clearActionError, columns, createOpen, customerStatusOptions,
    creatorOptions, detailSelection, editForm, editTarget, fieldConfigResource, fieldDefs, form,
    mergeTarget, requestEdit, setCreateOpen, submitCreate, submitEdit, write,
  } = useCustomerController({ active, focusId, load, h5Detail: Boolean(h5Selection), onStatusChanged: returnToList });
  const newThisMonthCount = summary?.month_count;
  const newTodayCount = summary?.today_count;
  const initialLoading = rows === null && !error && (active || waitingForPeriod);
  const tableLoading = loading || initialLoading;
  const h5Columns = new Set(arrangeColumns(columns).map(columnKey));
  const stats = (
          <StatRow className={mobile ? undefined : "profile-metrics"}
            items={[
              { icon: !mobile && <ProfileIcon kind="group" />, label: "客户总数", kind: "count", amount: tableLoading ? null : error || rows === null ? "不可用" : String(total) },
              { icon: !mobile && <ProfileIcon kind="month" />, label: "本月新增客户数", kind: "count", amount: summaryLoading || initialLoading ? null : error || summaryError || rows === null ? "不可用" : String(newThisMonthCount ?? 0) },
              { icon: !mobile && <ProfileIcon kind="today" />, label: "今日新增客户数", kind: "count", amount: summaryLoading || initialLoading ? null : error || summaryError || rows === null ? "不可用" : String(newTodayCount ?? 0) },
            ]}
          />
  );
  return (
    <>
      <div hidden={Boolean(h5Selection)}>{!mobile && stats}<ListPanelCard
        className={mobile ? undefined : "profile-list"}
        title={mobile ? "客户档案" : "客户列表"}
        titleExtra={!mobile && rows && !error ? <span className="profile-count">共 {total} 条</span> : null}
        filterClassName="customer-list-filters"
        activeFilterCount={[createdPeriod, orderFilter, statusFilter, creatorFilter.length].filter(Boolean).length}
        createAction={
          <PermissionButton icon={mobile ? undefined : <PlusOutlined aria-hidden />} permission="customer.create" type="primary" disabled={Boolean(error) || rows === null} onClick={() => { clearActionError(); setCreateOpen(true); }}>
            {mobile ? "新建" : "新建客户"}
          </PermissionButton>
        }
        notices={
          <>
            <ErrorBanner error={error} onRetry={() => void load()} />
            {!error && <ErrorBanner error={summaryError} onRetry={() => void loadSummary()} retrying={summaryLoading} />}
          </>
        }
        primaryControl={
          <CustomerListSearch
            aria-label="搜索客户"
            enterButton={(
              <PermissionGate permission="customer.read">
                <span aria-label="搜索客户"><SearchOutlined /></span>
              </PermissionGate>
            )}
            value={searchInput}
            placeholder="搜索客户编号 / 名字 / 手机 / 微信 / QQ"
            setSearchInput={setSearchInput} setKeyword={setKeyword} setPage={setPage} />
        }
        filters={
          <>
            <ListKeywordFilters scope="CUSTOMER" value={keyword} onChange={(next) => { setSearchInput(next); setKeyword(next); setPage(1); }} />
            {createdPicker}
            {orderFilter ? <span className="customer-order-filter">订单操作人：{creatorOptions?.find((item) => item.value === username)?.label || username} · 订单日期：{orderFilter.from && orderFilter.to ? `${orderFilter.from} 至 ${orderFilter.to}` : "全部时间"}<button type="button" aria-label="清除订单筛选" onClick={onClearOrderFilter}>×</button></span> : null}
            <ToolbarSelect
              aria-label="客户状态"
              allowClear
              placeholder="全部状态"
              value={statusFilter}
              disabled={Boolean(error) || rows === null || customerStatusOptions === null}
              options={customerStatusOptions ?? []}
              onChange={(value) => {
                setStatusFilter(value);
                setPage(1);
              }}
            />
            <ToolbarMultiSelect
              aria-label="客户创建操作人筛选"
              selectedLabels={creatorFilter.map((value) => creatorOptions?.find((option) => option.value === value)?.label ?? value)}
              allowClear
              placeholder="创建操作人"
              value={creatorFilter}
              disabled={Boolean(error) || rows === null || creatorOptions === null}
              options={creatorOptions ?? []}
              onChange={(value) => {
                setCreatorFilter(value as string[]);
                setPage(1);
              }}
            />
            <TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />
          </>
        }
        exportAction={
          <ExportButton permission="customer.export" aria-label="导出客户数据" loading={exporting} disabled={Boolean(error) || rows === null} onClick={() => void exportCustomers()} />
        }
        stats={
          mobile ? stats : null
        }
      >
        {mobile ? <H5PartyList rows={error ? [] : rows ?? []} name={(row) => h5Columns.has("display_name") ? row.display_name : "客户详情"} number={(row) => h5Columns.has("customer_no") ? row.customer_no : ""}
          statusSet="CUSTOMER_STATUS" showStatus={h5Columns.has("status")} profit={(row) => row.cumulative_profit} profitLabel="累计利润"
          loading={tableLoading} emptyText={error ? "客户数据不可用，请点击重新加载" : "暂无客户档案"}
          page={page} pageSize={pageSize} total={error ? 0 : total} onPageChange={(next, size) => { setPage(next); setPageSize(size); }}
          onReload={() => load()}
          onOpen={(row) => openH5(partyDetailPath("customer", row.id, true))} /> : (
        <DataTable<Customer>
          h5Summary={["display_name", "status", "customer_no", "created_at", "list_profit", "actions"]}
          columns={arrangeColumns(columns)}
          rows={error ? [] : rows ?? []}
          loading={tableLoading}
          showHeaderWhileLoading
          page={page}
          pageSize={pageSize}
          total={error ? 0 : total}
          controlledPaging
          className="customer-table"

          emptyText={error || rows === null ? "客户数据不可用，请点击重新加载" : keyword.trim() || statusFilter || creatorFilter.length || createdPeriod || orderFilter ? <div>
            <div>没有符合条件的客户档案，请调整筛选条件</div>
            {(!createdPeriod || onClearCreatedPeriod) && (!orderFilter || onClearOrderFilter) && <Button type="link" onClick={() => { setSearchInput(""); setKeyword(""); setStatusFilter(undefined); setCreatorFilter([]); onClearOrderFilter?.(); onClearCreatedPeriod?.(); setPage(1); }}>清空客户筛选条件</Button>}
          </div> : "暂无客户档案"}
          onPageChange={(nextPage, nextSize) => {
            setPage(nextPage);
            setPageSize(nextSize);
          }}
         />
        )}
      </ListPanelCard></div>
      <CustomerCreateModal
        createOpen={createOpen}
        activeDefs={activeDefs}
        fieldConfigResource={fieldConfigResource}
        form={form}
        error={actionError}
        pending={actionPending}
        onCancel={() => { if (write.isPending()) return; clearActionError(); setCreateOpen(false); }}
        onSubmit={submitCreate}
      />
      <CustomerEditModal
        editTarget={editTarget}
        activeDefs={activeDefs}
        fieldConfigResource={fieldConfigResource}
        editForm={editForm}
        error={actionError}
        pending={actionPending}
        onCancel={() => { if (!write.isPending()) cancelEdit(); }}
        onSubmit={submitEdit}
      />
      <CustomerDetailDrawer
        selection={h5Selection ?? detailSelection}
        inline={Boolean(h5Selection)}
        renderActions={(row) => columns.find((column) => column.key === "actions")?.render?.(undefined, row, 0) as ReactNode}
        parent={parent}
        fieldDefs={fieldDefs}
        fieldConfigResource={fieldConfigResource}
        onClose={closeDetail}
        onRequestEdit={(row) => { returnToList(); requestEdit(row); }}
      />
      <CustomerMergeModal
        mergeTarget={mergeTarget}
        write={write}
        onCancel={cancelMerge}
        onMerged={async () => { await load(); returnToList(); }}
      />
    </>
  );
}
