import { useCallback, useLayoutEffect, useRef } from "react";

/** 同批文件共享信号，切换记录、重新选图和卸载只终止本地读取，不取消已发出的写请求。 */
export function useFileReadSignal(key: unknown, mode: "replace" | "parallel" = "replace") {
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [key]);
  return useCallback(() => {
    if (mode === "parallel" && active.current) return active.current.signal;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    return controller.signal;
  }, [mode]);
}
