import { auditObjectNames, auditObjectQuery, auditObjectSearchCodes, isSelectableAuditEntityType } from "./auditLabels";
import { AUDIT_CONFIG_ITEMS, ENTITY_TYPE_VALUES } from "./auditHelpers";
import { useCachedListScopes, useListDefaults } from "@/shared/lib/lists/listColumns";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { auditApi } from "../../shared/api/reports.api";
import type { AuditLogRow } from "../../shared/api/types/ops";
import { normalizeError } from "../../shared/api/client";
import { AUDIT_ACTION_LABEL, ENTITY_TYPE_LABEL } from "../../shared/lib/labels";
import { useOptionSet, useOptionSetWithHistory } from "@/shared/lib/options/optionSets";
import { useFormScopes } from "../config_center/field_configuration/form_fields/formScopes";
import { CONFIG_ENTITY_TYPE_LABEL, POOL_AUDIT_ENTITY_TYPES } from "../configCatalog";
import type { AuditNavigation } from "./useAuditNavigation";

export function useAuditQuery(resume: AuditNavigation["resume"]) {
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [page, setPage] = useState(resume?.page ?? 1);
  const { pageSize: configuredPageSize } = useListDefaults("AUDIT_LOG", 20);
  const [manualPageSize, setPageSize] = useState(resume?.pageSize);
  const pageSize = manualPageSize ?? configuredPageSize;
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const requestRef = useRecoverableQuery(true);
  const [configItem, setConfigItem] = useState(resume?.configItem ?? "");
  const [entityType, setEntityType] = useState(resume?.entityType ?? "");
  const [entityId, setEntityId] = useState(resume?.entityId ?? "");
  const [entityKeyword, setEntityKeyword] = useState("");
  const [entityIds, setEntityIds] = useState<string[]>([]);
  const [entityIdsLoading, setEntityIdsLoading] = useState(false);
  const [entityIdsError, setEntityIdsError] = useState<{ message: string; code?: string } | null>(null);
  const [entityIdsAttempt, setEntityIdsAttempt] = useState(0);
  const [action, setAction] = useState(resume?.action ?? "");
  const [actor, setActor] = useState(resume?.actor ?? "");
  const [fromDate, setFromDate] = useState(resume?.fromDate ?? "");
  const [toDate, setToDate] = useState(resume?.toDate ?? "");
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
  const filterKey = JSON.stringify([configItem, entityType, entityId, action, actor, fromDate, toDate]);
  const previousFilter = useRef(filterKey);
  useEffect(() => {
    if (previousFilter.current === filterKey) return;
    previousFilter.current = filterKey;
    setPage(1);
  }, [filterKey]);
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
  const display = new Map((useOptionSet("BUSINESS_OVERVIEW_REMINDERS") ?? []).map(({ value, label }) => [value, label]));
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
  return {
    rows, page, setPage, pageSize, setPageSize, total, loading, configItem, setConfigItem, entityType,
    setEntityType, entityId, setEntityId, setEntityKeyword, entityIds, setEntityIds, entityIdsLoading,
    entityIdsError, setEntityIdsAttempt, action, setAction, actor, setActor, fromDate, setFromDate,
    toDate, setToDate, actionOptions, objectNames, actorOptions, actorOptionsError,
    setActorOptionsAttempt, error, invalidDateRange, hasFilters, load, display, entityTypeLabel,
    entityNumberPlaceholder, entityTypeOptions
  };
}

export type AuditQuery = ReturnType<typeof useAuditQuery>;
