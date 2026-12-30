import { DetailLoading } from "@/shared/ui/PageLoading";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { CloseOutlined } from "@ant-design/icons";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { auditActorOption, auditObjectName, isActiveAuditAction } from "./auditLabels";
import { CONFIG_ITEM_OPTIONS, actionFilterLabel } from "./auditHelpers";
import { FilteredListEmpty } from "@/shared/ui/lists/FilteredListEmpty";
import type { AuditLogRow } from "../../shared/api/types/ops";
import { DataTable, ErrorBanner, Select } from "../../shared/ui";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { useAuditNavigation } from "./useAuditNavigation";
import { useAuditQuery } from "./useAuditQuery";
import { useAuditColumns } from "./useAuditColumns";
import { H5AuditDay } from "@h5/settings/audit/H5AuditTimeline";
import dayjs from "dayjs";
import "./AuditPanel.css";

export function AuditPanel() {
  const routed = useInRouterContext();
  return routed ? <AuditPanelContent /> : <MemoryRouter><AuditPanelContent /></MemoryRouter>;
}

function AuditPanelContent() {
  const { resume, mobile, recoveryLink } = useAuditNavigation();
  const query = useAuditQuery(resume);
  const { columns, summaryKey, day } = useAuditColumns(query, recoveryLink, mobile);
  const {
    retainResult, rows, page, setPage, pageSize, setPageSize, total, loading, configItem, entityType, entityId,
    update, clear, setEntityKeyword, entityIds, entityIdsLoading, entityIdsError, setEntityIdsAttempt,
    action, actor, fromDate, toDate, actions, types, actors, actionOptions, objectNames, actorOptions,
    error, invalidDateRange, hasFilters, load, display, entityTypeLabel,
    entityNumberPlaceholder, entityTypeOptions
  } = query;
  const selectedActor = actorOptions.find(option => option.username === actor);
  const activeFilters = [
    { label: "配置项", value: configItem && (CONFIG_ITEM_OPTIONS.flatMap(group => group.options).find(item => item.value === configItem)?.label ?? configItem), remove: () => update({ configItem: "" }) },
    { label: "对象类型", value: entityType && entityTypeLabel(entityType), remove: () => update({ entityType: "" }) },
    { label: "对象编号", value: entityId && auditObjectName(objectNames, entityType, entityId, entityTypeLabel(entityType)), remove: () => update({ entityId: "" }) },
    { label: "动作", value: action && actionFilterLabel(action), remove: () => update({ action: "" }) },
    { label: "操作人", value: selectedActor ? auditActorOption(actor, selectedActor.display_name) : actor, remove: () => update({ actor: "" }) },
    { label: "日期", value: [fromDate, toDate].filter(Boolean).join(" 至 "), remove: () => update({ fromDate: "", toDate: "" }) },
  ].filter(item => item.value);
  const dateFilter = <BusinessPeriodPicker
    className="audit-filter-date"
    label="审计日期范围"
    value={fromDate && toDate ? [dayjs(fromDate), dayjs(toDate)] : null}
    onChange={value => update({ fromDate: value?.[0].format("YYYY-MM-DD") ?? "", toDate: value?.[1].format("YYYY-MM-DD") ?? "" })}
  />;
  return (
    <section className={mobile ? "ui-stack h5-audit-timeline" : "ui-stack"}>
      <ErrorBanner error={error} onRetry={invalidDateRange ? undefined : () => void load()} retrying={loading} />
      <ErrorBanner error={actions.error && { message: "审计动作加载失败，暂用内置选项" }} onRetry={actions.reload} retrying={actions.loading} />
      <ErrorBanner error={types.error && { message: "对象类型加载失败，暂用内置选项" }} onRetry={types.reload} retrying={types.loading} />
      <ErrorBanner error={actors.error} onRetry={actors.reload} retrying={actors.loading} />
      <ErrorBanner error={entityIdsError} onRetry={() => setEntityIdsAttempt((value) => value + 1)} />
      <ListPanelCard desktopLayout="summary" title={display.get("audit_title") || "审计记录"} className="audit-panel" filterLayout="flex" filterClassName="audit-filter-bar"
        h5ToolbarAboveTitle primaryControl={mobile ? day && <H5AuditDay date={day} /> : dateFilter}
        activeFilterCount={activeFilters.length}
        filters={<>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="审计配置项"
            placeholder="配置项"
            className="audit-filter-select audit-config-item-select"
            value={configItem || undefined}
            onChange={value => update({ configItem: value ?? "" })}
            options={CONFIG_ITEM_OPTIONS}
          />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="审计对象类型"
            placeholder="对象类型"
            className="audit-filter-select audit-entity-type-select"
            value={entityType || undefined}
            onChange={value => update({ entityType: value ?? "" })}
            options={entityTypeOptions}
          />
          <Select allowClear showSearch filterOption={false} aria-label="对象编号" className="audit-filter-select audit-entity-id-select"
            placeholder={entityNumberPlaceholder} disabled={!entityType} loading={entityIdsLoading} value={entityId || undefined}
            onSearch={setEntityKeyword} onChange={value => update({ entityId: value ?? "" })}
            options={entityIds.map((value) => ({ value, label: auditObjectName(objectNames, entityType, value, entityTypeLabel(entityType)) }))}
            notFoundContent={entityIdsLoading ? <DetailLoading compact message="正在加载编号…" />
              : entityIdsError ? "编号加载失败，请重试" : "没有匹配的编号"} />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="审计动作"
            placeholder="动作"
            className="audit-filter-select audit-action-select"
            value={action || undefined}
            onChange={value => update({ action: value ?? "" })}
            options={actionOptions
              .filter(isActiveAuditAction)
              .map((value) => ({ value, label: actionFilterLabel(value) }))}
          />
          <Select allowClear showSearch optionFilterProp="label" aria-label="操作人" placeholder="操作人"
            className="audit-filter-select audit-actor-select" value={actor || undefined} onChange={value => update({ actor: value ?? "" })}
            options={actorOptions.map(({ username, display_name }) => ({ value: username, label: auditActorOption(username, display_name) }))} />
          {mobile && dateFilter}
        </>}>
        {hasFilters && <div className="audit-selected" role="group" aria-label="已选筛选条件">
          {activeFilters.map(({ label, value, remove }) =>
            <LocalActionButton key={label} aria-label={`移除${label}筛选`} onResetFilter={remove}>
              <span>{label} · {value}</span><CloseOutlined aria-hidden />
            </LocalActionButton>)}
          <LocalActionButton type="link" onResetFilter={clear}>全部清空</LocalActionButton>
        </div>}
        <DataTable<AuditLogRow> loadFailed={Boolean(error)} className="settings-summary-records audit-records" h5Summary={["action", summaryKey, "actor"]} h5DefaultOpen={row => row.id === resume?.rowId} scroll={{ x: 1100 }}
          retainResult={retainResult} columns={columns} rows={error ? [] : rows} loading={loading} page={page} pageSize={pageSize} total={error ? 0 : total} controlledPaging pagination={error ? false : undefined} emptyText={invalidDateRange ? "请选择有效的日期范围" : error ? "审计记录加载失败，请重新加载" : hasFilters ? <FilteredListEmpty
            subject="审计记录" clearLabel="清空审计筛选条件" onClear={clear} /> : "暂无审计记录"} onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}/>
      </ListPanelCard>
    </section>
  );
}
