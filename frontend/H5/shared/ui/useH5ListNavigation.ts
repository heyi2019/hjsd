import { h5ParentState, readH5Parent } from "./h5NavigationState";
import { useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export function useH5ListParent(listPath: string): string {
  const { state, search } = useLocation();
  return readH5Parent(state) ?? listPath + search;
}

export function useH5ListNavigation(detailPath: string | undefined) {
  const location = useLocation();
  const navigate = useNavigate();
  const position = useRef<{ key: string; documentTop: number; bodyTop: number; trigger: HTMLElement | null }>();

  useLayoutEffect(() => {
    const saved = position.current;
    if (!detailPath && saved?.key !== location.key) return;
    // 竖屏的 body 和横屏的文档可以独立滚动；返回时在历史导航完成后还原两层位置。
    const restore = () => {
      const root = document.scrollingElement ?? document.documentElement;
      root.scrollTo?.({ top: detailPath ? 0 : saved?.documentTop, behavior: "instant" });
      if (root !== document.body) document.body.scrollTo?.({ top: detailPath ? 0 : saved?.bodyTop, behavior: "instant" });
      if (!detailPath && saved?.trigger?.isConnected) saved.trigger.focus({ preventScroll: true });
    };
    restore();
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [detailPath, location.key]);

  return (pathname: string) => {
    const root = document.scrollingElement ?? document.documentElement;
    position.current = { key: location.key, documentTop: root.scrollTop, bodyTop: document.body.scrollTop,
      trigger: document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null };
    navigate({ pathname, search: location.search }, { state: h5ParentState(location.pathname, location.search) });
  };
}
