import { useMemo } from "react";
import { useLocation, useMatch, useNavigate } from "react-router-dom";
import { H5PartyList } from "@h5/customers/H5PartyList";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import { columnKey } from "../../shared/lib/listColumns";
import { h5CustomerColumns } from "@h5/customers/h5CustomerColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { SearchInput } from "../../shared/ui/SearchInput";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { SearchOutlined } from "@ant-design/icons";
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

export function CustomerPanel({ active = true, waitingForPeriod = false, focusId, orderFilter, onClearOrderFilter, createdPeriod, onClearCreatedPeriod, createdPicker }: { active?: boolean; waitingForPeriod?: boolean; focusId?: number; orderFilter?: { from?: string; to?: string }; onClearOrderFilter?: () => void; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode }) {
  const mobile = useH5Viewport();
  const { username } = useSession();
  const match = useMatch("/customers/profiles/:id");
  const location = useLocation();
  const navigate = useNavigate();
  const openH5 = useH5ListNavigation(mobile ? match?.pathname : undefined);
  const h5Id = mobile && match && Number.isSafeInteger(Number(match.params.id)) && Number(match.params.id) > 0 ? Number(match.params.id) : undefined;
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : null, [h5Id]);
  const {
    rows, total, summary, summaryLoading, summaryError, error, loading,
    sortDesc, setSortDesc, page, setPage, pageSize, setPageSize,
    searchInput, setSearchInput, keyword, setKeyword, statusFilter, setStatusFilter,
    creatorFilter, setCreatorFilter, exporting, exportCustomers, load,
  } = useCustomerList({ active, orderFilter, createdPeriod });
  const {
    activeDefs, actionError, actionPending, arrangeColumns, cancelEdit, cancelMerge,
    closeDetail, clearActionError, columns, createOpen, customerStatusOptions,
    creatorOptions, detailSelection, editForm, editTarget, fieldConfigResource, fieldDefs, form,
    mergeTarget, requestEdit, setCreateOpen, submitCreate, submitEdit, write,
  } = useCustomerController({ active, focusId, load, h5Detail: Boolean(h5Selection), onStatusChanged: () => { if (h5Selection) navigate(location.state?.h5Parent ?? `/customers${location.search}`, { replace: true }); } });
  const newThisMonthCount = summary?.month_count;
  const newTodayCount = summary?.today_count;
  const initialLoading = rows === null && !error && (active || waitingForPeriod);
  const tableLoading = loading || initialLoading;
  const h5Columns = new Set(arrangeColumns(columns).map(columnKey));
  return (
    <>
      <div hidden={Boolean(h5Selection)}><ListPanelCard
        title="客户档案"
        filterClassName="customer-list-filters"
        activeFilterCount={[createdPeriod, orderFilter, statusFilter, creatorFilter.length].filter(Boolean).length}
        createAction={
          <PermissionButton permission="customer.create" type="primary" disabled={Boolean(error) || rows === null} onClick={() => { clearActionError(); setCreateOpen(true); }}>
            {mobile ? "新建" : "新建客户"}
          </PermissionButton>
        }
        notices={
          <>
            <ErrorBanner error={error} onRetry={() => void load()} />
            <ErrorBanner error={summaryError} onRetry={() => void load()} />
          </>
        }
        primaryControl={
          <SearchInput
            className="ui-filter-search"
            aria-label="搜索客户"
            enterButton={(
              <PermissionGate permission="customer.read">
                <span aria-label="搜索客户"><SearchOutlined /></span>
              </PermissionGate>
            )}
            value={searchInput}
            allowClear
            placeholder="搜索客户编号 / 名字 / 手机 / 微信 / QQ"
            onChange={(event) => {
              setSearchInput(event.target.value);
              if (!event.target.value) {
                setKeyword("");
                setPage(1);
              }
            }}
            onSearch={(value) => {
              setKeyword(value);
              setPage(1);
            }}
          />
        }
        filters={
          <>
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
          <StatRow
            items={[
              { label: "客户总数", kind: "count", amount: tableLoading ? null : error || rows === null ? "不可用" : String(total) },
              { label: "本月新增客户数", kind: "count", amount: summaryLoading || initialLoading ? null : error || summaryError || rows === null ? "不可用" : String(newThisMonthCount ?? 0) },
              { label: "今日新增客户数", kind: "count", amount: summaryLoading || initialLoading ? null : error || summaryError || rows === null ? "不可用" : String(newTodayCount ?? 0) },
            ]}
          />
        }
      >
        {mobile ? <H5PartyList rows={error ? [] : rows ?? []} name={(row) => h5Columns.has("display_name") ? row.display_name : "客户详情"} number={(row) => h5Columns.has("customer_no") ? row.customer_no : ""}
          statusSet="CUSTOMER_STATUS" showStatus={h5Columns.has("status")} profit={(row) => row.cumulative_profit} profitLabel="累计利润"
          loading={tableLoading} emptyText={error ? "客户数据不可用，请点击重新加载" : "暂无客户档案"}
          page={page} pageSize={pageSize} total={error ? 0 : total} onPageChange={(next, size) => { setPage(next); setPageSize(size); }}
          onReload={() => void load()}
          searchValue={searchInput} searchPlaceholder="搜索客户编号 / 名字 / 手机 / 微信 / QQ"
          onSearchChange={(value) => { setSearchInput(value); if (!value) { setKeyword(""); setPage(1); } }}
          onSearch={(value) => { setKeyword(value); setPage(1); }}
          statusFilter={statusFilter} onStatusFilterChange={(value) => { setStatusFilter(value); setPage(1); }}
          onOpen={(row) => openH5(`/customers/profiles/${row.id}`)} /> : (
        <DataTable<Customer>
          h5Summary={["display_name", "status", "customer_no", "created_at", "list_profit", "actions"]}
          columns={mobile ? h5CustomerColumns(arrangeColumns(columns), "累计利润", row => row.cumulative_profit) : arrangeColumns(columns)}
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
        parent={location.state?.h5Parent ?? `/customers${location.search}`}
        fieldDefs={fieldDefs}
        fieldConfigResource={fieldConfigResource}
        onClose={closeDetail}
        onRequestEdit={(row) => { if (h5Selection) navigate(location.state?.h5Parent ?? `/customers${location.search}`, { replace: true }); requestEdit(row); }}
      />
      <CustomerMergeModal
        mergeTarget={mergeTarget}
        write={write}
        onCancel={cancelMerge}
        onMerged={async () => { await load(); if (h5Selection) navigate(location.state?.h5Parent ?? `/customers${location.search}`, { replace: true }); }}
      />
    </>
  );
}
