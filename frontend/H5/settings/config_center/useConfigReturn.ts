import { useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router-dom";

// 分组页和搜索页各记一次来路。仅在本次配置中心挂载期间保留。
export function useConfigReturn(menu: boolean) {
  const { pathname } = useLocation();
  const positions = useRef(new Map<string, { top: number; href: string }>());
  useLayoutEffect(() => {
    if (!menu) return;
    const saved = positions.current.get(pathname);
    const remember = (event: MouseEvent) => {
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>(".h5-settings .h5-page-menu__link");
      if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      positions.current.set(pathname, {
        top: document.body.scrollTop || document.scrollingElement?.scrollTop || 0, href: link.href,
      });
    };
    document.addEventListener("click", remember, true);
    const frame = requestAnimationFrame(() => {
      if (!saved) return;
      positions.current.delete(pathname);
      const links = document.querySelectorAll<HTMLAnchorElement>(".h5-settings .h5-page-menu__link");
      const link = Array.from(links).find(item => item.href === saved.href);
      if (!link) return;
      link.focus({ preventScroll: true });
      const root = document.scrollingElement;
      if (root) root.scrollTop = saved.top;
      if (root !== document.body) document.body.scrollTop = Math.max(0, saved.top - (root?.scrollTop ?? 0));
    });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("click", remember, true);
    };
  }, [menu, pathname]);
}
