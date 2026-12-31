import { readExhausted } from "@/shared/reload/recoveryPolicy";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { useActiveReload } from "@/shared/reload/useActiveReload";
import { useMountedRef } from "@/shared/hooks/useMountedRef";
import { useEffect, useRef, useState } from "react";
import { clearSessionCounts, readSessionCounts, saveSessionCounts } from "@/shared/api/sessionCounts";
import { captureReadScope, normalizeError } from "../../shared/api/client";
import { workbenchApi, type WorkbenchSummary } from "../../shared/api/workbench.api";
import { samePeriod, type ReportPeriod } from "../../shared/lib/reportPeriod";
import { summaryEntry } from "./summaryEntry";

export function useWorkbenchSummary(active: boolean, selectedPeriod: ReportPeriod | null, periodReady: boolean, currentPeriod: ReportPeriod, previewScope?: string) {
  const [preview, setPreview] = useState<{ scope: string; counts: (number | null)[]; valid: () => boolean }>();
  // 外壳可能已取完当期真实统计。首帧只查看，挂载后仍由 read 接手并清空。
  const [summary, setSummary] = useState<WorkbenchSummary | null>(() => {
    if (!active || !periodReady || !samePeriod(selectedPeriod, currentPeriod)) return null;
    const entry = summaryEntry.peek();
    return entry?.period && samePeriod(entry.period, selectedPeriod) ? entry : null;
  });
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [loading, setLoading] = useState(summary === null);
  const mountedRef = useMountedRef();
  const requestRef = useRecoverableQuery(active);
  const initialRequestRef = useRef<Promise<WorkbenchSummary> | null>(null);

  const fetchSummary = async (reuseInitial: boolean) => {
    const request = requestRef.start();
    const validScope = previewScope ? captureReadScope() : undefined;
    if (previewScope && validScope) {
      const counts = readSessionCounts(previewScope);
      setPreview(counts?.length === 5 ? { scope: previewScope, counts, valid: validScope } : undefined);
    }
    const prefetched = reuseInitial && periodReady && samePeriod(selectedPeriod, currentPeriod)
      ? initialRequestRef.current : null;
    const alreadyVisible = reuseInitial && periodReady && summary !== null
      && samePeriod(selectedPeriod, currentPeriod) && summary === summaryEntry.peek();
    if (!prefetched && !alreadyVisible) setLoading(true);
    try {
      let result: WorkbenchSummary;
      if (!periodReady) {
        const initial = reuseInitial && initialRequestRef.current
          ? initialRequestRef.current
          : summaryEntry.read(() => workbenchApi.summary(undefined));
        initialRequestRef.current = initial;
        // 周期尚未确认，先保留请求。就绪后统一校验并展示，避免先提交一帧不可见的统计。
        await initial;
        return;
      } else if (prefetched) {
        try {
          result = await prefetched;
        } catch (failure) {
          if (!mountedRef.current || !requestRef.isCurrent(request)) return;
          if (initialRequestRef.current === prefetched) initialRequestRef.current = null;
          // 默认请求已用尽传输层重试时，由当前周期登记重连补读，避免再重试整轮。
          if (readExhausted(failure)) throw failure;
          setLoading(true);
          result = await workbenchApi.summary(selectedPeriod);
        }
        if (!mountedRef.current || !requestRef.isCurrent(request)) return;
        if (initialRequestRef.current === prefetched) initialRequestRef.current = null;
        if (!result || result.period === undefined || !samePeriod(result.period, selectedPeriod)) {
          setLoading(true);
          result = await workbenchApi.summary(selectedPeriod);
        }
      } else {
        initialRequestRef.current = null;
        let useEntry = reuseInitial && samePeriod(selectedPeriod, currentPeriod);
        const fetchSelected = () => {
          useEntry = false;
          return workbenchApi.summary(selectedPeriod);
        };
        result = await (useEntry ? summaryEntry.read(fetchSelected) : fetchSelected());
        if (useEntry && (!result || result.period === undefined || !samePeriod(result.period, selectedPeriod))) {
          if (!mountedRef.current || !requestRef.isCurrent(request)) return;
          result = await fetchSelected();
        }
      }
      if (!mountedRef.current || !requestRef.isCurrent(request)) return;
      if (!result || result.period === undefined || !samePeriod(result.period, selectedPeriod)) {
        throw new Error("业务总览周期不一致，请重新加载");
      }
      setSummary(result);
      setError(null);
      if (previewScope && validScope) {
        // 缓存只服务再次进入。让浏览器先提交本次真实汇总。
        window.setTimeout(() => {
          if (!requestRef.isCurrent(request) || !validScope()) return;
          saveSessionCounts(previewScope, [
            result.personal_orders, result.personal_customers, result.orders?.total_count ?? null,
            result.inventory?.account_count ?? null, result.installments?.total_count ?? null,
          ]);
        }, 0);
      }
    } catch (err) {
      if (!mountedRef.current || !requestRef.isCurrent(request)) return;
      if (!periodReady) initialRequestRef.current = null;
      requestRef.onFailure(request, err, () => fetchSummary(false));
      if (previewScope && validScope?.()) clearSessionCounts();
      setSummary(null);
      setError(normalizeError(err));
    } finally {
      if (mountedRef.current && requestRef.isCurrent(request) && (periodReady || !initialRequestRef.current)) setLoading(false);
    }
  };

  const loadSummary = useActiveReload(() => fetchSummary(false), active);

  useEffect(() => {
    if (active) void fetchSummary(true);
    else initialRequestRef.current = null;
    return () => { requestRef.invalidate(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, previewScope, periodReady, selectedPeriod === null, selectedPeriod?.from, selectedPeriod?.to, currentPeriod.from, currentPeriod.to]);

  return { summary, error, loading, loadSummary, preview: loading && preview && preview.scope === previewScope && preview.valid() ? preview.counts : undefined };
}
