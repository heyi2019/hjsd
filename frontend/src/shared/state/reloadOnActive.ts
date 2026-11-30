// AppShell 对访问过的页面做 keep-alive（仅 display:none 隐藏，不卸载），
// 因此「仅在 mount 时加载」的页面不会自动感知其他页面/入口写入的数据变更
// （历史事故：建单成功后切回业务中心看不到新订单号）。
// 统一收敛为 useReloadOnActive：页面把 loader 交给它，即可在「首次挂载 + 每次重新激活」时重拉，
// 避免每个页面各自记得写 useEffect 而漏接。
//
import { useEffect, useRef } from "react";

export function useReloadOnActive(
  active: boolean,
  loader: () => void | Promise<void>,
): void {
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  useEffect(() => {
    if (!active) return;
    void loaderRef.current();
    // loader 每次渲染可能重建（内联 async 函数），故不放依赖，只按 active 触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
}
