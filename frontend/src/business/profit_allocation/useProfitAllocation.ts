import { startTransition, useCallback, useRef } from "react";
import { useLocation } from "react-router-dom";
import { normalizeError } from "../../shared/api/client";
import type { Order } from "../../shared/api/types/orders";
import type { LatestRequest } from "../../shared/hooks/useLatestRequest";
import { appMessage } from "../../shared/ui/appFeedback";
import { loadAllocation, takeAllocation } from "./allocationLoad";

export type AllocationDraft = {
  session: number;
  fromLink: boolean;
  data?: Awaited<ReturnType<typeof loadAllocation>>;
};

export function useProfitAllocation(selectedOrder: Order | null, actionRequest: LatestRequest) {
  const { state } = useLocation();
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
    try {
      const prepared = fromLink ? takeAllocation(id, state?.allocationKey) : undefined;
      const request = prepared ?? loadAllocation(target, sourceOrder != null);
      const showLoading = () => allocationDisplay.current?.({ session, fromLink });
      if (prepared) startTransition(showLoading);
      else showLoading();
      const data = await request;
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
