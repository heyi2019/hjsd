import { useEffect, useRef, useState } from "react";
import { customersApi, type CustomerOption } from "../../shared/api/customers.api";
import { normalizeError } from "../../shared/api/client";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useMountedRef } from "../../shared/hooks/useMountedRef";

import { useSession } from "../../shared/state/session";

/** 需求表单的客户搜索、失败重试和弹窗关闭时的请求失效。 */
export function useLeadCustomerSearch() {
  const { can } = useSession();
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failedSearch = useRef("");
  const request = useLatestRequest();
  const mounted = useMountedRef();

  const clearTimer = () => { if (timer.current) clearTimeout(timer.current); };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const search = async (keyword: string) => {
    if (!mounted.current || !can("customer.read")) return;
    const token = request.start();
    setLoading(true);
    setError(null);
    try {
      const items = await customersApi.options(keyword);
      if (!mounted.current || !request.isCurrent(token)) return;
      if (!Array.isArray(items)) throw new Error("客户选项数据不完整，请重新加载");
      setCustomers(items);
    } catch (err) {
      if (mounted.current && request.isCurrent(token)) {
        failedSearch.current = keyword;
        setError(normalizeError(err));
      }
    } finally {
      if (mounted.current && request.isCurrent(token)) setLoading(false);
    }
  };

  const open = () => {
    if (!mounted.current) return;
    setCustomers([]);
    setError(null);
    void search("");
  };
  const close = () => {
    if (!mounted.current) return;
    clearTimer();
    request.invalidate();
    setLoading(false);
  };
  const schedule = (keyword: string) => {
    if (!mounted.current || !can("customer.read")) return;
    request.invalidate();
    clearTimer();
    setCustomers([]);
    setError(null);
    setLoading(true);
    timer.current = setTimeout(() => void search(keyword), 300);
  };
  const retry = () => {
    if (!mounted.current) return;
    clearTimer();
    void search(failedSearch.current);
  };
  return { customers, loading, error, open, close, schedule, retry };
}
