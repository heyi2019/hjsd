import { activeEmployeeList } from "@/shared/lib/referenceOptions";
import { useCallback, useRef } from "react";
import { normalizeError } from "../../shared/api/client";
import { ordersApi } from "../../shared/api/orders-api/orders";
import { employeesApi } from "../../shared/api/org.api";
import { profitAllocationApi } from "../../shared/api/profitAllocation.api";
import type { Order } from "../../shared/api/types/orders";
import type { LatestRequest } from "../../shared/hooks/useLatestRequest";
import { appMessage } from "../../shared/ui/appFeedback";
import { unconfiguredCompanyRate } from "./allocationResponse";

async function loadAllocation(target: Order | number, refreshOrder: boolean) {
  const id = typeof target === "number" ? target : target.id;
  const [order, result, employees] = await Promise.all([
    typeof target === "number" || refreshOrder ? ordersApi.ledgerRow(id) : target,
    profitAllocationApi.allocations(id),
    employeesApi.list({ fresh: true }),
  ]);
  const missingRate = unconfiguredCompanyRate(result);
  if (order?.id !== id || missingRate === null) throw new Error("分润数据不完整，请刷新后重试");
  const employeeOptions = activeEmployeeList(employees).map(({ id, display_name }) => ({ value: id, label: display_name }));
  return { order, result, employeeOptions, missingRate };
}

export type AllocationDraft = {
  session: number;
  fromLink: boolean;
  data?: Awaited<ReturnType<typeof loadAllocation>>;
};

export function useProfitAllocation(selectedOrder: Order | null, actionRequest: LatestRequest) {
  const allocationDisplay = useRef<((draft: AllocationDraft | null) => void) | null>(null);
  const pending = useRef<{ id: number; session: number }>();

  const closeAllocations = useCallback(() => {
    actionRequest.invalidate();
    pending.current = undefined;
    allocationDisplay.current?.(null);
  }, [actionRequest]);

  const openAllocations = async (sourceOrder?: Order | number) => {
    const target = sourceOrder ?? selectedOrder;
    if (!target) return;
    const id = typeof target === "number" ? target : target.id;
    if (pending.current?.id === id && actionRequest.isCurrent(pending.current.session)) return;
    actionRequest.invalidate();
    const session = actionRequest.current();
    const fromLink = typeof target === "number";
    pending.current = { id, session };
    allocationDisplay.current?.({ session, fromLink });
    try {
      const data = await loadAllocation(target, sourceOrder != null);
      if (!actionRequest.isCurrent(session)) return;
      allocationDisplay.current?.({ session, fromLink, data });
    } catch (error) {
      if (!actionRequest.isCurrent(session)) return;
      closeAllocations();
      appMessage.error(normalizeError(error).message);
    } finally {
      if (pending.current?.session === session) pending.current = undefined;
    }
  };

  return { allocationDisplay, openAllocations, closeAllocations, getAllocationSession: actionRequest.current };
}
