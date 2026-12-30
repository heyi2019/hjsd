import { useLayoutEffect, useRef } from "react";

// H5 由 body 滚动，桌面由文档滚动。只恢复同一库存查询，忽略弹窗和表格内部的滚动。
export function useInventoryScroll(active: boolean, query: string, age?: number, keyword?: string) {
  const saved = useRef<{ query: string; age?: number; keyword?: string; top: number; target: Element } | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const previous = saved.current;
    const root = document.scrollingElement ?? document.documentElement;
    const body = document.body;
    if (previous && previous.query === query && previous.age === age && previous.keyword === keyword) {
      previous.target.scrollTop = previous.top;
    } else {
      saved.current = null;
    }
    const remember = () => {
      const target = body.scrollTop ? body : root;
      saved.current = { query, age, keyword, target, top: target.scrollTop };
    };
    // 首次进入无需同步读取布局，用户滚动后再记录位置。
    document.addEventListener("scroll", remember);
    body.addEventListener("scroll", remember);
    return () => {
      document.removeEventListener("scroll", remember);
      body.removeEventListener("scroll", remember);
    };
  }, [active, query, age, keyword]);
}
