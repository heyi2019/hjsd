import { useH5Back } from "@h5/shared/ui/useH5Back";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { ListKeywordFilters } from "@/shared/ui/ListKeywordFilters";
import { useMemo, useState } from "react";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { H5PartyList } from "@h5/customers/shared/H5PartyList";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "../../shared/lib/listColumns";
import { partyDetailPath } from "../../shared/lib/partyNavigation";
import { useH5CustomerNavigation } from "@h5/customers/shared/useH5CustomerNavigation";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { CustomerListEmpty } from "../shared/CustomerListEmpty";
import { CustomerListSearch } from "../shared/CustomerListSearch";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { CustomerStatusFilter } from "../shared/CustomerStatusFilter";
import { Space, Typography } from "antd";
import { ColumnsType } from "antd/es/table";
import type { ReactNode } from "react";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { counterpartiesApi } from "../../shared/api/customers.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { configurableLabel, useOptionSet } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { MoneyText, DataTable, ErrorBanner, ConfirmButton, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { ToolbarMultiSelect } from "../../shared/ui/toolbar/ToolbarMultiSelect";
import { useCreatorOptions } from "../shared/useCreatorOptions";
import { useCounterpartyList } from "./useCounterpartyList";
import { CounterpartyDetailDrawer } from "./CounterpartyDetailDrawer";
import { usePartyDetailSelection } from "../shared/usePartyDetailSelection";
import { partyStatusConfirmation } from "../shared/partyStatus";
import { CounterpartyMergeModal } from "./CounterpartyMergeModal";
import { CounterpartyFormModals } from "./CounterpartyFormModals";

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
  const { mobile, openH5, h5Id, parent, returnToList } = useH5CustomerNavigation("counterparties");
  const auditSelection = useMemo(() => counterpartyNo ? { id: counterpartyNo } : null, [counterpartyNo]);
  const sourceParent = parent === "/customers" && auditSelection ? "/customers?tab=counterparties" : parent;
  const closeAudit = useH5Back(sourceParent);
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : mobile ? auditSelection : null, [h5Id, mobile, auditSelection]);
  // 合作方类型是动态 ID 字典，加载期保持 null 以禁用新建按钮，不臆造静态选项。
  const counterpartyTypeOptions = useOptionSet("COUNTERPARTY_TYPE");
  const counterpartyStatusOptions = useOptionSet("COUNTERPARTY_STATUS") ?? PARTY_STATUS_FALLBACK;
  const { statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter, setCreatorFilter,
    rows, total, counts, countsError, loading, error, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, load } = useCounterpartyList(active, createdPeriod);
  const { creatorOptions, creatorLabels } = useCreatorOptions();
  const fieldConfigResource = useOrderFormConfig("COUNTERPARTY");
  const fieldDefs = Object.values(fieldConfigResource.config).filter((field) => field.is_custom);
  const [open, setOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState<Counterparty | null>(null);
  const [editTarget, setEditTarget] = useState<Counterparty | null>(null);
  const { detailSelection, openDetail, closeDetail } = usePartyDetailSelection<Counterparty>(active, focusId, rows);

  const { arrange: arrangeColumns } = useListViewColumns("COUNTERPARTY");
  const changeStatus = async (row: Counterparty) => {
    if (!row.revision) throw new Error("合作方版本缺失，请刷新后重试");
    await counterpartiesApi.setStatus(row.id, row.status !== "ACTIVE", row.revision);
    appMessage.success(row.status === "ACTIVE" ? "合作方已拉黑，历史关系保留" : "合作方已解除拉黑");
    await load();
    returnToList();
  };
  const columns: ColumnsType<Counterparty> = [
    {
      title: "编号",
      dataIndex: "counterparty_no",
      render: (value: string, row) => (
        <Typography.Link
          href="#"
          onClick={(event) => {
            event.preventDefault();
            void openDetail(row);
          }}
        >
          {value}
        </Typography.Link>
      ),
    },
    { title: "名称", dataIndex: "display_name" },
    { title: "类型", dataIndex: "type", render: (v: string) => configurableLabel("COUNTERPARTY_TYPE", v) },
    { title: "累计利润", dataIndex: "cumulative_profit", align: "right",
      render: (_, row) => row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} /> },
    { title: "状态", dataIndex: "status", render: (v: string) => (
      <>
        <StatusTag status={v} optionSet="COUNTERPARTY_STATUS" />
      </>
    ) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name",
      shouldCellUpdate: (row, previous) => row.creator_display_name !== previous.creator_display_name, render: operatorDisplayName },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space size={2}>
          <PermissionButton permission="counterparty.read" size="small" onClick={() => void openDetail(row)}>
            详情
          </PermissionButton>
          {row.status !== "MERGED" && <>
            <PermissionButton permission="counterparty.update" size="small" disabled={row.status !== "ACTIVE"}
              onClick={() => setEditTarget(row)}>
              编辑
            </PermissionButton>
            <PermissionButton permission="counterparty.merge" size="small" disabled={row.status !== "ACTIVE"} onClick={() => setMergeSource(row)}>
              合并
            </PermissionButton>
            <ConfirmButton dialog
              popupClassName="customer-status-confirm"
              {...partyStatusConfirmation(row)}
              size="small"
              onConfirm={() => changeStatus(row)}
            >
              {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
            </ConfirmButton>
          </>}
        </Space>
      ),
    },
  ];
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
  const visible = arrangeColumns(columns);
  const visibleKeys = visibleFieldKeys(visible);
  const combineIdentity = visibleKeys.has("counterparty_no") && visibleKeys.has("display_name");
  const desktopColumns: typeof columns = [];
  for (const column of mobile ? [] : visible) {
    const key = columnKey(column);
    if (combineIdentity) {
      if (key === "display_name") continue;
      if (key === "counterparty_no") {
        desktopColumns.push({ ...column, title: "合作方", render: (_, row) => (
          <div className="party-name">
            <span aria-hidden data-tone={row.id % 4}>{Array.from(row.display_name || "合")[0]}</span>
            <div><strong>{row.display_name}</strong>
              <Typography.Link href="#" onClick={event => { event.preventDefault(); openDetail(row); }}>{row.counterparty_no}</Typography.Link>
            </div>
          </div>
        ) });
        continue;
      }
    }
    desktopColumns.push(column);
  }
  return (
    <>
      <div hidden={Boolean(h5Selection)}><ListPanelCard desktopLayout="summary" titleExtra={!mobile && rows && !error ? <span className="desk-count">共 {total} 条</span> : null}
        title={mobile ? "合作方" : "合作方列表"}
        filterClassName="counterparty-filter-bar"
        h5CreateInToolbar
        activeFilterCount={activeFilterCount}
        createAction={
          <ListActionButton permission="counterparty.create" disabled={Boolean(error) || rows === null || !counterpartyTypeOptions} onClick={() => { setOpen(true); }}>
            {mobile ? "新建" : "新建合作方"}
          </ListActionButton>
        }
        stats={<StatRow illustrations={[["team", "blue"], ["calendar", "orange"], ["user", "green"]]} items={[
          { label: "总数", kind: "count", amount: !loading && !error && !countsError ? counts.history ?? null : null },
          { label: "本期新增", kind: "count", amount: createdPeriod && rows && !loading && !error ? total : null },
          { label: "今日新增", kind: "count", amount: !loading && !error && !countsError ? counts.today ?? null : null },
        ]} />}
        notices={
          <ErrorBanner error={error ?? countsError} onRetry={() => void load()} retrying={loading} />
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
      </ListPanelCard></div>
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

