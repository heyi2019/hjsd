/** 审计查询：按对象、动作、操作人、时间追溯操作记录，数据范围由后端权限控制。 */
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { Input } from "antd";
import dayjs from "dayjs";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useRef, useState } from "react";
import { auditApi } from "../../shared/api/reports.api";
import type { AuditLogRow } from "../../shared/api/types/ops";
import { normalizeError } from "../../shared/api/client";
import { AUDIT_ACTION_LABEL, ENTITY_TYPE_LABEL } from "../../shared/lib/labels";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { configurableLabel } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { CONFIG_CENTER_GROUP_ORDER, CONFIG_ENTITY_TYPE_LABEL, CONFIG_GROUP_LABEL, configItemLabel, SETTINGS_ITEMS } from "../configCatalog";

const CONFIG_ITEM_OPTIONS = [
  ...[...CONFIG_CENTER_GROUP_ORDER, "ORG", "OPS", "GOV"].map((group) => ({
    label: CONFIG_GROUP_LABEL[group as keyof typeof CONFIG_GROUP_LABEL],
    options: SETTINGS_ITEMS.filter((item) => item.group === group && (item.entityTypes.length || item.optionSetCodes?.length || item.optionFieldScopes?.length))
      .map((item) => ({ value: item.key, label: item.label })),
  })).filter((group) => group.options.length),
  { label: "其他", options: [{ value: "__all_option_sets__", label: CONFIG_ENTITY_TYPE_LABEL.option_set }] },
];

/** 词典未加载时的回落值，与改造前硬编码一致。 */
const ENTITY_TYPE_FALLBACK = Object.entries(ENTITY_TYPE_LABEL).filter(([value]) => value !== "Seed").map(([value, label]) => ({ value, label }));
function actionFilterLabel(value: string): string {
  const label = configurableLabel("AUDIT_ACTION", value, AUDIT_ACTION_LABEL);
  if (label === "删除" && value === "ACCOUNT_DELETE") return "删除账号";
  if (label === "删除" && value === "ORDER_DELETE") return "删除订单";
  if (label === "取消" && value === "ORDER_CANCEL") return "取消订单";
  return label;
}
import { DataTable, DateField, ErrorBanner, Select } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import "./AuditPanel.css";

export function AuditPanel() {
  // 对象类型筛选直接用代码事实源（ENTITY_TYPE_LABEL 与审计实际写入的小写表名对齐）：
  // ENTITY_TYPE 词典已被历史数据污染（混入 OrderTypePool/Seed 等类名 28 值），不可作选项源。
  const entityTypeOptions = ENTITY_TYPE_FALLBACK;
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const requestRef = useRef(0);
  const [configItem, setConfigItem] = useState("");
  const [entityType, setEntityType] = useState("");
  const [entityId, setEntityId] = useState("");
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [actionOptions, setActionOptions] = useState<string[]>(Object.keys(AUDIT_ACTION_LABEL));
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate);
  const load = useCallback(async () => {
    const request = ++requestRef.current;
    if (invalidDateRange) {
      setLoading(false);
      setError({ message: "开始日期不能晚于结束日期" });
      return;
    }
    setLoading(true);
    try {
      const selectedConfig = SETTINGS_ITEMS.find((item) => item.key === configItem);
      const result = await auditApi.list({
        entity_type: configItem === "__all_option_sets__" ? "option_set" : entityType || undefined,
        entity_types: selectedConfig?.entityTypes.join(",") || undefined,
        option_set_codes: selectedConfig?.optionSetCodes?.join(",") || undefined,
        option_field_scopes: selectedConfig?.optionFieldScopes?.join(",") || undefined,
        entity_id: entityId || undefined,
        action: action || undefined,
        actor: actor || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (request !== requestRef.current) return;
      setRows(result.items);
      setTotal(result.total);
      setError(null);
    } catch (err) {
      if (request === requestRef.current) setError(normalizeError(err));
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [configItem, entityType, entityId, action, actor, fromDate, toDate, page, pageSize, invalidDateRange]);
  useEffect(() => { setPage(1); }, [configItem, entityType, entityId, action, actor, fromDate, toDate]);
  useEffect(() => { void load(); return () => { requestRef.current += 1; }; }, [load]);
  useEffect(() => {
    auditApi.actions().then(setActionOptions).catch(() => undefined);
  }, []);
  const { arrange: arrangeColumns } = useListViewColumns("AUDIT_LOG");
  const columns: ColumnsType<AuditLogRow> = [
    { title: "时间", dataIndex: "occurred_at", render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "操作人", key: "actor", dataIndex: "actor_display_name", render: operatorDisplayName },
    { title: "配置项", key: "config_item", render: (_v, row) => configItemLabel(row.entity_type, row.entity_id, row.before, row.after) },
    { title: "动作", dataIndex: "action", render: (v: string) => configurableLabel("AUDIT_ACTION", v, AUDIT_ACTION_LABEL) },
    { title: "对象类型", dataIndex: "entity_type", render: (v: string) => {
      // 词典优先 → 配置类型翻译（Pool/GameTypeOption 等类名写点）→ 原值兜底
      const dictLabel = configurableLabel("ENTITY_TYPE", v, ENTITY_TYPE_LABEL);
      if (dictLabel !== v) return dictLabel;
      return CONFIG_ENTITY_TYPE_LABEL[v] ?? v;
    }},
    { title: "对象编号", dataIndex: "entity_id"},
    { title: "原因", dataIndex: "reason", render: (v: string | null) => v || "-" },
  ];
  return (
    <section className="ui-stack">
      <ErrorBanner error={error} onRetry={invalidDateRange ? undefined : () => void load()} retrying={loading} />
      <ListPanelCard title="审计记录" filterLayout="flex" filterClassName="audit-filter-bar"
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
              if (value) setEntityType("");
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
              setEntityType(value ?? "");
              if (value) setConfigItem("");
            }}
            options={entityTypeOptions}
          />
          <label className="audit-filter-field">对象编号<Input className="audit-filter-input" placeholder="对象编号" value={entityId} onChange={(event) => setEntityId(event.target.value)} onPressEnter={() => void load()} /></label>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label="审计动作"
            placeholder="动作"
            className="audit-filter-select audit-action-select"
            value={action || undefined}
            onChange={(value) => setAction(value ?? "")}
            options={(actionOptions.length > 0 ? actionOptions : Object.keys(AUDIT_ACTION_LABEL))
              .map((value) => ({ value, label: actionFilterLabel(value) }))}
          />
          <label className="audit-filter-field">操作人<Input className="audit-filter-input" placeholder="操作人" value={actor} onChange={(event) => setActor(event.target.value)} onPressEnter={() => void load()} /></label>
          <DateField
            className="audit-filter-date"
            aria-label="审计开始日期"
            placeholder="开始日期"
            value={fromDate ? dayjs(fromDate) : null}
            onChange={(value) => setFromDate(value?.format("YYYY-MM-DD") ?? "")}
          />
          <DateField
            className="audit-filter-date"
            aria-label="审计结束日期"
            placeholder="结束日期"
            value={toDate ? dayjs(toDate) : null}
            onChange={(value) => setToDate(value?.format("YYYY-MM-DD") ?? "")}
          />
        </>}>
        <DataTable<AuditLogRow> className="settings-summary-records" mobileSummary={["action", "occurred_at", "actor"]}
          columns={arrangeColumns(columns)} rows={error ? [] : rows} loading={loading} page={page} pageSize={pageSize} total={error ? 0 : total} controlledPaging pagination={error ? false : undefined} emptyText={invalidDateRange ? "请选择有效的日期范围" : error ? "审计记录加载失败，请重新加载" : "暂无审计记录"} onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}/>
      </ListPanelCard>
    </section>
  );
}
