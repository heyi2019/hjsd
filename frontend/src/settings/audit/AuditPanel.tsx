import { Popover, Typography } from "antd";
import {
  auditFundFields, auditActorName, auditActorOption, auditConfigName, auditObjectName, auditObjectNames,
  auditObjectQuery, auditObjectSearchCodes, auditReason, isActiveAuditAction, isActiveAuditEntityType, isSelectableAuditEntityType,
} from "./auditLabels";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useCachedListScopes, useListDefaults, useListViewColumns } from "@/shared/lib/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
/** 审计查询：按对象、动作、操作人、时间追溯操作记录，数据范围由后端权限控制。 */
import { operatorDisplayName } from "../../shared/lib/operatorDisplay";
import { FilteredListEmpty } from "@/shared/ui/FilteredListEmpty";
import dayjs from "dayjs";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useState } from "react";
import { auditApi } from "../../shared/api/reports.api";
import type { AuditLogRow } from "../../shared/api/types/ops";
import { normalizeError } from "../../shared/api/client";
import { AUDIT_ACTION_LABEL, ENTITY_TYPE_LABEL } from "../../shared/lib/labels";
import { formatDateTimeMinute } from "../../shared/lib/format";
import { configurableLabel, useOptionSet, useOptionSetWithHistory } from "../../shared/lib/optionSets";
import { useFormScopes } from "../config_center/field_configuration/form_fields/formScopes";
import { CONFIG_CENTER_GROUP_ORDER, CONFIG_ENTITY_TYPE_LABEL, CONFIG_GROUP_LABEL, configItemLabel, POOL_AUDIT_ENTITY_TYPES, SETTINGS_ITEMS } from "../configCatalog";

// 旧对象仍用于历史行归类，筛选菜单和查询只使用在用的配置关联。
const AUDIT_CONFIG_ITEMS = SETTINGS_ITEMS.map((item) => ({
  ...item, entityTypes: item.entityTypes.filter(isActiveAuditEntityType),
})).filter((item) => item.entityTypes.length || item.optionSetCodes?.length || item.optionFieldScopes?.length);

const CONFIG_ITEM_OPTIONS = [
  ...[...CONFIG_CENTER_GROUP_ORDER, "ORG", "OPS", "GOV"].map((group) => ({
    label: CONFIG_GROUP_LABEL[group as keyof typeof CONFIG_GROUP_LABEL],
    options: AUDIT_CONFIG_ITEMS.filter((item) => item.group === group)
      .map((item) => ({ value: item.key, label: auditConfigName(item.label) })),
  })).filter((group) => group.options.length),
  { label: "其他", options: [{ value: "__all_option_sets__", label: CONFIG_ENTITY_TYPE_LABEL.option_set }] },
];

const ENTITY_TYPE_VALUES = Object.keys({ ...ENTITY_TYPE_LABEL, ...CONFIG_ENTITY_TYPE_LABEL });
const STATUS_ACTION_FILTER_LABEL: Record<string, string> = {
  POOL_DISABLE: "启用或停用资金账户",
  GAME_TYPE_DISABLE: "启用或停用游戏类型",
  ORDER_TYPE_DISABLE: "启用或停用业务类型",
  GAME_TYPE_DEFAULT: "设置或取消默认游戏类型",
};
function actionFilterLabel(value: string): string {
  const code = value.toUpperCase();
  if (STATUS_ACTION_FILTER_LABEL[code]) return STATUS_ACTION_FILTER_LABEL[code];
  const configured = configurableLabel("AUDIT_ACTION", value, AUDIT_ACTION_LABEL);
  // 历史词典里有把编码原样当作名称的条目。
  const label = configured === value ? AUDIT_ACTION_LABEL[code] ?? value : configured;
  if (label === "删除" && code === "ACCOUNT_DELETE") return "删除账号";
  if (label === "删除" && code === "ORDER_DELETE") return "删除订单";
  if (label === "取消" && code === "ORDER_CANCEL") return "取消订单";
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
  const action = row.action?.toUpperCase() ?? "";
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
  return actionFilterLabel(row.action ?? "");
}
import { DataTable, ErrorBanner, Select } from "../../shared/ui";
import { BusinessPeriodPicker } from "../../shared/ui/BusinessPeriodPicker";
import { ListPanelCard } from "../../shared/ui/ListPanelCard";
import "./AuditPanel.css";

export function AuditPanel() {
  const mobile = useH5Viewport();
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [page, setPage] = useState(1);
  const { pageSize, setPageSize } = useListDefaults("AUDIT_LOG", 20);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const requestRef = useRecoverableQuery(true);
  const [configItem, setConfigItem] = useState("");
  const [entityType, setEntityType] = useState("");
  const [entityId, setEntityId] = useState("");
  const [entityKeyword, setEntityKeyword] = useState("");
  const [entityIds, setEntityIds] = useState<string[]>([]);
  const [entityIdsLoading, setEntityIdsLoading] = useState(false);
  const [entityIdsError, setEntityIdsError] = useState<{ message: string; code?: string } | null>(null);
  const [entityIdsAttempt, setEntityIdsAttempt] = useState(0);
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [actionOptions, setActionOptions] = useState<string[]>(Object.keys(AUDIT_ACTION_LABEL));
  const [observedEntityTypes, setObservedEntityTypes] = useState<string[]>([]);
  const lists = useCachedListScopes();
  const { scopes: forms } = useFormScopes(entityType.startsWith("order_form_") || rows.some(row => row.entity_type?.startsWith("order_form_")));
  const objectNames = useMemo(() => auditObjectNames(forms, lists), [forms, lists]);
  const [actorOptions, setActorOptions] = useState<Array<{ username: string; display_name: string }>>([]);
  const [actorOptionsError, setActorOptionsError] = useState<{ message: string; code?: string } | null>(null);
  const [actorOptionsAttempt, setActorOptionsAttempt] = useState(0);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate);
  const hasFilters = Boolean(configItem || entityType || entityId || action || actor || fromDate || toDate);
  const load = useCallback(async () => {
    const request = requestRef.start();
    if (invalidDateRange) {
      setLoading(false);
      setError({ message: "开始日期不能晚于结束日期" });
      return;
    }
    setLoading(true);
    try {
      const selectedConfig = AUDIT_CONFIG_ITEMS.find((item) => item.key === configItem);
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
      if (!requestRef.isCurrent(request)) return;
      setRows(result.items);
      setTotal(result.total);
      setError(null);
    } catch (err) {
      requestRef.onFailure(request, err, load);
      if (requestRef.isCurrent(request)) setError(normalizeError(err));
    } finally {
      if (requestRef.isCurrent(request)) setLoading(false);
    }
  }, [configItem, entityType, entityId, action, actor, fromDate, toDate, page, pageSize, invalidDateRange]);
  useEffect(() => { setPage(1); }, [configItem, entityType, entityId, action, actor, fromDate, toDate]);
  useEffect(() => { void load(); return () => { requestRef.invalidate(); }; }, [load]);
  useEffect(() => {
    auditApi.actions().then(setActionOptions).catch(() => undefined);
  }, []);
  useEffect(() => {
    let active = true;
    auditApi.entityTypes().then((types) => { if (active) setObservedEntityTypes(types); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    const loadActors = async () => {
      try {
        const values = await auditApi.actors();
        if (!Array.isArray(values)) throw new Error("操作人列表数据不完整");
        if (active) { setActorOptions(values); setActorOptionsError(null); }
      } catch (cause) { if (active) setActorOptionsError(normalizeError(cause)); }
    };
    void loadActors();
    return () => { active = false; };
  }, [actorOptionsAttempt]);
  useEffect(() => {
    let active = true;
    setEntityIds([]);
    setEntityIdsError(null);
    if (!entityType) { setEntityIdsLoading(false); return () => { active = false; }; }
    setEntityIdsLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const prefix = entityTypeLabel(entityType) + " #";
        const keyword = entityKeyword.startsWith(prefix) ? entityKeyword.slice(prefix.length) : entityKeyword;
        const query = auditObjectQuery(entityType, keyword.trim());
        const codes = new Set(auditObjectSearchCodes(objectNames, entityType, query));
        const keywords = [...new Set([query, ...codes])];
        const ids = new Set<string>();
        // 主查询在前，别名结果按原顺序合并；切换搜索后不再启动下一批。
        const batchSize = 4;
        for (let start = 0; start < keywords.length; start += batchSize) {
          const results = await Promise.all(keywords.slice(start, start + batchSize).map(
            keyword => auditApi.entityIds(entityType, keyword),
          ));
          if (!active) return;
          results.forEach((values, index) => {
            if (!Array.isArray(values)) throw new Error("对象编号列表数据不完整");
            for (const id of values) if (start + index === 0 || codes.has(id)) ids.add(id);
          });
        }
        if (active) setEntityIds([...ids]);
      } catch (cause) { if (active) setEntityIdsError(normalizeError(cause)); }
      finally { if (active) setEntityIdsLoading(false); }
    }, entityKeyword ? 200 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [entityType, entityKeyword, entityIdsAttempt, objectNames]);
  const display = new Map(useOptionSet("BUSINESS_OVERVIEW_REMINDERS")?.map(({ value, label }) => [value, label]));
  const withCode = (key: string, label: string, code?: string | null) =>
    display.get(key) === "1" && code && code !== label ? `${label}（${code}）` : label;
  const entityTypeLabels = useOptionSetWithHistory("ENTITY_TYPE");
  const dynamicLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const item of entityTypeLabels ?? []) if (!labels.has(item.value)) labels.set(item.value, item.label);
    return labels;
  }, [entityTypeLabels]);
  const entityTypeLabel = (value: string) => CONFIG_ENTITY_TYPE_LABEL[value] ?? ENTITY_TYPE_LABEL[value]
    ?? dynamicLabels.get(value) ?? value;
  const entityNumberPlaceholder = entityType === "order" ? "输入订单号"
    : entityType === "customer" ? "输入客户编号"
    : entityType === "cashflow" ? "输入流水号"
    : entityType === "wechat_collector_authorization" ? "输入用户编号"
    : entityType === "wechat_conversation" ? "输入会话编号"
    : entityType ? `输入${entityTypeLabel(entityType)}编号` : "请先选择对象类型";
  const entityTypeOptions = Array.from(new Set([...ENTITY_TYPE_VALUES, ...observedEntityTypes]))
    .filter(isSelectableAuditEntityType)
    .map((value) => ({ value, label: entityTypeLabel(value) }));
  const { arrange: arrangeColumns, isVisible } = useListViewColumns("AUDIT_LOG");
  // 未展示时间时，用仍可见的对象区分同一操作人的连续记录。
  const summaryKey = isVisible("occurred_at") ? "occurred_at" : isVisible("entity_id") ? "entity_id" : "entity_type";
  const columns: ColumnsType<AuditLogRow> = [
    { title: "时间", dataIndex: "occurred_at",
      shouldCellUpdate: (row, previous) => row.occurred_at !== previous.occurred_at, width: 120, render: (v: string | null | undefined) => formatDateTimeMinute(v) },
    { title: "操作人", key: "actor", dataIndex: "actor_display_name", width: 84, render: (name) => auditActorName(operatorDisplayName(name)) },
    { title: "配置项", key: "config_item", width: 120, render: (_v, row) => auditConfigName(configItemLabel(row.entity_type, row.entity_id, row.before, row.after)) },
    { title: "动作", dataIndex: "action", width: 180, className: "audit-nowrap", ellipsis: true, render: (_value, row) => <span className="audit-action" data-action={row.action}>{withCode("audit_action_code", auditActionLabel(row), row.action)}</span> },
    { title: "对象类型", dataIndex: "entity_type", width: 180, className: "audit-nowrap", ellipsis: true, render: (v: string | null | undefined) => v ? withCode("audit_entity_code", entityTypeLabel(v), v) : "-" },
    { title: "对象编号", dataIndex: "entity_id", width: 180,
      render: (_, row) => {
        const type = row.entity_type ?? "";
        const id = row.entity_id ?? "";
        const name = auditObjectName(objectNames, type, id, entityTypeLabel(type) || "对象", row.after, row.before);
        if (!id || name === id || name.endsWith(` #${id}`)) return name;
        return <Popover trigger="click" title="完整对象编号" content={
          <Typography.Text className="audit-object-number" copyable={{ text: id, tooltips: ["复制编号", "已复制"] }}>{id}</Typography.Text>
        }>
          <button type="button" className="audit-object-link" aria-label={`查看完整编号 ${name}`}
            onClick={(event) => event.stopPropagation()}>{name}</button>
        </Popover>;
      },
    },
    {
      title: "原因",
      dataIndex: "reason",
      width: 126,
      ellipsis: true,
      render: (v: string | null, row) => {
        const fields = auditFundFields(row.before, row.after);
        if (fields.length) return <Popover trigger="click" placement="top" title="资金变动"
          content={<div className="audit-fund-details">
            {fields.map(field => <div key={field.key}>{field.label}　{field.value}</div>)}
            {v && <div>{auditReason(v)}</div>}
          </div>}>
          <button type="button" className="audit-object-link" onClick={event => event.stopPropagation()}>资金明细{v ? " · " + auditReason(v) : ""}</button>
        </Popover>;
        const refund = (row.after as { refund_amount?: string } | null)?.refund_amount;
        if (["INSTALLMENT_PAYMENT", "DEPOSIT_CREATE", "DEPOSIT_RELEASE", "DEPOSIT_LOSS"].includes(row.action ?? "")
          || (row.action === "INSTALLMENT_CANCEL" && Number(refund) > 0)) {
          const hint = "历史审计未记录关联流水和账户";
          return <Popover trigger="click" content={<div>{hint}{v && <div>{auditReason(v)}</div>}</div>}>
            <button type="button" className="audit-object-link" onClick={event => event.stopPropagation()}>历史关联缺失{v ? " · " + auditReason(v) : ""}</button>
          </Popover>;
        }
        const count = (row.after as { count?: unknown } | null)?.count;
        return display.get("audit_auto_count") === "1" && row.action === "REMINDER_AUTO_READ" && typeof count === "number"
          ? `自动已读 ${count} 条 · ${auditReason(v)}` : auditReason(v);
      },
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
  const dateFilter = <BusinessPeriodPicker
    className="audit-filter-date"
    label="审计日期范围"
    value={fromDate && toDate ? [dayjs(fromDate), dayjs(toDate)] : null}
    onChange={(value) => { setFromDate(value?.[0].format("YYYY-MM-DD") ?? ""); setToDate(value?.[1].format("YYYY-MM-DD") ?? ""); }}
  />;
  return (
    <section className="ui-stack">
      <ErrorBanner error={error} onRetry={invalidDateRange ? undefined : () => void load()} retrying={loading} />
      <ErrorBanner error={actorOptionsError} onRetry={() => setActorOptionsAttempt((value) => value + 1)} />
      <ErrorBanner error={entityIdsError} onRetry={() => setEntityIdsAttempt((value) => value + 1)} />
      <ListPanelCard desktopLayout="summary" title={display.get("audit_title") || "审计记录"} className="audit-panel" filterLayout="flex" filterClassName="audit-filter-bar" primaryControl={!mobile && dateFilter}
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
        <DataTable<AuditLogRow> loadFailed={Boolean(error)} className="settings-summary-records audit-records" h5Summary={["action", summaryKey, "actor"]} scroll={{ x: 1100 }}
          columns={arrangeColumns(columns)} rows={error ? [] : rows} loading={loading} page={page} pageSize={pageSize} total={error ? 0 : total} controlledPaging pagination={error ? false : undefined} emptyText={invalidDateRange ? "请选择有效的日期范围" : error ? "审计记录加载失败，请重新加载" : hasFilters ? <FilteredListEmpty
            subject="审计记录" clearLabel="清空审计筛选条件" onClear={() => { setConfigItem(""); setEntityType(""); setEntityId(""); setEntityKeyword(""); setAction(""); setActor(""); setFromDate(""); setToDate(""); setPage(1); }} /> : "暂无审计记录"} onPageChange={(nextPage, nextSize) => { setPage(nextPage); setPageSize(nextSize); }}/>
      </ListPanelCard>
    </section>
  );
}
