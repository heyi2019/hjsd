import { useCallback, useLayoutEffect, useRef } from "react";
import { captureReadScope } from "../api/client";

// 只在重新激活时复用上次成功显示的同一查询。数据仍由各列表持有，
// 切换筛选、翻页、写后刷新及失败重试沿用原加载保护。
export function useListResume(active: boolean) {
  const returning = useRef(false);
  const displayed = useRef<{ key: string; current: () => boolean; time: number } | null>(null);
  useLayoutEffect(() => {
    if (!active) returning.current = true;
  }, [active]);
  return useCallback((params: object) => {
    const key = JSON.stringify(params);
    const previous = displayed.current;
    const resume = returning.current && previous?.key === key
      && performance.now() - previous.time < 30_000 && previous.current();
    returning.current = false;
    displayed.current = null;
    const current = captureReadScope();
    return {
      resume,
      // 仅在现有请求序号及响应校验通过后记录。
      commit() {
        displayed.current = { key, current, time: performance.now() };
      },
    };
  }, []);
}
