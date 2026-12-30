/** 字段配置上下文与按作用域拉取配置；拆分自 ConfigurableField.tsx。 */
import { DetailLoading } from "@/shared/ui/PageLoading";
import { useScopedReference } from "../../reload/useScopedReference";
import { createContext, useContext, useLayoutEffect, useState, type Dispatch, type SetStateAction } from "react";
import type { ReactElement, ReactNode } from "react";
import { Form, Input } from "antd";
import { orderFormFieldsApi } from "../../api/orders-api/order-form-fields";
import type { NormalizedError } from "../../api/client";
import { ErrorBanner } from "../../ui/ErrorBanner";
import type { OrderFormField } from "../../api/types/forms";

export type FieldConfigMap = Record<string, OrderFormField>;

/** 配置未就绪时的稳定空表：避免每次渲染返回新 {}，使下游依赖 config 的 useMemo 反复失效。 */
const EMPTY_FIELD_CONFIG: FieldConfigMap = Object.freeze({}) as FieldConfigMap;
const EMPTY_SECTION_LABELS: Record<string, string> = Object.freeze({});

export function fieldConfigFor(config: FieldConfigMap, key: string): OrderFormField | undefined {
  return config[key];
}

const fieldMaps = new WeakMap<OrderFormField[], FieldConfigMap>();

function fieldMap(rows: OrderFormField[]) {
  let fields = fieldMaps.get(rows);
  if (!fields) {
    fields = Object.fromEntries(rows.map(row => [row.field_key, row]));
    fieldMaps.set(rows, fields);
  }
  return fields;
}

function peekFields(scope: string) {
  const rows = orderFormFieldsApi.peekList?.(scope);
  return Array.isArray(rows) ? fieldMap(rows) : undefined;
}

async function loadFields(scope: string): Promise<FieldConfigMap> {
  const rows = await orderFormFieldsApi.list(scope, true);
  if (!Array.isArray(rows)) throw new Error("字段配置数据不完整，请重新加载");
  return fieldMap(rows);
}

export function useOrderFormConfig(orderType: string | undefined) {
  const { data: config, loading, error, retry } = useScopedReference("formFields", orderType, loadFields, EMPTY_FIELD_CONFIG, peekFields);
  return { config, loading, ready: !loading && !error, error, retry };
}

type FieldReads = Map<() => void, NormalizedError | null>;
const FieldReadGroup = createContext<Dispatch<SetStateAction<FieldReads>> | null>(null);

/** 只读详情共用一个加载提示。资料与交付可能订阅同一份配置，重试须一起恢复。 */
export function FieldConfigLoadingGroup({ children, refreshing }: { children: ReactNode; refreshing?: boolean }) {
  const [reads, setReads] = useState<FieldReads>(() => new Map());
  const messages = new Set<string>();
  const failed: Array<() => void> = [];
  for (const [retry, error] of reads) {
    if (!error) continue;
    messages.add(error.message);
    failed.push(retry);
  }
  return <FieldReadGroup.Provider value={setReads}>
    {failed.length > 0
      ? <ErrorBanner error={{ message: `字段配置加载失败：${[...messages].join("、")}` }} onRetry={() => failed.forEach(retry => retry())} />
      : reads.size > 0 && !refreshing && <DetailLoading compact message="正在加载字段配置…" />}
    {children}
  </FieldReadGroup.Provider>;
}

export function FieldConfigStatus({ scope, ready, error, retry }: {
  scope: string; ready: boolean; error: NormalizedError | null; retry: () => void;
}) {
  const form = Form.useFormInstance();
  const group = useContext(FieldReadGroup);
  const pending = !ready && !error;
  useLayoutEffect(() => {
    if (!group || ready) return;
    group(previous => new Map(previous).set(retry, error));
    return () => group(previous => {
      const next = new Map(previous);
      next.delete(retry);
      return next;
    });
  }, [group, ready, retry, error]);
  return <>
    {error && !group ? <ErrorBanner error={{ ...error, message: `字段配置加载失败：${error.message}` }} onRetry={retry} /> : null}
    {pending && !group ? <div className="field-config-pending"><DetailLoading compact message="正在加载字段配置…" /></div> : null}
    {form ? <Form.Item name={`__field_config_ready_${scope}`} hidden initialValue="ready" rules={[{ validator: () => ready ? Promise.resolve() : Promise.reject(new Error("请先加载字段配置")) }]}><Input /></Form.Item> : null}
  </>;
}

/** 按业务类型拉取板块标题覆盖映射（section_key -> 显示标题）。
 *  仅在 orderType 有效时请求；无配置或请求失败时降级为空映射，各板块保持原硬编码标题。 */
export function useOrderFormSectionLabels(orderType: string | undefined) {
  const { data: labels, loading } = useScopedReference(
    "formSections", orderType, orderFormFieldsApi.listSectionLabels, EMPTY_SECTION_LABELS, orderFormFieldsApi.peekSectionLabels,
  );
  return { labels, loading };
}

/** 配置上下文：CreateBusinessModal 注入当前业务类型的字段配置，各 Section 默认从此读取。 */
export const FieldConfigContext = createContext<FieldConfigMap>({});

export function useFieldConfig(): FieldConfigMap {
  return useContext(FieldConfigContext);
}

/** 板块标题配置上下文：CreateBusinessModal / FieldConfigScope 把当前业务类型的板块标题映射注入此处，
 * 各 Section 的硬编码标题改用 ``sectionLabel(key, fallback)`` 读取，实现「设置里改板块名 → 建单同步显示」。 */
export const SectionLabelsContext = createContext<Record<string, string>>({});

export function useSectionLabels(): Record<string, string> {
  return useContext(SectionLabelsContext);
}

/** 读取板块显示标题：优先用配置覆盖值，无配置时回退硬编码 fallback（与 fieldLabel 同机制）。 */
export function sectionLabel(key: string, fallback: string): string {
  const labels = useSectionLabels();
  return labels[key] ?? fallback;
}

type FieldConfigState = Pick<ReturnType<typeof useOrderFormConfig>, "config" | "ready" | "error" | "retry">;

/** 已读取的表单配置与板块名称共用一套加载、重试和提交校验。 */
export function FieldConfigBoundary({ scope, state, labels, keepMounted = false, children }: {
  scope: string;
  state: FieldConfigState;
  labels: Record<string, string>;
  keepMounted?: boolean;
  children: ReactNode;
}) {
  return <FieldConfigContext.Provider value={state.config}>
    <SectionLabelsContext.Provider value={labels}>
      <FieldConfigStatus scope={scope} ready={state.ready} error={state.error} retry={state.retry} />
      {keepMounted || state.ready ? children : null}
    </SectionLabelsContext.Provider>
  </FieldConfigContext.Provider>;
}

/** 按「表单作用域」按需拉取配置并注入上下文。
 *  仅在 active 为 true 时请求，避免多弹窗面板挂载时一次性拉取全部作用域配置；
 *  配置加载失败时提示并禁止提交，重试后恢复表单。 */
export function FieldConfigScope(props: {
  scope: string;
  active: boolean;
  children: ReactNode;
}): ReactElement {
  const state = useOrderFormConfig(props.active ? props.scope : undefined);
  const { labels } = useOrderFormSectionLabels(props.active ? props.scope : undefined);
  const outerForm = Form.useFormInstance();
  return <FieldConfigBoundary scope={props.scope} state={state} labels={labels} keepMounted={Boolean(outerForm)}>
    {props.children}
  </FieldConfigBoundary>;
}
