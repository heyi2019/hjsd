import { useCallback, useLayoutEffect, useRef } from "react";

// 路由提交后更新事件逻辑，页面槽位和搜索上下文共享稳定入口。仅用于交互，不能用来跳过数据依赖。
export function useNavigationHandler<Args extends unknown[]>(handler: (...args: Args) => void) {
  const latest = useRef(handler);
  useLayoutEffect(() => { latest.current = handler; }, [handler]);
  return useCallback((...args: Args) => latest.current(...args), []);
}
