import { useLayoutEffect, useRef } from "react";

const permission = {
  "/business/inventory": "inventory.read",
  "/business/ledger": "order.read",
  "/business/collections": "installment.read",
} as const;

type Position = { path: string; top: number };

// 只在主导航切换时保存列表位置。快捷入口、历史记录和详情返回仍由原路由处理。
export function useCenterReturn(owner: string, active: string, location: { pathname: string; search: string },
  can: (code: string) => boolean) {
  const positions = useRef(new Map<string,Position>());
  const pending = useRef<Position | undefined>(undefined);
  useLayoutEffect(() => {
    positions.current.clear();
    pending.current = undefined;
  }, [owner]);
  useLayoutEffect(() => {
    const saved = pending.current;
    pending.current = undefined;
    const root = document.scrollingElement;
    if (!saved || !root || saved.path !== location.pathname + location.search) return;
    // 窄屏由 body 滚动，桌面由根节点滚动。换端时按照当前实际滚动容器恢复。
    // 路由恢复应在绘制前完成，避免全局平滑滚动被异步列表高度变化打断。
    if (root.scrollTo) root.scrollTo({ top: saved.top, behavior: "instant" });
    else root.scrollTop = saved.top;
    if (document.body !== root) document.body.scrollTop = Math.max(0,saved.top-root.scrollTop);
  }, [active, location.pathname, location.search]);

  return (key: string) => {
    if (key === active) return;
    const {pathname,search} = location;
    const list = Object.prototype.hasOwnProperty.call(permission, pathname);
    if (list || pathname === "/" + active) {
      // 仅恢复普通搜索，不重放分润通知、详情和工作台指令。
      const query = new URLSearchParams(search);
      const keyword = query.get("search") ?? query.get("keyword");
      const suffix = list && keyword ? "?" + new URLSearchParams({search:keyword}) : "";
      positions.current.set(active,{path:pathname + suffix,top:document.body.scrollTop || document.scrollingElement?.scrollTop || 0});
    }
    const saved = positions.current.get(key);
    const tab = saved?.path.split("?")[0] as keyof typeof permission | undefined;
    if (tab && Object.prototype.hasOwnProperty.call(permission, tab) && !can(permission[tab])) positions.current.delete(key);
    pending.current = positions.current.get(key) ?? {path:key === "business" ? "/business/inventory" : "/" + key, top:0};
    return key === "business" ? positions.current.get(key)?.path : undefined;
  };
}
