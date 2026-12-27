import { createReferenceRecovery } from "../reload/connectionRecovery";
import { connectionFailureKind, connectionRestored, isTransientGateway } from "../reload/recoveryPolicy";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import dayjs from "dayjs";
import { optionSetsApi } from "../api/options.api";
import { parseBusinessPeriodOptions } from "../lib/businessPeriodConfig";
import { currentReportPeriod, previousReportPeriod, samePeriod, type ReportPeriod } from "../lib/reportPeriod";

export const BUSINESS_PERIOD_CODE = "BUSINESS_PERIOD";
const PERIOD_CHANGED = "business-period-config-changed";

export type PeriodState = {
  period: ReportPeriod | null;
  startDay: number;
  ready: boolean;
  error: string | null;
  retry: () => void;
  setPeriod: (period: ReportPeriod) => void;
  useCurrentPeriod: () => void;
  usePreviousPeriod: () => void;
  useAllPeriods: () => void;
};

const PeriodContext = createContext<PeriodState | null>(null);

export function announceBusinessPeriodChange(startDay: number) {
  window.dispatchEvent(new CustomEvent(PERIOD_CHANGED, { detail: startDay }));
}

type InitialOptions = () => Promise<import("../lib/options/optionSetsStore").OptionSetMap> | undefined;

function usePeriodState(initialOptions?: InitialOptions): PeriodState {
  const [startDay, setStartDay] = useState(16);
  const [selection, setSelection] = useState<ReportPeriod | null | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const version = useRef(0);
  // today 值本身不参与计算，但跨天时用它作为 period memo 的依赖，保证「当期」随日期滚动重算。
  const [today, setToday] = useState(() => dayjs().format("YYYY-MM-DD"));
  useEffect(() => {
    let cancelled = false;
    const recovery = createReferenceRecovery();
    let pending = false;
    let restoredDuringLoad = false;
    let initial = retryCount === 0 ? initialOptions : undefined;
    const load = async () => {
      if (cancelled || pending) return;
      recovery.cancel();
      pending = true;
      restoredDuringLoad = false;
      const request = ++version.current;
      try {
        const preload = initial?.();
        initial = undefined;
        const options = preload && (await preload.catch(() => undefined))?.[BUSINESS_PERIOD_CODE];
        if (cancelled || request !== version.current) return;
        const config = options ? { options } : await optionSetsApi.get(BUSINESS_PERIOD_CODE);
        if (cancelled || request !== version.current) return;
        const value = parseBusinessPeriodOptions(config?.options);
        recovery.reset();
        setStartDay(value);
        setError(null);
        setReady(true);
      } catch (cause) {
        if (cancelled || request !== version.current) return;
        // 重连发生在旧请求结束前时，仅在旧请求确实因网络失败后补读。
        if (restoredDuringLoad && (connectionFailureKind(cause) || isTransientGateway(cause))) {
          pending = false;
          void load();
          return;
        }
        recovery.wait(cause, load);
        setError("当期配置读取失败，请重试");
        setReady(false);
      } finally {
        if (request === version.current) pending = false;
      }
    };
    const changed = (event: Event) => {
      const value = (event as CustomEvent<number>).detail;
      if (Number.isInteger(value) && value >= 1 && value <= 31) {
        version.current += 1;
        pending = false;
        recovery.cancel();
        recovery.reset();
        setStartDay(value);
        setSelection(undefined);
        setError(null);
        setReady(true);
      }
    };
    const onFocus = (event: Event) => {
      setToday(dayjs().format("YYYY-MM-DD"));
      if (pending && event.type === connectionRestored) restoredDuringLoad = true;
      void load();
    };
    void load();
    window.addEventListener(PERIOD_CHANGED, changed);
    window.addEventListener("focus", onFocus);
    window.addEventListener(connectionRestored, onFocus);
    const timer = window.setInterval(() => setToday(dayjs().format("YYYY-MM-DD")), 60_000);
    return () => {
      cancelled = true;
      recovery.cancel();
      window.removeEventListener(PERIOD_CHANGED, changed);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(connectionRestored, onFocus);
      window.clearInterval(timer);
    };
  }, [retryCount, initialOptions]);
  // 稳定 state 对象与 action 引用：Provider value 在无关渲染时保持同一引用，
  // 避免 4 个页面级消费者（含 keep-alive 隐藏页）连同子树整棵重渲染。
  // 周期切换 / 配置回填 / 跨天滚动时依赖变化，行为与改造前完全一致。
  const period = useMemo(
    () => (selection === undefined ? currentReportPeriod(dayjs(), startDay) : selection),
    [selection, startDay, today],
  );
  const retry = useCallback(() => setRetryCount((value) => value + 1), []);
  const setPeriod = useCallback((next: ReportPeriod) => {
    const current = currentReportPeriod(dayjs(), startDay);
    setSelection(samePeriod(next, current) ? undefined : next);
  }, [startDay]);
  const useCurrentPeriod = useCallback(() => setSelection(undefined), []);
  const usePreviousPeriod = useCallback(() => setSelection(previousReportPeriod(dayjs(), startDay)), [startDay]);
  const useAllPeriods = useCallback(() => setSelection(null), []);

  return useMemo(() => ({
    period,
    startDay,
    ready,
    error,
    retry,
    setPeriod,
    useCurrentPeriod,
    usePreviousPeriod,
    useAllPeriods,
  }), [period, startDay, ready, error, retry, setPeriod, useCurrentPeriod, usePreviousPeriod, useAllPeriods]);
}

export function BusinessPeriodProvider({ children, initialOptions }: { children: ReactNode; initialOptions?: InitialOptions }) {
  const state = usePeriodState(initialOptions);
  return <PeriodContext.Provider value={state}>{children}</PeriodContext.Provider>;
}

export function useBusinessPeriod(): PeriodState {
  const context = useContext(PeriodContext);
  if (!context) throw new Error("useBusinessPeriod 必须在 BusinessPeriodProvider 中使用");
  return context;
}

/** 独立列表不参与全局期间联动，配置不可用时仍可手选或清空日期。 */
export function useBusinessPeriodStartDay(): number | null {
  const state = useContext(PeriodContext);
  return state?.ready ? state.startDay : null;
}
