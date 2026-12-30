import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { ListKeywordFilters } from "@/shared/ui/filters/ListKeywordFilters";
import { useMemo } from "react";
import { H5PartyList } from "@h5/customers/shared/H5PartyList";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { partyDetailPath } from "../../shared/lib/partyNavigation";

import { useH5CustomerNavigation } from "@h5/customers/shared/useH5CustomerNavigation";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { CustomerListEmpty } from "../shared/list/CustomerListEmpty";
import { CustomerListSearch, PendingCustomerSearch } from "../shared/list/CustomerListSearch";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { CustomerStatusFilter } from "../shared/list/CustomerStatusFilter";
import "./CustomerPanel.css";
import { SearchOutlined } from "@ant-design/icons";
import type { Customer } from "../../shared/api/types/customers";
import { DataTable, ErrorBanner, ExportButton, PermissionGate, StatRow, StatusTag } from "../../shared/ui";
import { CustomerCreateModal } from "./CustomerCreateModal";
import { CustomerDetailDrawer } from "./CustomerDetailDrawer";
import { CustomerEditModal } from "./CustomerEditModal";
import { CustomerMergeModal } from "./CustomerMergeModal";
import { useCustomerController } from "./useCustomerController";
import { useCustomerList } from "./useCustomerList";
import { useSession } from "../../shared/state/session";
import type { ReactNode } from "react";
import { ToolbarMultiSelect } from "../../shared/ui/toolbar/ToolbarMultiSelect";

export function CustomerPanel({ active = true, waitingForPeriod = false, focusId, orderFilter, onClearOrderFilter, createdPeriod, onClearCreatedPeriod, createdPicker }: { active?: boolean; waitingForPeriod?: boolean; focusId?: number; orderFilter?: { from?: string; to?: string }; onClearOrderFilter?: () => void; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode }) {
  const { mobile, openH5, h5Id, parent, returnToList } = useH5CustomerNavigation("profiles");
  const { username, can } = useSession();
  const canReadContacts = can("customer.contact.read");
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : null, [h5Id]);
  const {
    rows, total, periodCount, summary, summaryLoading, summaryError, error, loading,
    sortDesc, setSortDesc, page, setPage, pageSize, setPageSize,
    searchInput, setSearchInput, keyword, setKeyword, statusFilter, setStatusFilter,
    creatorFilter, setCreatorFilter, exporting, exportCustomers, load, loadSummary,
  } = useCustomerList({ active, orderFilter, createdPeriod });
  const {
    activeDefs, actionError, actionPending, arrangeColumns, cancelEdit, cancelMerge,
    closeDetail, clearActionError, columns, createOpen, customerStatusOptions,
    creatorOptions, creatorLabels, detailSelection, editForm, editTarget, fieldConfigResource, fieldDefs, form,
    mergeTarget, requestEdit, requestMerge, changeStatus, setCreateOpen, submitCreate, submitEdit, write,
  } = useCustomerController({ active, focusId, load, onStatusChanged: returnToList });
  const summaryAmount = (value: number | undefined) =>
    error || summaryError ? "不可用" : summaryLoading || waitingForPeriod ? null : value ?? null;
  const initialLoading = rows === null && !error && (active || waitingForPeriod);
  const tableLoading = loading || initialLoading;
  const visible = arrangeColumns(columns);
  const h5Columns = mobile ? visibleFieldKeys(visible) : null;
  const orderDates = orderFilter?.from
    ? orderFilter.to ? `${orderFilter.from} 至 ${orderFilter.to}` : `${orderFilter.from} 起`
    : orderFilter?.to ? `截至 ${orderFilter.to}` : "全部时间";
  const activeFilterCount = [createdPeriod, orderFilter, statusFilter, creatorFilter.length].filter(Boolean).length;
  const emptyText = <CustomerListEmpty subject="客户" unavailable={Boolean(error) || rows === null}
    filtered={Boolean(keyword.trim() || activeFilterCount)}
    onClear={(!createdPeriod || onClearCreatedPeriod) && (!orderFilter || onClearOrderFilter) ? () => {
      setSearchInput("");
      setKeyword("");
      setStatusFilter(undefined);
      setCreatorFilter([]);
      onClearOrderFilter?.();
      onClearCreatedPeriod?.();
      setPage(1);
    } : undefined}
  />;
  const stats = (
    <StatRow items={[
        { label: "总数", icon: <IndicatorArt kind="customers" />, kind: "count", amount: summaryAmount(summary?.total_count) },
        { label: "本期新增", icon: <IndicatorArt kind="recentCustomers" />, kind: "count", amount: error ? "不可用" : periodCount },
        { label: "今日新增", icon: <IndicatorArt kind="newCustomers" />, kind: "count", amount: summaryAmount(summary?.today_count) },
      ]}
    />
  );
  return (
    <>
      <div hidden={Boolean(h5Selection)}><RetainedPanel viewOnly active={active}><ListPanelCard desktopLayout="summary"
        className={mobile ? undefined : "profile-list"}
        title={mobile ? "客户档案" : "客户列表"}
        titleExtra={!mobile && rows && !error ? <span className="profile-count">共 {total} 条</span> : null}
        filterClassName="customer-list-filters"
        h5CreateInToolbar
        activeFilterCount={activeFilterCount}
        createAction={
          <ListActionButton permission="customer.create" disabled={Boolean(error) || rows === null} onClick={() => { clearActionError(); setCreateOpen(true); }}>
            {mobile ? "新建" : "新建客户"}
          </ListActionButton>
        }
        notices={
          <>
            <PendingCustomerSearch input={searchInput} keyword={keyword} restore={setSearchInput} />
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
            title={canReadContacts ? "搜索客户编号 / 名字 / 手机 / 微信 / QQ" : "搜索客户编号 / 名字"} placeholder={canReadContacts ? "搜编号、姓名或联系方式" : "搜编号或姓名"}
            setSearchInput={setSearchInput} setKeyword={setKeyword} setPage={setPage} />
        }
        shortcuts={<ListKeywordFilters scope="CUSTOMER" value={keyword} onChange={(next) => { setSearchInput(next); setKeyword(next); setPage(1); }} />}
        sortAction={<TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />}
        filters={
          <>
            {createdPicker}
            {orderFilter ? <span className="customer-order-filter">订单操作人：{creatorLabels.get(username) || username} · 订单日期：{orderDates}<button type="button" aria-label="清除订单筛选" onClick={onClearOrderFilter}>×</button></span> : null}
            <CustomerStatusFilter
              aria-label="客户状态"
              value={statusFilter}
              disabled={Boolean(error) || rows === null || customerStatusOptions === null}
              options={customerStatusOptions ?? []}
              onStatusChange={setStatusFilter}
              setPage={setPage}
            />
            <ToolbarMultiSelect
              aria-label="客户创建操作人筛选"
              selectedLabels={creatorFilter.map((value) => creatorLabels.get(value) ?? value)}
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
          </>
        }
        exportAction={
          <ExportButton permission="customer.export" aria-label="导出客户数据" loading={exporting} disabled={loading || Boolean(error) || rows === null || searchInput.trim() !== keyword.trim()} onClick={() => void exportCustomers()} />
        }
        stats={stats}
      >
        {h5Columns ? <H5PartyList rows={error ? [] : rows ?? []} name={(row) => h5Columns.has("display_name") ? row.display_name : "客户详情"} number={(row) => h5Columns.has("customer_no") ? row.customer_no : ""}
          status={h5Columns.has("status") ? row => <StatusTag status={row.status} optionSet="CUSTOMER_STATUS" /> : undefined}
          profit={h5Columns.has("cumulative_profit") ? row => row.cumulative_profit : undefined} profitLabel="累计利润"
          loading={tableLoading} emptyText={emptyText}
          page={page} pageSize={pageSize} total={error ? 0 : total} onPageChange={(next, size) => { setPage(next); setPageSize(size); }}
          onReload={() => load()}
          onOpen={(row) => openH5(partyDetailPath("customer", row.id, true))} /> : (
        <DataTable<Customer>
          preMounted={!active && !waitingForPeriod}
          loadFailed={Boolean(error)}
          columns={visible}
          rows={error ? [] : rows ?? []}
          loading={tableLoading}
          showHeaderWhileLoading
          page={page}
          pageSize={pageSize}
          total={error ? 0 : total}
          controlledPaging
          className="customer-table"

          emptyText={emptyText}
          onPageChange={(nextPage, nextSize) => {
            setPage(nextPage);
            setPageSize(nextSize);
          }}
         />
        )}
      </ListPanelCard></RetainedPanel></div>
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
      {!editTarget && <CustomerDetailDrawer
        onOrderChanged={load}
        selection={h5Selection ?? detailSelection}
        inline={Boolean(h5Selection)}
        onRequestMerge={requestMerge}
        onChangeStatus={changeStatus}
        parent={parent}
        fieldDefs={fieldDefs}
        fieldConfigResource={fieldConfigResource}
        onClose={closeDetail}
        onRequestEdit={(row) => { returnToList(); requestEdit(row); }}
      />}
      <CustomerMergeModal
        mergeTarget={mergeTarget}
        write={write}
        onCancel={cancelMerge}
        onMerged={async () => { await load(); returnToList(); }}
      />
    </>
  );
}
