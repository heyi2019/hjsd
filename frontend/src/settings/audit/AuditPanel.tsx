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
    rows, page, setPage, pageSize, setPageSize, total, loading, configItem, setConfigItem, entityType,
    setEntityType, entityId, setEntityId, setEntityKeyword, entityIds, setEntityIds, entityIdsLoading,
    entityIdsError, setEntityIdsAttempt, action, setAction, actor, setActor, fromDate, setFromDate,
    toDate, setToDate, actionOptions, objectNames, actorOptions, actorOptionsError,
    setActorOptionsAttempt, error, invalidDateRange, hasFilters, load, display, entityTypeLabel,
    entityNumberPlaceholder, entityTypeOptions
  } = query;
  const dateFilter = <BusinessPeriodPicker
    className="audit-filter-date"
    label="审计日期范围"
    value={fromDate && toDate ? [dayjs(fromDate), dayjs(toDate)] : null}
    onChange={(value) => { setFromDate(value?.[0].format("YYYY-MM-DD") ?? ""); setToDate(value?.[1].format("YYYY-MM-DD") ?? ""); }}
  />;
  return (
    <section className={mobile ? "ui-stack h5-audit-timeline" : "ui-stack"}>
      <ErrorBanner error={error} onRetry={invalidDateRange ? undefined : () => void load()} retrying={loading} />
      <ErrorBanner error={actorOptionsError} onRetry={() => setActorOptionsAttempt((value) => value + 1)} />
      <ErrorBanner error={entityIdsError} onRetry={() => setEntityIdsAttempt((value) => value + 1)} />
      <ListPanelCard desktopLayout="summary" title={display.get("audit_title") || "审计记录"} className="audit-panel" filterLayout="flex" filterClassName="audit-filter-bar"
        h5ToolbarAboveTitle primaryControl={mobile ? day && <H5AuditDay date={day} /> : dateFilter}
        activeFilterCount={[configItem, entityType, entityId, action, actor, fromDate, toDate].filter(Boolean).length}
        filters={<>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="审计配置项"
            placeholder="配置项"
            className="audit-filter-select audit-config-item-select"
            value={configItem || undefined}
            onChange={(value) => {
              setConfigItem(value ?? "");
              if (value) { setEntityType(""); setEntityId(""); setEntityKeyword(""); }
            }}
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
            onChange={(value) => {
              if ((value ?? "") !== entityType) { setEntityId(""); setEntityKeyword(""); setEntityIds([]); }
              setEntityType(value ?? "");
              if (value) setConfigItem("");
            }}
            options={entityTypeOptions}
          />
          <Select allowClear showSearch filterOption={false} aria-label="对象编号" className="audit-filter-select audit-entity-id-select"
            placeholder={entityNumberPlaceholder} disabled={!entityType} loading={entityIdsLoading} value={entityId || undefined}
            onSearch={setEntityKeyword} onChange={(value) => { setEntityId(value ?? ""); setEntityKeyword(""); }}
            options={entityIds.map((value) => ({ value, label: auditObjectName(objectNames, entityType, value, entityTypeLabel(entityType)) }))} notFoundContent={entityIdsLoading ? "加载中" : "没有匹配的编号"} />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="审计动作"
            placeholder="动作"
            className="audit-filter-select audit-action-select"
            value={action || undefined}
            onChange={(value) => setAction(value ?? "")}
            options={actionOptions
              .filter(isActiveAuditAction)
              .map((value) => ({ value, label: actionFilterLabel(value) }))}
          />
          <Select allowClear showSearch optionFilterProp="label" aria-label="操作人" placeholder="操作人"
            className="audit-filter-select audit-actor-select" value={actor || undefined} onChange={(value) => setActor(value ?? "")}
            options={actorOptions.map(({ username, display_name }) => ({ value: username, label: auditActorOption(username, display_name) }))} />
          {mobile && dateFilter}
        </>}>
        <DataTable<AuditLogRow> loadFailed={Boolean(error)} className="settings-summary-records audit-records" h5Summary={["action", summaryKey, "actor"]} h5DefaultOpen={row => row.id === resume?.rowId} scroll={{ x: 1100 }}
          columns={columns} rows={error ? [] : rows} loading={loading} page={page} pageSize={pageSize} total={error ? 0 : total} controlledPaging pagination={error ? false : undefined} emptyText={invalidDateRange ? "请选择有效的日期范围" : error ? "审计记录加载失败，请重新加载" : hasFilters ? <FilteredListEmpty
            subject="审计记录" clearLabel="清空审计筛选条件" onClear={() => { setConfigItem(""); setEntityType(""); setEntityId(""); setEntityKeyword(""); setAction(""); setActor(""); setFromDate(""); setToDate(""); setPage(1); }} /> : "暂无审计记录"} onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}/>
      </ListPanelCard>
    </section>
  );
}
