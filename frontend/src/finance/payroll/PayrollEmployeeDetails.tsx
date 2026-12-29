import { DetailLoading } from "@/shared/ui/PageLoading";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { normalizeError, type NormalizedError } from "../../shared/api/client";
import { payrollApi, type PayrollRow } from "../../shared/api/payroll.api";
import { useRecoverableQuery } from "../../shared/reload/useRecoverableQuery";
import { validPayrollRow } from "./payrollResources";
import { ErrorBanner } from "../../shared/ui";

export function PayrollEmployeeDetails({ month, employee, render }: {
  month: string; employee: number; render: (row: PayrollRow) => ReactNode;
}) {
  const request = useRecoverableQuery(true);
  const [detail, setDetail] = useState<PayrollRow>();
  const [error, setError] = useState<NormalizedError | null>(null);
  const load = useCallback(async () => {
    const { token, signal } = request.startRead();
    setError(null);
    setDetail(undefined);
    try {
      const row = await payrollApi.employee(month, employee, signal);
      if (!request.isCurrent(token)) return;
      if (row?.user_id !== employee || row.detail_required || !validPayrollRow(row)) {
        throw new Error("工资明细数据不完整，请重新加载");
      }
      setDetail(row);
    } catch (cause) {
      if (!request.isCurrent(token)) return;
      setError(normalizeError(cause));
      request.onFailure(token, cause, load);
    }
  }, [month, employee, request]);

  useEffect(() => {
    void load();
    return request.invalidate;
  }, [load, request]);

  if (error) return <ErrorBanner error={error} onRetry={load} />;
  return detail ? render(detail) : <DetailLoading message="正在加载工资明细…" />;
}
