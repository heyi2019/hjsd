import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { ListKeywordFilters } from "@/shared/ui/filters/ListKeywordFilters";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { H5PartyList } from "@h5/customers/shared/H5PartyList";
import { partyDetailPath } from "../../shared/lib/partyNavigation";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { CustomerListEmpty } from "../shared/list/CustomerListEmpty";
import { CustomerListSearch, PendingCustomerSearch } from "../shared/list/CustomerListSearch";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { CustomerStatusFilter } from "../shared/list/CustomerStatusFilter";
import type { ReactNode } from "react";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import type { Counterparty } from "../../shared/api/types/customers";
import { useOptionSet } from "@/shared/lib/options/optionSets";
import { DataTable, ErrorBanner, StatRow, StatusTag } from "../../shared/ui";
import { ToolbarMultiSelect } from "../../shared/ui/toolbar/ToolbarMultiSelect";
import { useCreatorOptions } from "../shared/list/useCreatorOptions";
import { CounterpartyDetailDrawer } from "./CounterpartyDetailDrawer";
import { CounterpartyMergeModal } from "./CounterpartyMergeModal";
import { CounterpartyFormModals } from "./CounterpartyFormModals";
import { useCounterpartyController } from "./useCounterpartyController";
import { useCounterpartyColumns } from "./useCounterpartyColumns";
// 加载期静态兜底：与后端 CounterpartyStatus 枚举及 StatusTag 的 PARTY_LABELS 一致。
const PARTY_STATUS_FALLBACK = [
  { value: "ACTIVE", label: "正常" },
  { value: "DISABLED", label: "已拉黑" },
  { value: "MERGED", label: "已合并" },
];

type CounterpartyPanelProps = { active?: boolean; focusId?: number; counterpartyNo?: string; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode };
export function CounterpartyPanel(props: CounterpartyPanelProps) {
  const routed = useInRouterContext();
  return routed ? <CounterpartyPanelContent {...props} /> : <MemoryRouter initialEntries={["/customers"]}><CounterpartyPanelContent {...props} /></MemoryRouter>;
}
function CounterpartyPanelContent({ active = true, focusId, counterpartyNo, createdPeriod, onClearCreatedPeriod, createdPicker }: CounterpartyPanelProps) {
  const controller = useCounterpartyController(active, focusId, counterpartyNo, createdPeriod);
  const {
    mobile, openH5, returnToList, auditSelection, sourceParent, closeAudit, h5Selection,
    statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter,
    setCreatorFilter, rows, total, counts, countsError, loading, error, sortDesc, setSortDesc, page,
    setPage, pageSize, setPageSize, load, open, setOpen, mergeSource, setMergeSource, editTarget,
    setEditTarget, detailSelection, closeDetail, changeStatus
  } = controller;
  const { visibleKeys, desktopColumns } = useCounterpartyColumns(controller);
  const counterpartyTypeOptions = useOptionSet("COUNTERPARTY_TYPE");
  const counterpartyStatusOptions = useOptionSet("COUNTERPARTY_STATUS") ?? PARTY_STATUS_FALLBACK;
  const { creatorOptions, creatorLabels } = useCreatorOptions();
  const fieldConfigResource = useOrderFormConfig("COUNTERPARTY");
  const fieldDefs = Object.values(fieldConfigResource.config).filter((field) => field.is_custom);
  const activeFilterCount = [createdPeriod, statusFilter, creatorFilter.length].filter(Boolean).length;
  const emptyText = <CustomerListEmpty subject="合作方" unavailable={Boolean(error)}
    filtered={Boolean(keyword.trim() || activeFilterCount)}
    onClear={!createdPeriod || onClearCreatedPeriod ? () => {
      setSearchInput("");
      setKeyword("");
      setStatusFilter(undefined);
      setCreatorFilter([]);
      onClearCreatedPeriod?.();
      setPage(1);
    } : undefined}
  />;
  return (
    <>
      <div hidden={Boolean(h5Selection)}><RetainedPanel viewOnly active={active}><ListPanelCard desktopLayout="summary" titleExtra={!mobile && rows && !error ? <span className="desk-count">共 {total} 条</span> : null}
        title={mobile ? "合作方" : "合作方列表"}
        filterClassName="counterparty-filter-bar"
        h5CreateInToolbar
        activeFilterCount={activeFilterCount}
        createAction={
          <ListActionButton permission="counterparty.create" disabled={Boolean(error) || rows === null || !counterpartyTypeOptions} onClick={() => { setOpen(true); }}>
            {mobile ? "新建" : "新建合作方"}
          </ListActionButton>
        }
        stats={<StatRow items={[
          { label: "总数", icon: <IndicatorArt kind="partners" />, kind: "count", amount: !loading && !error && !countsError ? counts.history ?? null : null },
          { label: "本期新增", icon: <IndicatorArt kind="recentPartners" />, kind: "count", amount: createdPeriod && rows && !loading && !error ? total : null },
          { label: "今日新增", icon: <IndicatorArt kind="newPartners" />, kind: "count", amount: !loading && !error && !countsError ? counts.today ?? null : null },
        ]} />}
        notices={
          <>
            <PendingCustomerSearch input={searchInput} keyword={keyword} restore={setSearchInput} />
            <ErrorBanner error={error ?? countsError} onRetry={() => void load()} retrying={loading} />
          </>
        }
        primaryControl={
          <CustomerListSearch type="search" aria-label="搜索合作方" maxLength={128} value={searchInput}
            title="搜索合作方编号 / 名称 / 联系方式" placeholder="搜编号、名称或联系方式"
            setSearchInput={setSearchInput} setKeyword={setKeyword} setPage={setPage} />
        }
        shortcuts={<ListKeywordFilters scope="COUNTERPARTY" value={keyword} onChange={(next) => { setSearchInput(next); setKeyword(next); setPage(1); }} />}
        sortAction={<TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />}
        filters={
          <>
            {createdPicker}
            <CustomerStatusFilter aria-label="合作方状态" mobilePlaceholder={mobile ? "按状态筛选" : undefined}
              value={statusFilter} options={counterpartyStatusOptions ?? []} disabled={counterpartyStatusOptions === null || rows === null}
              onStatusChange={setStatusFilter} setPage={setPage} />
            <ToolbarMultiSelect allowClear placeholder="创建操作人" aria-label="合作方创建操作人筛选" selectedLabels={creatorFilter.map((value) => creatorLabels.get(value) ?? value)} value={creatorFilter} options={creatorOptions ?? []} disabled={creatorOptions === null || rows === null} onChange={(value) => { setCreatorFilter(value as string[]); setPage(1); }} />
          </>
        }
      >
        {mobile ? <H5PartyList rows={error ? [] : rows ?? []} name={(row) => visibleKeys.has("display_name") ? row.display_name : "合作方详情"} number={(row) => visibleKeys.has("counterparty_no") ? row.counterparty_no : ""}
          status={visibleKeys.has("status") ? row => <StatusTag status={row.status} optionSet="COUNTERPARTY_STATUS" /> : undefined}
          profit={visibleKeys.has("cumulative_profit") ? row => row.cumulative_profit : undefined} profitLabel="累计利润"
          loading={loading || (rows === null && !error)} emptyText={emptyText}
          page={page} pageSize={pageSize} total={error ? 0 : total} onPageChange={(next, size) => { setPage(next); setPageSize(size); }}
          onReload={() => load()}
          onOpen={(row) => openH5(partyDetailPath("counterparty", row.id, true))} /> : (
        <DataTable<Counterparty>
          loadFailed={Boolean(error)}
          h5Summary={["display_name", "status", "counterparty_no", "type", "cumulative_profit", "actions"]}
          columns={desktopColumns}
          rows={error ? [] : rows ?? []}
          loading={loading || (rows === null && !error)}
          page={page}
          pageSize={pageSize}
          total={error ? 0 : total}
          controlledPaging
          emptyText={emptyText}
          onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}
        />
        )}
      </ListPanelCard></RetainedPanel></div>
      <CounterpartyFormModals
        open={open}
        editTarget={editTarget}
        fieldConfigResource={fieldConfigResource}
        counterpartyTypeOptions={counterpartyTypeOptions}
        listError={Boolean(error)}
        onCloseCreate={() => setOpen(false)}
        onCloseEdit={() => setEditTarget(null)}
        onSaved={async () => { await load(); returnToList(); }}
      />

      {mergeSource && <CounterpartyMergeModal
        key={mergeSource.id}
        source={mergeSource}
        onCancel={() => setMergeSource(null)}
        onMerged={() => { setMergeSource(null); closeDetail(); returnToList(); void load(); }}
      />}
      <CounterpartyDetailDrawer
        onOrderChanged={load}
        selection={h5Selection ?? auditSelection ?? detailSelection}
        inline={Boolean(h5Selection)}
        onRequestMerge={setMergeSource}
        onChangeStatus={changeStatus}
        parent={sourceParent}
        fieldDefs={fieldDefs}
        fieldConfigResource={fieldConfigResource}
        onClose={auditSelection ? closeAudit : closeDetail}
        onRequestEdit={(target) => { if (!h5Selection) closeDetail(); setEditTarget(target); }}
      />
    </>
  );
}
