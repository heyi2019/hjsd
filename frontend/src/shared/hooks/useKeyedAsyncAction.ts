import { useCallback, useRef, useState } from "react";

/** 同一业务目标防重，切换目标时互不阻塞；切回仍保持原目标的进行中状态。 */
export function useKeyedAsyncAction(key: string) {
  const busy = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (busy.current.has(key)) return undefined;
    busy.current.add(key);
    setPendingKeys((current) => new Set(current).add(key));
    try {
      return await action();
    } finally {
      busy.current.delete(key);
      setPendingKeys((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  }, [key]);
  return { pending: pendingKeys.has(key), run };
}
