import { useLayoutEffect, useMemo, useRef } from "react";
import { captureApiSession } from "../api/client";
import { useLatestRequest } from "../hooks/useLatestRequest";
import { createReferenceRecovery } from "./connectionRecovery";

/** 只用于只读查询。每个列表和汇总独立登记，不能传入保存、导出或核单操作。 */
export function useRecoverableQuery(active: boolean) {
  const sequence = useLatestRequest();
  const enabled = useRef(false);
  const query = useMemo(() => {
    const recovery = createReferenceRecovery();
    let sameSession: () => boolean = () => false;
    const isCurrent = (token: number) => sequence.isCurrent(token) && sameSession();
    let recovering = false;
    const beginRead = () => {
      recovery.beginRead();
      if (!recovering) recovery.reset();
      sameSession = captureApiSession();
    };
    return {
      start() {
        beginRead();
        return sequence.start();
      },
      startRead() {
        beginRead();
        return sequence.startRead();
      },
      isCurrent,
      invalidate() {
        recovery.cancel();
        sequence.invalidate();
      },
      onFailure(token: number, error: unknown, read: () => void) {
        if (!enabled.current || !isCurrent(token)) return;
        recovery.wait(error, () => {
          if (!enabled.current || !isCurrent(token)) return;
          // 补读产生的新请求继承本次失败的次数限制，避免持续故障反复触发。
          recovering = true;
          try { read(); } finally { recovering = false; }
        });
      },
    };
  }, [sequence]);
  useLayoutEffect(() => {
    enabled.current = active;
    return () => {
      enabled.current = false;
      query.invalidate();
    };
  }, [active, query]);
  return query;
}
