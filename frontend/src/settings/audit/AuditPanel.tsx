/** 审计查询：按对象、动作、操作人、时间追溯操作记录，数据范围由后端权限控制。 */
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { Button, Input } from "antd";
import dayjs from "dayjs";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useRef, useState } from "react";
import { auditApi } from "../../shared/api/reports.api";
import type { AuditLogRow } from "../../shared/api/types/ops";
import { normalizeError } from "../../shared/api/client";
import { AUDIT_ACTION_LABEL, ENTITY_TYPE_LABEL } from "../../shared/lib/labels";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { configurableLabel, useOptionSetWithHistory } from "../../shared/lib/optionSets";
import { useListViewColumns } from "../../shared/lib/listColumns";
import { CONFIG_CENTER_GROUP_ORDER, CONFIG_ENTITY_TYPE_LABEL, CONFIG_GROUP_LABEL, configItemLabel, POOL_AUDIT_ENTITY_TYPES, SETTINGS_ITEMS } from "../configCatalog";

const CONFIG_ITEM_OPTIONS = [
  ...[...CONFIG_CENTER_GROUP_ORDER, "ORG", "OPS", "GOV"].map((group) => ({
    label: CONFIG_GROUP_LABEL[group as keyof typeof CONFIG_GROUP_LABEL],
    options: SETTINGS_ITEMS.filter((item) => item.group === group && (item.entityTypes.length || item.optionSetCodes?.length || item.optionFieldScopes?.length))
      .map((item) => ({ value: item.key, label: item.label })),
  })).filter((group) => group.options.length),
  { label: "其他", options: [{ value: "__all_option_sets__", label: CONFIG_ENTITY_TYPE_LABEL.option_set }] },
];

const ENTITY_TYPE_VALUES = Object.keys({ ...ENTITY_TYPE_LABEL, ...CONFIG_ENTITY_TYPE_LABEL })
  .filter((value) => value !== "Seed" && value !== "Pool");
const STATUS_ACTION_FILTER_LABEL: Record<string, string> = {
  POOL_DISABLE: "启用或停用资金账户",
  GAME_TYPE_DISABLE: "启用或停用游戏类型",
  ORDER_TYPE_DISABLE: "启用或停用业务类型",
  GAME_TYPE_DEFAULT: "设置或取消默认游戏类型",
};
function actionFilterLabel(value: string): string {
  if (STATUS_ACTION_FILTER_LABEL[value]) return STATUS_ACTION_FILTER_LABEL[value];
  const label = configurableLabel("AUDIT_ACTION", value, AUDIT_ACTION_LABEL);
  if (label === "删除" && value === "ACCOUNT_DELETE") return "删除账号";
  if (label === "删除" && value === "ORDER_DELETE") return "删除订单";
  if (label === "取消" && value === "ORDER_CANCEL") return "取消订单";
  return label;
}

/**
 * 审计「处理」落点：跳到对应业务页，用页面内已有的正规操作处理。
 * 审计记录本身只读（BAS-05-03），此处只生成导航链接，绝不改数据。
 * 取消类操作在系统里没有反向回退（终态），唯一合规路径是重新建单入库，
 * 故文案用「重新入库」而非「撤销」，避免误解为回退历史。
 * 无明确业务落点的类型返回 null，显示为「—」。
 */
function recoveryTarget(row: AuditLogRow): { href: string; label: string } | null {
  const entityType = row.entity_type ?? "";
  const id = (row.entity_id ?? "").trim();
  if (!id) return null;
  if (["inventory_cancel", "sale_cancel"].includes(entityType)) {
    return { href: "/#/workbench", label: "重新入库" };
  }
  const orderNo = id.split("-")[0];
  if (["order", "order_event", "order_participant"].includes(entityType)) {
    return { href: `/#/business/ledger?keyword=${encodeURIComponent(orderNo)}`, label: "去处理" };
  }
  if (entityType === "account") {
    return { href: `/#/business/inventory?keyword=${encodeURIComponent(id)}`, label: "去处理" };
  }
  if (["cashflow", "transfer", "rebate_record"].includes(entityType)) {
    // 直达资金明细并预填订单号/流水号搜索，免去手动切 tab、找流水。
    return { href: `/#/funds?tab=cashflows&keyword=${encodeURIComponent(orderNo)}`, label: "去处理" };
  }
  // 后端资金账户审计写 "Pool"（类名），历史数据/选项另有小写 "pool"，两种都要能跳。
  if (entityType === "pool" || entityType === "Pool") {
    return { href: "/#/funds", label: "去处理" };
  }
  if (entityType === "deposit") {
    return { href: "/#/funds?tab=deposits", label: "去处理" };
  }
  if (entityType === "reconciliation") {
    return { href: "/#/funds?tab=reconciliations", label: "去处理" };
  }
  if (["customer", "counterparty", "lead"].includes(entityType)) {
    return { href: "/#/customers", label: "去处理" };
  }
  return null;
}

function auditActionLabel(row: AuditLogRow): string {
  const action = row.action ?? "";
  const after = row.after && typeof row.after === "object" ? row.after as Record<string, unknown> : {};
  if (action === "POOL_DISABLE") {
    if (after.status === "ACTIVE") return "启用资金账户";
    if (after.status === "DISABLED") return "停用资金账户";
    return "变更资金账户状态";
  }
  if (action === "GAME_TYPE_DISABLE" || action === "ORDER_TYPE_DISABLE") {
    const name = action === "GAME_TYPE_DISABLE" ? "游戏类型" : "业务类型";
    if (after.is_active === true) return `启用${name}`;
    if (after.is_active === false) return `停用${name}`;
    return `变更${name}状态`;
  }
  if (action === "GAME_TYPE_DEFAULT") {
    if (after.is_default === true) return "设置默认游戏类型";
    if (after.is_default === false) return "取消默认游戏类型";
    return "变更游戏类型默认状态";
  }
  return actionFilterLabel(action);
}
import { DataTable, DateField, ErrorBanner, Select } from "../../shared/ui";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import "./AuditPanel.css";

export function AuditPanel() {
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
  const [observedEntityTypes, setObservedEntityTypes] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate);
  const hasFilters = Boolean(configItem || entityType || entityId || action || actor || fromDate || toDate);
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
        entity_type: configItem === "__all_option_sets__" ? "option_set" : entityType === "pool" ? undefined : entityType || undefined,
        entity_types: selectedConfig?.entityTypes.join(",") || (entityType === "pool" ? POOL_AUDIT_ENTITY_TYPES.join(",") : undefined),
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
  useEffect(() => {
    let active = true;
    auditApi.entityTypes().then((types) => { if (active) setObservedEntityTypes(types); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const entityTypeLabels = useOptionSetWithHistory("ENTITY_TYPE");
  const entityTypeLabel = (value: string) => CONFIG_ENTITY_TYPE_LABEL[value] ?? ENTITY_TYPE_LABEL[value]
    ?? entityTypeLabels?.find((item) => item.value === value)?.label ?? value;
  const knownEntityTypes = new Set(ENTITY_TYPE_VALUES);
  const entityTypeOptions = [
    ...ENTITY_TYPE_VALUES,
    ...Array.from(new Set(observedEntityTypes))
      .filter((value) => value && value !== "Seed" && value !== "Pool" && !knownEntityTypes.has(value))
  ].map((value) => ({ value, label: entityTypeLabel(value) }));
  const { arrange: arrangeColumns } = useListViewColumns("AUDIT_LOG");
  const columns: ColumnsType<AuditLogRow> = [
    { title: "时间", dataIndex: "occurred_at", width: 120, render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "操作人", key: "actor", dataIndex: "actor_display_name", width: 84, render: operatorDisplayName },
    { title: "配置项", key: "config_item", width: 120, render: (_v, row) => configItemLabel(row.entity_type, row.entity_id, row.before, row.after) },
    { title: "动作", dataIndex: "action", width: 120, render: (_value, row) => auditActionLabel(row) },
    { title: "对象类型", dataIndex: "entity_type", width: 110, render: (v: string | null | undefined) => v ? entityTypeLabel(v) : "-" },
    { title: "对象编号", dataIndex: "entity_id", width: 128, ellipsis: true },
    {
      title: "原因",
      dataIndex: "reason",
      width: 126,
      ellipsis: true,
      render: (v: string | null) => v || "-",
    },
    {
      title: "处理",
      key: "recovery",
      width: 88,
      render: (_v, row) => {
        const target = recoveryTarget(row);
        return target
          ? <a href={target.href} title="跳转到业务页处理（审计记录只读）">{target.label}</a>
          : <span>—</span>;
      },
    },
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
        <DataTable<AuditLogRow> className="settings-summary-records audit-records" mobileSummary={["action", "occurred_at", "actor"]} scroll={{ x: 900 }}
          columns={arrangeColumns(columns)} rows={error ? [] : rows} loading={loading} page={page} pageSize={pageSize} total={error ? 0 : total} controlledPaging pagination={error ? false : undefined} emptyText={invalidDateRange ? "请选择有效的日期范围" : error ? "审计记录加载失败，请重新加载" : hasFilters ? <div>
            <div>没有符合条件的审计记录，请调整筛选条件</div>
            <Button type="link" onClick={() => { setConfigItem(""); setEntityType(""); setEntityId(""); setAction(""); setActor(""); setFromDate(""); setToDate(""); setPage(1); }}>清空审计筛选条件</Button>
          </div> : "暂无审计记录"} onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}/>
      </ListPanelCard>
    </section>
  );
}
