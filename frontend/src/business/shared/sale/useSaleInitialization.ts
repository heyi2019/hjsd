import { useCallback, useEffect, useRef, useState } from "react";
import type { FormInstance } from "antd";
import { normalizeError } from "@/shared/api/client";
import { employeesApi } from "@/shared/api/org.api";
import { poolsApi } from "@/shared/api/pools.api";
import type { Account } from "@/shared/api/types/accounts";
import type { Pool } from "@/shared/api/types/finance";
import type { EmployeeOption } from "@/shared/api/types/org";
import { useLatestRequest, useRequestSession } from "@/shared/hooks/useLatestRequest";
import { activePoolList } from "@/shared/lib/referenceOptions";
import { useSaleInstallmentPlan } from "./useSaleInstallmentPlan";

export function useSaleInitialization(form: FormInstance, account: Account | null) {
  const open = Boolean(account);
  const [pools, setPools] = useState<Pool[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [lookupError, setLookupError] = useState<{ message: string; code?: string } | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const accountKey = `${account?.id ?? "closed"}:${account?.source_order_id ?? "none"}`;
  const [requestedMethod, setRequestedMethod] = useState<string | null>(null);
  const phoneEdited = useRef(false);
  const session = useRequestSession(accountKey);
  const lookupRequest = useLatestRequest();
  const { resetPlan, ...installment } = useSaleInstallmentPlan(form, accountKey);

  const loadLookups = useCallback(async () => {
    const token = session.current();
    const request = lookupRequest.start();
    setLookupLoading(true);
    try {
      const [poolList, employeeList] = await Promise.all([poolsApi.list(), employeesApi.list()]);
      if (!session.isCurrent(token) || !lookupRequest.isCurrent(request)) return;
      setPools(activePoolList(poolList));
      const defaultPool = poolList.find((pool) => pool.status === "ACTIVE" && pool.is_default);
      if (defaultPool && form.getFieldValue("pool_id") == null && !form.isFieldTouched("pool_id")) form.setFieldValue("pool_id", defaultPool.id);
      setEmployees(employeeList);
      setLookupError(null);
    } catch (cause) {
      if (session.isCurrent(token) && lookupRequest.isCurrent(request)) setLookupError(normalizeError(cause));
    } finally {
      if (session.isCurrent(token) && lookupRequest.isCurrent(request)) setLookupLoading(false);
    }
  }, [form, lookupRequest, session]);

  useEffect(() => {
    if (!open) return;
    setPools([]);
    setEmployees([]);
    setLookupError(null);
    void loadLookups();
  }, [accountKey, open, loadLookups]);

  useEffect(() => {
    if (!account) return;
    form.resetFields();
    phoneEdited.current = false;
    setRequestedMethod(null);
    resetPlan();
  }, [form, open, account?.id, account?.source_order_id, resetPlan]);

  useEffect(() => {
    if (!account) return;
    if (!phoneEdited.current) form.setFieldValue("bound_phone", account.bound_phone ?? undefined);
  }, [form, open, accountKey, account?.bound_phone]);

  return {
    accountKey, session, employees, pools, lookupError, lookupLoading, loadLookups,
    phoneEdited, requestedMethod, setRequestedMethod, ...installment,
  };
}
