import { ListKeywordFilters } from "@/shared/ui/ListKeywordFilters";
import { PlusOutlined } from "@ant-design/icons";
import { useMemo } from "react";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { H5PartyList } from "@h5/customers/H5PartyList";
import { visibleFieldKeys } from "@h5/shared/ui/H5TableRecord";
import { columnKey } from "../../shared/lib/listColumns";
import { partyDetailPath } from "../../shared/lib/partyNavigation";
import { useH5CustomerNavigation } from "@h5/customers/useH5CustomerNavigation";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { CustomerListEmpty } from "../shared/CustomerListEmpty";
import { CustomerListSearch } from "../shared/CustomerListSearch";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { Space, Typography } from "antd";
import { ColumnsType } from "antd/es/table";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { counterpartiesApi } from "../../shared/api/customers.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { configurableLabel, useOptionSet } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { MoneyText, DataTable, ErrorBanner, ConfirmButton, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { appMessage } from "../../shared/ui/appFeedback";
import { ToolbarMultiSelect } from "../../shared/ui/ToolbarMultiSelect";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useCounterpartyList } from "./useCounterpartyList";
import { CounterpartyDetailDrawer, type CounterpartyDetailSelection } from "./CounterpartyDetailDrawer";
import { CounterpartyMergeModal } from "./CounterpartyMergeModal";
import { CounterpartyFormModals } from "./CounterpartyFormModals";

type CounterpartyPanelProps = { active?: boolean; focusId?: number; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode };
export function CounterpartyPanel(props: CounterpartyPanelProps) {
  const routed = useInRouterContext();
  return routed ? <CounterpartyPanelContent {...props} /> : <MemoryRouter initialEntries={["/customers"]}><CounterpartyPanelContent {...props} /></MemoryRouter>;
}
function CounterpartyPanelContent({ active = true, focusId, createdPeriod, onClearCreatedPeriod, createdPicker }: CounterpartyPanelProps) {
  const { mobile, openH5, h5Id, parent, returnToList } = useH5CustomerNavigation("counterparties");
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : null, [h5Id]);
  const counterpartyTypeOptions = useOptionSet("COUNTERPARTY_TYPE");
  const counterpartyStatusOptions = useOptionSet("COUNTERPARTY_STATUS");
  const { statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter, setCreatorFilter,
    rows, total, counts, countsError, loading, error, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, load } = useCounterpartyList(active, createdPeriod);
  const { employees, settled: employeesSettled } = useEmployeeOptions();
  const creatorOptions = employeesSettled ? employees.map((item) => ({ label: item.display_name || item.username, value: item.username })) : null;
  const fieldConfigResource = useOrderFormConfig("COUNTERPARTY");
  const fieldDefs = Object.values(fieldConfigResource.config).filter((field) => field.is_custom);
  const [open, setOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState<Counterparty | null>(null);
  const [editTarget, setEditTarget] = useState<Counterparty | null>(null);
  const [detailSelection, setDetailSelection] = useState<CounterpartyDetailSelection | null>(null);

  const openDetail = (id: number, row?: Counterparty) => setDetailSelection({ id, row });

  const handledFocusRef = useRef<number | null>(null);
  useEffect(() => {
    if (!active || focusId == null) {
      if (!active || handledFocusRef.current !== null) setDetailSelection(null);
      handledFocusRef.current = null;
      return;
    }
    if (handledFocusRef.current === focusId) return;
    const row = rows?.find((item) => item.id === focusId);
    handledFocusRef.current = focusId;
    void openDetail(focusId, row);
  }, [active, focusId, rows]);

  const { arrange: arrangeColumns } = useListViewColumns("COUNTERPARTY");
  const columns: ColumnsType<Counterparty> = [
    {
      title: "编号",
      dataIndex: "counterparty_no",
      render: (value: string, row) => (
        <Typography.Link
          href="#"
          onClick={(event) => {
            event.preventDefault();
            void openDetail(row.id, row);
          }}
        >
          {value}
        </Typography.Link>
      ),
    },
    { title: "名称", dataIndex: "display_name" },
    { title: "类型", dataIndex: "type", render: (v: string) => configurableLabel("COUNTERPARTY_TYPE", v) },
    { title: "状态", dataIndex: "status", render: (v: string) => (
      <>
        <StatusTag status={v} optionSet="COUNTERPARTY_STATUS" />
      </>
    ) },
    { title: "创建操作人", key: "created_by", dataIndex: "creator_display_name", render: operatorDisplayName },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => (
        <Space size={2}>
          {!h5Selection && <PermissionButton permission="counterparty.read" size="small" onClick={() => void openDetail(row.id, row)}>
            详情
          </PermissionButton>}
          {row.status !== "MERGED" && <>
            <PermissionButton permission="counterparty.manage" size="small" disabled={row.status !== "ACTIVE"} onClick={() => { setEditTarget(row); }}>
              编辑
            </PermissionButton>
            <PermissionButton permission="counterparty.manage" size="small" onClick={() => setMergeSource(row)}>
              合并
            </PermissionButton>
            <ConfirmButton
              popupClassName="customer-status-confirm"
              permission="counterparty.manage"
              size="small"
              title={row.status === "ACTIVE" ? "拉黑该合作方" : "解除拉黑"}
              okText={mobile ? undefined : row.status === "ACTIVE" ? "确认拉黑" : "确认解除拉黑"}
              description={row.status === "ACTIVE"
                ? "拉黑后不可作为新订单对手方；有历史参与关系的仅可拉黑，不可删除。"
                : "解除后可重新作为新订单对手方。"}
              danger={row.status === "ACTIVE"}
              onConfirm={async () => {
                await counterpartiesApi.setStatus(row.id, row.status !== "ACTIVE");
                appMessage.success(row.status === "ACTIVE" ? "合作方已拉黑，历史关系保留" : "合作方已解除拉黑");
                await load();
                returnToList();
              }}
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
  const h5Columns = visibleFieldKeys(visible);
  const desktopColumns: typeof columns = [];
  for (const column of visible) {
    const key = columnKey(column);
    if (h5Columns.has("counterparty_no") && h5Columns.has("display_name")) {
      if (key === "display_name") continue;
      if (key === "counterparty_no") {
        desktopColumns.push({ ...column, title: "合作方", render: (_, row) => (
          <div className="party-name">
            <span aria-hidden data-tone={row.id % 4}>{Array.from(row.display_name || "合")[0]}</span>
            <div><strong>{row.display_name}</strong>
              <Typography.Link href="#" onClick={event => { event.preventDefault(); openDetail(row.id, row); }}>{row.counterparty_no}</Typography.Link>
            </div>
          </div>
        ) });
        continue;
      }
    }
    desktopColumns.push(column);
    if (key === "status") desktopColumns.splice(desktopColumns.length - 1, 0, {
      title: "累计利润", key: "list_profit", align: "right", fixed: column.fixed,
      render: (_, row) => row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} />,
    });
  }
  return (
    <>
      <div hidden={Boolean(h5Selection)}><ListPanelCard desktopLayout="summary" titleExtra={!mobile && rows && !error ? <span className="desk-count">共 {total} 条</span> : null}
        title={mobile ? "合作方" : "合作方列表"}
        filterClassName="counterparty-filter-bar"
        activeFilterCount={activeFilterCount}
        createAction={
          <PermissionButton icon={mobile ? undefined : <PlusOutlined aria-hidden />} permission="counterparty.manage" type="primary" disabled={Boolean(error) || rows === null || !counterpartyTypeOptions} onClick={() => { setOpen(true); }}>
            {mobile ? "新建" : "新建合作方"}
          </PermissionButton>
        }
        stats={<StatRow illustrations={[["team", "blue"], ["calendar", "orange"], ["user", "green"]]} items={[
          { label: "合作方总数", kind: "count", amount: !loading && !error && !countsError ? counts.history ?? null : null },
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
            <ToolbarSelect allowClear placeholder="按状态筛选" aria-label="合作方状态" value={statusFilter} options={counterpartyStatusOptions ?? []} disabled={counterpartyStatusOptions === null || rows === null} onChange={(value) => { setStatusFilter(value); setPage(1); }} />
            <ToolbarMultiSelect allowClear placeholder="创建操作人" aria-label="合作方创建操作人筛选" selectedLabels={creatorFilter.map((value) => creatorOptions?.find((option) => option.value === value)?.label ?? value)} value={creatorFilter} options={creatorOptions ?? []} disabled={creatorOptions === null || rows === null} onChange={(value) => { setCreatorFilter(value as string[]); setPage(1); }} />
          </>
        }
      >
        {mobile ? <H5PartyList rows={error ? [] : rows ?? []} name={(row) => h5Columns.has("display_name") ? row.display_name : "合作方详情"} number={(row) => h5Columns.has("counterparty_no") ? row.counterparty_no : ""}
          statusSet="COUNTERPARTY_STATUS" showStatus={h5Columns.has("status")} profit={(row) => row.cumulative_profit} profitLabel="累计利润"
          loading={loading || (rows === null && !error)} emptyText={emptyText}
          page={page} pageSize={pageSize} total={error ? 0 : total} onPageChange={(next, size) => { setPage(next); setPageSize(size); }}
          onReload={() => load()}
          onOpen={(row) => openH5(partyDetailPath("counterparty", row.id, true))} /> : (
        <DataTable<Counterparty>
          loadFailed={Boolean(error)}
          h5Summary={["display_name", "status", "counterparty_no", "type", "list_profit", "actions"]}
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
        onMerged={() => { setMergeSource(null); setDetailSelection(null); returnToList(); void load(); }}
      />}
      <CounterpartyDetailDrawer
        selection={h5Selection ?? detailSelection}
        inline={Boolean(h5Selection)}
        renderActions={(row) => columns.find((column) => column.key === "actions")?.render?.(undefined, row, 0) as ReactNode}
        parent={parent}
        fieldDefs={fieldDefs}
        fieldConfigResource={fieldConfigResource}
        onClose={() => setDetailSelection(null)}
        onRequestEdit={(target) => { returnToList(); setDetailSelection(null); setEditTarget(target); }}
      />
    </>
  );
}

