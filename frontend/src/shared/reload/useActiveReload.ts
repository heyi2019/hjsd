import { useCallback, useLayoutEffect, useRef } from "react";

/** 异步操作完成后只刷新当前已就绪的页面，始终使用最近一次已提交的查询条件。 */
export function useActiveReload(load: () => Promise<void>, ready: boolean) {
  const current = useRef<(() => Promise<void>) | null>(null);
  useLayoutEffect(() => {
    current.current = ready ? load : null;
    return () => { current.current = null; };
  }, [load, ready]);
  return useCallback(() => current.current?.() ?? Promise.resolve(), []);
}
