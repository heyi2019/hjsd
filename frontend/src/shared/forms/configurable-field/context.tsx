/** 字段配置上下文与按作用域拉取配置；拆分自 ConfigurableField.tsx。 */
import { createContext, useContext, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Form, Input } from "antd";
import { orderFormFieldsApi } from "../../api/orders-api/order-form-fields";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { ErrorBanner } from "../../ui/ErrorBanner";
import type { OrderFormField } from "../../api/types/forms";
import { retryReferenceOnReconnect, subscribeReferenceDataChanged } from "../../state/referenceDataEvents";

export type FieldConfigMap = Record<string, OrderFormField>;

/** 配置未就绪时的稳定空表：避免每次渲染返回新 {}，使下游依赖 config 的 useMemo 反复失效。 */
const EMPTY_FIELD_CONFIG: FieldConfigMap = Object.freeze({}) as FieldConfigMap;
const EMPTY_SECTION_LABELS: Record<string, string> = Object.freeze({});

export function fieldConfigFor(config: FieldConfigMap, key: string): OrderFormField | undefined {
  return config[key];
}

export function useOrderFormConfig(orderType: string | undefined): {
  config: FieldConfigMap;
  loading: boolean;
  ready: boolean;
  error: NormalizedError | null;
  retry: () => void;
} {
  const [loaded, setLoaded] = useState<{ scope: string; config: FieldConfigMap } | null>(null);
  const [failure, setFailure] = useState<{ scope: string; error: NormalizedError } | null>(null);
  const [loading, setLoading] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  useEffect(() => subscribeReferenceDataChanged("formFields", () => setRetryCount((value) => value + 1)), []);
  useEffect(() => {
    if (!orderType) return undefined;
    let cancelled = false;
    let cancelRetry: (() => void) | undefined;
    setLoading(true);
    setFailure(null);
    Promise.resolve(orderFormFieldsApi.list(orderType, true))
      .then((rows) => {
        if (cancelled) return;
        if (!Array.isArray(rows)) throw new Error("字段配置数据不完整，请重新加载");
        const map: FieldConfigMap = {};
        for (const row of rows) map[row.field_key] = row;
        setLoaded({ scope: orderType, config: map });
      })
      .catch((cause) => {
        if (!cancelled) {
          setLoaded(null);
          cancelRetry = retryReferenceOnReconnect(cause, () => setRetryCount((value) => value + 1));
          setFailure({ scope: orderType, error: normalizeError(cause) });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      cancelRetry?.();
    };
  }, [orderType, retryCount]);
  const error = failure && failure.scope === orderType ? failure.error : null;
  const ready = !orderType || (loaded?.scope === orderType && !error && !loading);
  return {
    config: loaded && loaded.scope === orderType ? loaded.config : EMPTY_FIELD_CONFIG,
    loading: Boolean(orderType && !ready && !error) || loading,
    ready,
    error,
    retry: () => setRetryCount((value) => value + 1),
  };
}

export function FieldConfigStatus({ scope, ready, error, retry }: {
  scope: string; ready: boolean; error: NormalizedError | null; retry: () => void;
}) {
  const form = Form.useFormInstance();
  return <>
    {error ? <ErrorBanner error={{ ...error, message: `字段配置加载失败：${error.message}` }} onRetry={retry} /> : null}
    {!ready && !error ? <div role="status">正在加载字段配置…</div> : null}
    {form ? <Form.Item name={`__field_config_ready_${scope}`} hidden initialValue="ready" rules={[{ validator: () => ready ? Promise.resolve() : Promise.reject(new Error("请先加载字段配置")) }]}><Input /></Form.Item> : null}
  </>;
}

/** 按业务类型拉取板块标题覆盖映射（section_key -> 显示标题）。
 *  仅在 orderType 有效时请求；无配置或请求失败时降级为空映射，各板块保持原硬编码标题。 */
export function useOrderFormSectionLabels(orderType: string | undefined): {
  labels: Record<string, string>;
  loading: boolean;
} {
  const [loaded, setLoaded] = useState<{ scope: string; labels: Record<string, string> } | null>(null);
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => subscribeReferenceDataChanged("formSections", () => setRevision((value) => value + 1)), []);
  useEffect(() => {
    if (!orderType) {
      setLoaded(null);
      return undefined;
    }
    let cancelled = false;
    let cancelRetry: (() => void) | undefined;
    setLoading(true);
    Promise.resolve(orderFormFieldsApi.listSectionLabels(orderType))
      .then((rows) => {
        if (cancelled) return;
        setLoaded({ scope: orderType, labels: rows ?? {} });
      })
      .catch((cause) => {
        if (cancelled) return;
        setLoaded(null);
        cancelRetry = retryReferenceOnReconnect(cause, () => setRevision((value) => value + 1));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      cancelRetry?.();
    };
  }, [orderType, revision]);
  return { labels: loaded && loaded.scope === orderType ? loaded.labels : EMPTY_SECTION_LABELS, loading };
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
  return (
    <FieldConfigContext.Provider value={state.config}>
      <SectionLabelsContext.Provider value={labels}>
        <FieldConfigStatus scope={props.scope} ready={state.ready} error={state.error} retry={state.retry} />
        {outerForm || state.ready ? props.children : null}
      </SectionLabelsContext.Provider>
    </FieldConfigContext.Provider>
  );
}
