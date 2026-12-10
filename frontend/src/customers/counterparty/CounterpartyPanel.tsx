import { useMemo } from "react";
import { MemoryRouter, useInRouterContext, useLocation, useMatch, useNavigate } from "react-router-dom";
import { H5PartyList } from "@h5/customers/H5PartyList";
import { useH5ListNavigation } from "@h5/shared/ui/useH5ListNavigation";
import { columnKey } from "../../shared/lib/listColumns";
import { h5CustomerColumns } from "@h5/customers/h5CustomerColumns";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { SearchInput } from "../../shared/ui/SearchInput";
import { TimeOrderControl } from "../../shared/ui/TimeOrderControl";
import { ToolbarSelect } from "../../shared/ui/ToolbarSelect";
import { Button, Space, Typography } from "antd";
import { ColumnsType } from "antd/es/table";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useOrderFormConfig } from "../../shared/forms/configurable-field/context";
import { counterpartiesApi } from "../../shared/api/customers.api";
import type { Counterparty } from "../../shared/api/types/customers";
import { configurableLabel, useOptionSet } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { DataTable, ErrorBanner, ConfirmButton, PermissionButton, StatRow, StatusTag } from "../../shared/ui";
import { MoneyText } from "../../shared/ui/MoneyText";
import { appMessage } from "../../shared/ui/appFeedback";
import { ToolbarMultiSelect } from "../../shared/ui/ToolbarMultiSelect";
import { useEmployeeOptions } from "../../shared/hooks/useEmployeeOptions";
import { useCounterpartyList } from "./useCounterpartyList";
import { CounterpartyDetailDrawer, type CounterpartyDetailSelection } from "./CounterpartyDetailDrawer";
import { CounterpartyFormModals } from "./CounterpartyFormModals";

type CounterpartyPanelProps = { active?: boolean; focusId?: number; createdPeriod?: { from: string; to: string } | null; onClearCreatedPeriod?: () => void; createdPicker?: ReactNode };
export function CounterpartyPanel(props: CounterpartyPanelProps) {
  const routed = useInRouterContext();
  return routed ? <CounterpartyPanelContent {...props} /> : <MemoryRouter initialEntries={["/customers"]}><CounterpartyPanelContent {...props} /></MemoryRouter>;
}
function CounterpartyPanelContent({ active = true, focusId, createdPeriod, onClearCreatedPeriod, createdPicker }: CounterpartyPanelProps) {
  const mobile = useH5Viewport();
  const match = useMatch("/customers/counterparties/:id");
  const location = useLocation();
  const navigate = useNavigate();
  const openH5 = useH5ListNavigation(mobile ? match?.pathname : undefined);
  const h5Id = mobile && match && Number.isSafeInteger(Number(match.params.id)) && Number(match.params.id) > 0 ? Number(match.params.id) : undefined;
  const h5Selection = useMemo(() => h5Id ? { id: h5Id } : null, [h5Id]);
  const counterpartyTypeOptions = useOptionSet("COUNTERPARTY_TYPE");
  const counterpartyStatusOptions = useOptionSet("COUNTERPARTY_STATUS");
  const { statusFilter, setStatusFilter, searchInput, setSearchInput, keyword, setKeyword, creatorFilter, setCreatorFilter,
    rows, total, counts, loading, error, sortDesc, setSortDesc, page, setPage, pageSize, setPageSize, load } = useCounterpartyList(active, createdPeriod);
  const { employees, settled: employeesSettled } = useEmployeeOptions();
  const creatorOptions = employeesSettled ? employees.map((item) => ({ label: item.display_name || item.username, value: item.username })) : null;
  const fieldConfigResource = useOrderFormConfig("COUNTERPARTY");
  const fieldDefs = Object.values(fieldConfigResource.config).filter((field) => field.is_custom);
  const [open, setOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Counterparty | null>(null);
  const [detailSelection, setDetailSelection] = useState<CounterpartyDetailSelection | null>(null);

  const openDetail = (id: number, row?: Counterparty) => setDetailSelection({ id, row });

  const handledFocusRef = useRef<number | null>(null);
  useEffect(() => {
    if (focusId == null || handledFocusRef.current === focusId) return;
    const row = rows?.find((item) => item.id === focusId);
    handledFocusRef.current = focusId;
    void openDetail(focusId, row);
  }, [focusId, rows]);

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
    { title: "状态", dataIndex: "status", render: (v: string, row) => (
      <>
        <StatusTag status={v} optionSet="COUNTERPARTY_STATUS" />
        {!mobile && <div><Typography.Text type="secondary"><small><span>累计利润</span> {row.cumulative_profit == null ? "—" : <MoneyText value={row.cumulative_profit} />}</small></Typography.Text></div>}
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
          <PermissionButton permission="counterparty.manage" size="small" disabled={row.status !== "ACTIVE"} onClick={() => { setEditTarget(row); }}>
            编辑
          </PermissionButton>
          <ConfirmButton
            popupClassName="customer-status-confirm"
            permission="counterparty.manage"
            size="small"
            title={row.status === "ACTIVE" ? "拉黑该合作方" : "解除拉黑"}
            description={row.status === "ACTIVE"
              ? "拉黑后不可作为新订单对手方；有历史参与关系的仅可拉黑，不可删除。"
              : "解除后可重新作为新订单对手方。"}
            danger={row.status === "ACTIVE"}
            onConfirm={async () => {
              await counterpartiesApi.setStatus(row.id, row.status !== "ACTIVE");
              appMessage.success(row.status === "ACTIVE" ? "合作方已拉黑，历史关系保留" : "合作方已解除拉黑");
              await load();
              if (h5Selection) navigate(location.state?.h5Parent ?? `/customers${location.search}`, { replace: true });
            }}
          >
            {row.status === "ACTIVE" ? "拉黑" : "解除拉黑"}
          </ConfirmButton>
        </Space>
      ),
    },
  ];
  const h5Columns = new Set(arrangeColumns(columns).map(columnKey));
  return (
    <>
      <div hidden={Boolean(h5Selection)}><ListPanelCard
        title="合作方"
        filterClassName="counterparty-filter-bar"
        activeFilterCount={[createdPeriod, statusFilter, creatorFilter.length].filter(Boolean).length}
        createAction={
          <PermissionButton permission="counterparty.manage" type="primary" disabled={Boolean(error) || rows === null || !counterpartyTypeOptions} onClick={() => { setOpen(true); }}>
            {mobile ? "新建" : "新建合作方"}
          </PermissionButton>
        }
        stats={<StatRow items={[
          { label: "合作方总数", kind: "count", amount: rows && !loading && !error ? total : null },
          { label: "本月新增", kind: "count", amount: !loading && !error ? counts.month ?? null : null },
          { label: "今日新增", kind: "count", amount: !loading && !error ? counts.today ?? null : null },
        ]} />}
        notices={
          <ErrorBanner error={error} onRetry={() => void load()} />
        }
        primaryControl={
          <SearchInput type="search" className="ui-filter-search" aria-label="搜索合作方" maxLength={128} allowClear value={searchInput}
            placeholder="搜索合作方编号 / 名称 / 联系方式"
            onChange={(event) => { setSearchInput(event.target.value); if (!event.target.value) { setKeyword(""); setPage(1); } }}
            onSearch={(value) => { setKeyword(value); setPage(1); }} />
        }
        filters={
          <>
            {createdPicker}
            <ToolbarSelect allowClear placeholder="按状态筛选" aria-label="合作方状态" value={statusFilter} options={counterpartyStatusOptions ?? []} disabled={counterpartyStatusOptions === null || rows === null} onChange={(value) => { setStatusFilter(value); setPage(1); }} />
            <ToolbarMultiSelect allowClear placeholder="创建操作人" aria-label="合作方创建操作人筛选" selectedLabels={creatorFilter.map((value) => creatorOptions?.find((option) => option.value === value)?.label ?? value)} value={creatorFilter} options={creatorOptions ?? []} disabled={creatorOptions === null || rows === null} onChange={(value) => { setCreatorFilter(value as string[]); setPage(1); }} />
            <TimeOrderControl descending={sortDesc} onChange={(value) => { setSortDesc(value); setPage(1); }} />
          </>
        }
      >
        {mobile ? <H5PartyList rows={error ? [] : rows ?? []} name={(row) => h5Columns.has("display_name") ? row.display_name : "合作方详情"} number={(row) => h5Columns.has("counterparty_no") ? row.counterparty_no : ""}
          statusSet="COUNTERPARTY_STATUS" showStatus={h5Columns.has("status")} profit={(row) => row.cumulative_profit} profitLabel="累计利润"
          loading={loading || (rows === null && !error)} emptyText={error ? "合作方数据不可用，请点击重新加载" : "暂无合作方"}
          page={page} pageSize={pageSize} total={error ? 0 : total} onPageChange={(next, size) => { setPage(next); setPageSize(size); }}
          onReload={() => void load()}
          searchValue={searchInput} searchPlaceholder="搜索合作方编号 / 名称 / 联系方式"
          onSearchChange={(value) => { setSearchInput(value); if (!value) { setKeyword(""); setPage(1); } }}
          onSearch={(value) => { setKeyword(value); setPage(1); }}
          statusFilter={statusFilter} onStatusFilterChange={(value) => { setStatusFilter(value); setPage(1); }}
          onOpen={(row) => openH5(`/customers/counterparties/${row.id}`)} /> : (
        <DataTable<Counterparty>
          h5Summary={["display_name", "status", "counterparty_no", "type", "list_profit", "actions"]}
          columns={mobile ? h5CustomerColumns(arrangeColumns(columns), "累计利润", row => row.cumulative_profit) : arrangeColumns(columns)}
          rows={error ? [] : rows ?? []}
          loading={loading || (rows === null && !error)}
          page={page}
          pageSize={pageSize}
          total={error ? 0 : total}
          controlledPaging
          emptyText={error ? "合作方数据不可用，请点击重新加载" : keyword.trim() || statusFilter || creatorFilter.length || createdPeriod ? <div>
            <div>没有符合条件的合作方，请调整筛选条件</div>
            {(!createdPeriod || onClearCreatedPeriod) && <Button type="link" onClick={() => { setSearchInput(""); setKeyword(""); setStatusFilter(undefined); setCreatorFilter([]); onClearCreatedPeriod?.(); setPage(1); }}>清空合作方筛选条件</Button>}
          </div> : "暂无合作方"}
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
        onSaved={async () => { await load(); if (h5Selection) navigate(location.state?.h5Parent ?? `/customers${location.search}`, { replace: true }); }}
      />

      <CounterpartyDetailDrawer
        selection={h5Selection ?? detailSelection}
        inline={Boolean(h5Selection)}
        renderActions={(row) => columns.find((column) => column.key === "actions")?.render?.(undefined, row, 0) as ReactNode}
        parent={location.state?.h5Parent ?? `/customers${location.search}`}
        fieldDefs={fieldDefs}
        fieldConfigResource={fieldConfigResource}
        onClose={() => setDetailSelection(null)}
        onRequestEdit={(target) => { if (h5Selection) navigate(location.state?.h5Parent ?? `/customers${location.search}`, { replace: true }); setDetailSelection(null); setEditTarget(target); }}
      />
    </>
  );
}

