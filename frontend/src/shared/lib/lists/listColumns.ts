import { createChangeListeners } from "@/shared/state/changeListeners";
import { subscribeReferenceDataChanged } from "@/shared/state/referenceDataEvents";
/** 列表列显示配置（前端读取侧）：
 *  从后端拿「哪些列显示 + 什么顺序 + 固定态」，按配置过滤/排序/覆盖任意 ColumnsType。
 *
 *  设计要点：
 *  - 配置是**服务端单一事实源**（设置页可配、多人共享、有审计），前端不写本地副本；
 *  - 拉取失败或无配置时**全部显示且保持代码顺序**——宁可多显示，不可白屏；
 *  - 未在配置里出现的列（后端新增、前端先上线）视为可见并排在末尾，
 *    避免「新列因为没人配置而永远看不见」；
 *  - 设置页保存后通过订阅即时刷新已挂载的列表，不需要重新进入页面。
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { listColumnsApi } from "@/shared/api/orders-api/list-columns";
import type { ColumnMark, ListScopeConfig } from "@/shared/api/types/forms";

const scopeCache = new Map<string, ListScopeConfig>();
const scopeRevisions = new Map<string, number>();
const { subscribe, notify: emit } = createChangeListeners();
let scopeSnapshot: readonly ListScopeConfig[] = [];

function publishScopes() {
  scopeSnapshot = Array.from(scopeCache.values());
  emit();
}

/** 复用表格加载的作用域及列名，不额外请求列表配置。 */
export function useCachedListScopes() {
  return useSyncExternalStore(subscribe, () => scopeSnapshot);
}

let inflight: Promise<void> | null = null;
let revision = 0;
let fieldRevision = 0;
let loadFailed = false;

export function useListConfigStatus() {
  const failed = useSyncExternalStore(subscribe, () => loadFailed, () => false);
  return { failed, retry: fetchAll };
}

let defaultsSettled = false;

let pendingScope: string | undefined;
const settledScopes = new Set<string>();

function fetchAll() {
  return fetchConfigs();
}

const singleScopes = new Set([
  "LEDGER", "CUSTOMER", "INVENTORY", "COUNTERPARTY", "LEAD",
  "INSTALLMENT", "PAYROLL", "RPT_COMMISSION",
  "FUND_POOLS", "CASHFLOW", "STUDIO_CASHFLOW", "STUDIO_COMPARISON", "DEPOSITS", "RECONCILIATIONS", "PROOF_CHECKS",
]);

function fetchConfigs(scope?: string): Promise<void> {
  const singleScope = scope && singleScopes.has(scope) ? scope : undefined;
  if (inflight) {
    // 全量可满足任意列表。不同列表同时进入时，前一项完成后再按实际范围取数。
    if (pendingScope && pendingScope !== singleScope) return inflight.then(() => fetchConfigs(scope));
    return inflight;
  }
  pendingScope = singleScope;
  const startedAt = revision;
  const fieldsAtStart = fieldRevision;
  // 用 Promise.resolve 包一层：接口缺失（测试里整体 mock 掉 catalog）或同步抛错时
  // 也只会走到 catch，不会把异常抛进渲染流程把列表打白。
  inflight = Promise.resolve()
    .then(() => singleScope ? listColumnsApi?.all?.(singleScope) : listColumnsApi?.all?.())
    .then((scopes) => {
      if (fieldsAtStart !== fieldRevision) return;
      loadFailed = false;
      const received = new Set((scopes ?? []).map((scope) => scope.code));
      for (const code of scopeCache.keys()) {
        if (!singleScope && !received.has(code) && (scopeRevisions.get(code) ?? 0) <= startedAt) {
          scopeCache.delete(code);
          scopeRevisions.delete(code);
        }
      }
      for (const scope of scopes ?? []) {
        if ((scopeRevisions.get(scope.code) ?? 0) <= startedAt) scopeCache.set(scope.code, scope);
      }
    })
    .catch(() => {
      loadFailed = true;
      // 接口不可用时保留上次缓存（若有），列表按原样渲染
    })
    .finally(() => {
      inflight = null;
      if (fieldsAtStart !== fieldRevision) return fetchAll();
      if (singleScope) settledScopes.add(singleScope);
      else defaultsSettled = true;
      publishScopes();
    });
  return inflight;
}

// 自定义列的名称映射随表单选项变化。忽略更早的读取，并合并同一请求期间的多次修改。
const stopFieldRefresh = subscribeReferenceDataChanged("formFields", origin => {
  if (origin === "refresh" || (!inflight && !scopeSnapshot.some(scope => scope.columns.some(column => column.custom)))) return;
  fieldRevision++;
  void fetchAll();
});
if (import.meta.hot) import.meta.hot.dispose(stopFieldRefresh);

/** 保存接口返回完整配置，可直接同步页面；较早发出的全量读取不得覆盖它。 */
export function updateListColumnScope(scope: ListScopeConfig): void {
  scopeRevisions.set(scope.code, ++revision);
  scopeCache.set(scope.code, scope);
  publishScopes();
}

type ListColumnIdentity = { key?: unknown; dataIndex?: unknown };

/** 取列的稳定标识：优先 key，其次字符串 dataIndex，其次路径式 dataIndex。 */
export function columnKey(column: ListColumnIdentity): string {
  if (column.key !== undefined && column.key !== null && column.key !== "") return String(column.key);
  const index = column.dataIndex;
  if (typeof index === "string") return index;
  if (Array.isArray(index)) return index.join(".");
  return "";
}

export function visibleColumnKeys(columns: readonly (ListColumnIdentity & { hidden?: boolean })[]) {
  return new Set(columns.filter((column) => !column.hidden).map(columnKey));
}

export interface ListViewColumns {
  columns?: ListScopeConfig["columns"];
  view?: ListScopeConfig["view"];
  /** 配置是否已加载（未加载时按原样渲染，避免闪烁） */
  ready: boolean;
  /** 该列当前是否显示（未知列视为显示） */
  isVisible: (key: string) => boolean;
  /** 按配置过滤 + 排序；无配置时原样返回 */
  arrange: <T extends { key?: unknown; dataIndex?: unknown }>(columns: T[]) => T[];
}

function useScopeConfig(scope: string, enabled: boolean) {
  const config = useSyncExternalStore(subscribe, () => scopeCache.get(scope));
  useEffect(() => {
    if (enabled && !scopeCache.has(scope)) void fetchConfigs(scope);
  }, [scope, enabled]);

  return config;
}

export function useListViewColumns(scope: string, enabled = true): ListViewColumns {
  const cached = useScopeConfig(scope, enabled);
  const config = enabled ? cached : undefined;
  // 配置变更时才重建索引。业务列及其渲染回调仍使用本次传入的值。
  return useMemo<ListViewColumns>(() => {
    const index = config && indexColumns(config);
    return {
      columns: config?.columns,
      view: config?.view,
      ready: Boolean(config),
      isVisible: (key) => index?.visible.get(key) ?? true,
      arrange: (columns) => config && index ? arrangeColumns(columns, config, index) : columns,
    };
  }, [config]);
}

/** 导航意图预取使用与实际列表一致的后台默认条数和排序。 */
export async function readListDefaults(scope: string, fallbackSize = 10) {
  if (!scopeCache.has(scope)) await fetchConfigs(scope);
  return cachedListDefaults(scope, fallbackSize);
}

/** 只取当前已加载的配置，与页面首次渲染使用相同的回退值。 */
export function cachedListDefaults(scope: string, fallbackSize: number) {
  return resolveListDefaults(scopeCache.get(scope)?.view, fallbackSize);
}

export function resolveListDefaults(view: ListViewColumns["view"], fallbackSize: number) {
  return { pageSize: view?.page_size ?? fallbackSize, sortDesc: view?.sort_desc ?? true };
}

/** 个人在本次页面内的选择优先于异步返回的列表默认值。 */
export function useListDefaults(scope: string, fallbackSize = 10, enabled = true) {
  const ready = useSyncExternalStore(subscribe, () => scopeCache.has(scope) || defaultsSettled || settledScopes.has(scope));
  // 隐藏页不触发读取，保留已有分页与排序，避免切回时先按默认值请求。
  const view = useScopeConfig(scope, enabled)?.view;
  const [size, setPageSize] = useState<number>();
  const [desc, setSortDesc] = useState<boolean>();
  const defaults = resolveListDefaults(view, fallbackSize);
  return { ready, pageSize: size ?? defaults.pageSize, setPageSize,
    sortDesc: desc ?? defaults.sortDesc, setSortDesc };
}

function matchesMark(value: unknown, mark: ColumnMark) {
  if (value == null || typeof value === "object") return false;
  const text = String(value).trim();
  if (!text) return false;
  if (mark.op === "eq") return text === mark.value;
  if (mark.op === "contains") return text.includes(mark.value);
  if (!Number.isFinite(Number(text)) || !Number.isFinite(Number(mark.value))) return false;
  return mark.op === "gt" ? Number(text) > Number(mark.value) : Number(text) < Number(mark.value);
}

function markedCell(column: { dataIndex?: unknown }, key: string, mark: ColumnMark) {
  const previous = (column as { onCell?: (row: unknown, index?: number) => { className?: string } }).onCell;
  return (row: unknown, index?: number) => {
    const props = previous?.(row, index) ?? {};
    const field = typeof column.dataIndex === "string" ? column.dataIndex : key;
    const value = key.startsWith("extra:") ? readCustomValue(row, key.slice(6)) : (row as Record<string, unknown>)[field];
    return matchesMark(value, mark) ? { ...props, className: [props.className, `ui-list-mark-${mark.color}`].filter(Boolean).join(" ") } : props;
  };
}

/** 自定义列取值：优先 form_extra，其次 extra_values，最后回落行对象自身键。
 *
 *  各列表后端 Out 的扩展字段键名不统一（LEDGER/INVENTORY/CUSTOMER 是 extra_values，
 *  INSTALLMENT/REBATE/CASHFLOW 是 form_extra），故两处都查；恒空注入的列表会自然显示 "-"。
 */
export function readCustomValue(row: unknown, sourceKey: string): unknown {
  if (!row || typeof row !== "object") return undefined;
  const record = row as Record<string, unknown>;
  for (const containerKey of ["form_extra", "extra_values"] as const) {
    const container = record[containerKey];
    if (container && typeof container === "object" && !Array.isArray(container)) {
      const value = (container as Record<string, unknown>)[sourceKey];
      if (value !== undefined) return value;
    }
  }
  return record[sourceKey];
}

/** 自定义列单元格格式化：选项码翻中文、多选顿号连接、布尔转是/否、空值显示 "-"。 */
export function formatCustomValue(
  value: unknown,
  valueLabels?: Record<string, string> | null,
): string {
  if (value === null || value === undefined || value === "") return "-";
  if (Array.isArray(value)) {
    if (!value.length) return "-";
    return value.map((item) => valueLabels?.[String(item)] ?? String(item)).join("、");
  }
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "object") return JSON.stringify(value);
  const text = String(value);
  return valueLabels?.[text] ?? text;
}

/** 由配置生成自定义列定义：无 dataIndex，用 render 从行扩展字段取值。
 *
 *  生成的列 key 与后端 column_key 一致，因此后续过滤/排序/固定覆盖全部照常生效；
 *  各列表页无需改动一行代码，只要调用了 arrange() 就会自动带上自定义列。
 */
function buildCustomColumns<T extends { key?: unknown; dataIndex?: unknown }>(
  config: ListScopeConfig,
): T[] {
  return config.columns
    .filter((column) => column.custom && column.source_key)
    .map((column) => {
      // 自定义列从配置生成，无法从已有列继承泛型 T 的字段。
      const custom = {
        key: column.key,
        title: column.label,
        render: (_value: unknown, row: unknown) => {
          const sourceKey = column.source_key as string;
          const value = readCustomValue(row, sourceKey);
          const snapshots = row && typeof row === "object" ? (row as Record<string, unknown>).option_label_snapshot : null;
          const label = snapshots && typeof snapshots === "object" && !Array.isArray(snapshots)
            ? (snapshots as Record<string, unknown>)[sourceKey] : null;
          if (Array.isArray(value) && label && typeof label === "object" && !Array.isArray(label)) {
            const historical = Object.fromEntries(Object.entries(label).filter(([, text]) => typeof text === "string")) as Record<string, string>;
            return formatCustomValue(value, { ...column.value_labels, ...historical });
          }
          return typeof value === "string" && typeof label === "string"
            ? label : formatCustomValue(value, column.value_labels);
        },
      };
      return custom as unknown as T;
    });
}

function indexColumns(config: ListScopeConfig) {
  const order = new Map<string, number>();
  const visible = new Map<string, boolean>();
  const fixed = new Map<string, "left" | "right">();
  config.columns.forEach((column, index) => {
    order.set(column.key, column.sort_order ?? index);
    visible.set(column.key, column.is_visible);
    if (column.fixed) fixed.set(column.key, column.fixed);
  });
  return { order, visible, fixed };
}

/** 纯函数：按配置过滤 + 排序 + 覆盖固定态（便于单测；hook 只是数据来源包装）。
 * 配置里 `custom` 的列会自动生成列定义注入（见 buildCustomColumns）。
 */
export function applyColumnConfig<T extends { key?: unknown; dataIndex?: unknown }>(
  columns: T[],
  config?: ListScopeConfig,
): T[] {
  if (!config) return columns;
  return arrangeColumns(columns, config, indexColumns(config));
}

function arrangeColumns<T extends ListColumnIdentity>(
  columns: T[],
  config: ListScopeConfig,
  { order, visible, fixed }: ReturnType<typeof indexColumns>,
): T[] {
  const existing = new Set(columns.map(columnKey));
  const injected = buildCustomColumns<T>(config).filter(
    (column) => !existing.has(columnKey(column)),
  );
  const source = injected.length ? [...columns, ...injected] : columns;
  const decorated = source
    .map((column, index) => {
      const key = columnKey(column);
      const fixedOverride = fixed.get(key);
      const width = config.view?.widths[key];
      const mark = config.view?.marks[key];
      const merged =
        fixedOverride == null && !width && !mark
          ? column
          : ({
              ...column,
              ...(width ? { width } : {}),
              ...(mark ? { onCell: markedCell(column, key, mark) } : {}),
              ...(fixedOverride ? { fixed: fixedOverride } : {}),
            } as T);
      return { column: merged, index, key };
    })
    .filter((item) => visible.get(item.key) ?? true);
  decorated.sort((a, b) => {
    const orderA = order.get(a.key) ?? Number.MAX_SAFE_INTEGER;
    const orderB = order.get(b.key) ?? Number.MAX_SAFE_INTEGER;
    return orderA === orderB ? a.index - b.index : orderA - orderB;
  });
  return decorated.map((item) => item.column);
}
