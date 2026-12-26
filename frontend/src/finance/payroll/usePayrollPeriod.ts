import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { payrollApi, type PayrollMonth, type PayrollProject } from "@/shared/api/payroll.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { useRecoverableQuery } from "@/shared/reload/useRecoverableQuery";
import { validatePayrollResources } from "./payrollResources";

export function usePayrollPeriod() {
  const [month, setMonth] = useState("");
  const [remainingOnly, setRemainingOnly] = useState(false);
  const monthRef = useRef("");
  const [periodEnd, setPeriodEnd] = useState("");
  const [periodChanging, setPeriodChanging] = useState(false);
  const periodChangingRef = useRef(false);
  const lastPeriodSelection = useRef<{ on?: string; previous: boolean } | null>(null);
  const [periodLookupFailed, setPeriodLookupFailed] = useState(false);
  const [salary, setSalary] = useState<PayrollMonth | null>(null);
  const [projects, setProjects] = useState<PayrollProject[]>([]);
  const [error, setError] = useState<NormalizedError | null>(null);
  const salaryNeedsReload = useRef(false);
  const [loading, setLoading] = useState(false);
  const request = useRecoverableQuery(true);
  const periodRequest = useRecoverableQuery(true);

  const reload = useCallback(async () => {
    if (!month) return;
    const token = request.start();
    salaryNeedsReload.current = true;
    setLoading(true);
    setError(null);
    setPeriodLookupFailed(false);
    try {
      const [salary, projectList] = await Promise.all([payrollApi.month(month, true), payrollApi.projects()]);
      if (!request.isCurrent(token)) return;
      validatePayrollResources(salary, projectList);
      if (salary.month !== month || salary.period_start !== month || salary.period_end !== periodEnd) {
        throw new Error("工资数据与所选期次不一致，请重新加载");
      }
      salaryNeedsReload.current = false;
      setSalary(salary);
      setProjects(projectList);
    } catch (err) {
      if (request.isCurrent(token)) {
        request.onFailure(token, err, reload);
        setSalary(null);
        setError(normalizeError(err));
      }
    } finally {
      if (request.isCurrent(token)) setLoading(false);
    }
  }, [month, periodEnd, request]);
  const reloadRef = useRef(reload);
  useLayoutEffect(() => { reloadRef.current = reload; }, [reload]);
  useEffect(() => { void reload(); return () => request.invalidate(); }, [reload, request]);
  const selectPeriod = useCallback(async (on?: string, previous = false) => {
    // 切换期次时撤销旧工资补读，同一期尚未读完则在期次确认后重查。
    request.invalidate();
    setLoading(false);
    const token = periodRequest.start();
    lastPeriodSelection.current = { on, previous };
    periodChangingRef.current = true;
    setPeriodChanging(true);
    try {
      const selected = await payrollApi.period(on, previous);
      if (!periodRequest.isCurrent(token)) return;
      if (monthRef.current !== selected.start) {
        setRemainingOnly(false);
        request.invalidate();
        salaryNeedsReload.current = false;
        setSalary(null);
        setLoading(true);
        monthRef.current = selected.start;
      } else if (salaryNeedsReload.current) {
        void reloadRef.current();
      }
      setMonth(selected.start);
      setPeriodEnd(selected.end);
      setError(null);
      setPeriodLookupFailed(false);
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
  }, [periodRequest, request]);
  useEffect(() => { void selectPeriod(undefined, true); return () => periodRequest.invalidate(); }, [periodRequest, selectPeriod]);

  function retry() {
    const selection = lastPeriodSelection.current;
    if (periodLookupFailed && selection) return selectPeriod(selection.on, selection.previous);
    return month ? reload() : selectPeriod(undefined, true);
  }

  return {
    month, periodEnd, periodChanging, loading, error, salary, projects,
    remainingOnly, setRemainingOnly, selectPeriod, retry, reload,
    isChanging: () => periodChangingRef.current,
  };
}
