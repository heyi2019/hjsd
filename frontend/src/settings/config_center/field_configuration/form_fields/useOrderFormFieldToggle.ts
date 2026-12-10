import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { orderFormFieldsApi } from "../../../../shared/api/orders-api/order-form-fields";
import type { OrderFormField } from "../../../../shared/api/types/forms";
import { normalizeError, type NormalizedError } from "../../../../shared/api/client";
import { useRequestSession } from "../../../../shared/hooks/useLatestRequest";
import { appMessage } from "../../../../shared/ui/appFeedback";

/** 按字段串行化必填开关，并隔离作用域切换后的异步结果。 */
export function useOrderFormFieldToggle(
  scope: string,
  load: (scope: string) => Promise<void>,
  setError: Dispatch<SetStateAction<NormalizedError | null>>,
) {
  const session = useRequestSession(scope);
  const inFlight = useRef(new Set<number>());
  const mounted = useRef(true);
  const [pendingIds, setPendingIds] = useState<Set<number>>(() => new Set());
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const toggleRequired = async (row: OrderFormField, checked: boolean) => {
    if (inFlight.current.has(row.id)) return;
    inFlight.current.add(row.id);
    setPendingIds(new Set(inFlight.current));
    const token = session.current();
    try {
      await orderFormFieldsApi.update(row.id, { required: checked });
      const message = checked ? "已设为必填" : row.required_when ? "已设为条件必填" : "已设为选填";
      appMessage.success(session.isCurrent(token) ? message : `原表单：${message}`);
      await load(scope);
    } catch (cause) {
      const error = normalizeError(cause);
      if (session.isCurrent(token)) setError(error);
      else appMessage.error(`原表单字段操作失败：${error.message}`);
    } finally {
      inFlight.current.delete(row.id);
      if (mounted.current) setPendingIds(new Set(inFlight.current));
    }
  };
  return { toggleRequired, pendingIds, invalidate: session.invalidate };
}
