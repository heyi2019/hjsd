import { useCallback, useEffect, useRef, useState } from "react";
import { payrollApi, type PayrollMonth, type PayrollPeriod, type PayrollProject } from "@/shared/api/payroll.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { validDay } from "../shared/validDay";
import { validatePayrollResources } from "./payrollResources";
import { readPreviousPayrollPeriod } from "./payrollEntry";

export function usePayrollPeriod(active = true) {
  const [period, setPeriod] = useState<PayrollPeriod>();
  const [remainingOnly, setRemainingOnly] = useState(false);
  const confirmedPeriod = useRef<PayrollPeriod | null>(null);
  const [periodChanging, setPeriodChanging] = useState(false);
  const periodChangingRef = useRef(false);
  const lastPeriodSelection = useRef<{ on?: string; previous: boolean; token: number } | null>(null);
  const [periodLookupFailed, setPeriodLookupFailed] = useState(false);
  const [resources, setResources] = useState<{ salary: PayrollMonth; projects: PayrollProject[] } | null>(null);
  const [error, setError] = useState<NormalizedError | null>(null);
  const salaryNeedsReload = useRef(false);
  const [loading, setLoading] = useState(false);
  const request = useRecoverableQuery(active);
  const periodRequest = useRecoverableQuery(active);

  const reload = useCallback(async (initial?: [PayrollMonth, PayrollProject[]]) => {
    const selected = confirmedPeriod.current;
    if (!selected) return;
    const { start: month, end: periodEnd } = selected;
    const { token, signal } = request.startRead();
    salaryNeedsReload.current = true;
    setLoading(true);
    setError(null);
    setPeriodLookupFailed(false);
    try {
      const [salary, projectList] = initial ?? await Promise.all([
        payrollApi.month(month, true, signal), payrollApi.projects(signal),
      ]);
      if (!request.isCurrent(token)) return;
      validatePayrollResources(salary, projectList);
      if (salary.month !== month || salary.period_start !== month || salary.period_end !== periodEnd) {
        throw new Error("工资数据与所选月份不一致，请重新加载");
      }
      salaryNeedsReload.current = false;
      setResources({ salary, projects: projectList });
    } catch (err) {
      if (request.isCurrent(token)) {
        request.onFailure(token, err, reload);
        setResources(null);
        setError(normalizeError(err));
      }
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [request]);

  const selectPeriod = useCallback(async (on?: string, previous = false, refresh = false) => {
    if (refresh) salaryNeedsReload.current = true;
    const last = lastPeriodSelection.current;
    if (periodChangingRef.current && last && periodRequest.isCurrent(last.token)
      && last.on === on && last.previous === previous) return;

    request.invalidate();
    setLoading(false);
    const { token, signal } = periodRequest.startRead();
    lastPeriodSelection.current = { on, previous, token };
    periodChangingRef.current = true;
    setPeriodChanging(true);
    try {
      const selected = on === undefined && previous
        ? await readPreviousPayrollPeriod(signal)
        : await payrollApi.period(on, previous, signal);
      if (!periodRequest.isCurrent(token)) return;
      if (!validDay(selected?.start) || !validDay(selected.end) || selected.start > selected.end) {
        throw new Error("工资月份无效，请重新加载");
      }
      const current = confirmedPeriod.current;
      const changed = current?.start !== selected.start || current.end !== selected.end;
      setError(null);
      setPeriodLookupFailed(false);
      if (changed) {
        setRemainingOnly(false);
        setResources(null);
        const bounds = { start: selected.start, end: selected.end };
        confirmedPeriod.current = bounds;
        setPeriod(bounds);
      }
      // 切期和失败补读共用一个入口，期初相同也要核对系统配置的期末。
      if (changed || salaryNeedsReload.current) {
        void reload(selected.salary && selected.projects ? [selected.salary, selected.projects] : undefined);
      }
    } catch (err) {
      if (periodRequest.isCurrent(token)) {
        periodRequest.onFailure(token, err, () => void selectPeriod(on, previous));
        setPeriodLookupFailed(true);
        setError(normalizeError(err));
      }
    } finally {
      if (periodRequest.isCurrent(token)) {
        periodChangingRef.current = false;
        setPeriodChanging(false);
      }
    }
  }, [periodRequest, request, reload]);
  useEffect(() => {
    if (!active) return;
    const selection = lastPeriodSelection.current;
    salaryNeedsReload.current = true;
    void selectPeriod(selection?.on, selection?.previous ?? true);
    return () => {
      periodChangingRef.current = false;
      periodRequest.invalidate();
      request.invalidate();
    };
  }, [active, periodRequest, request, selectPeriod]);

  function retry() {
    const selection = lastPeriodSelection.current;
    if (periodLookupFailed && selection) return selectPeriod(selection.on, selection.previous);
    return period ? reload() : selectPeriod(undefined, true);
  }

  return {
    month: period?.start ?? "", periodEnd: period?.end ?? "",
    periodChanging, loading, error, salary: resources?.salary ?? null, projects: resources?.projects ?? [],
    remainingOnly, setRemainingOnly, selectPeriod, retry, reload,
    isChanging: () => periodChangingRef.current,
  };
}
