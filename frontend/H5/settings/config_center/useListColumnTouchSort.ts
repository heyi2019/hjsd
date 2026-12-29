import { useEffect, useRef } from "react";

type SortActions = {
  startDrag: (key: string) => void;
  dropOn: (key: string) => void;
};

export function useListColumnTouchSort(enabled: boolean, scope: string, actions: SortActions) {
  const detail = useRef<HTMLDivElement>(null);
  const { startDrag, dropOn } = actions;
  useEffect(() => {
    const root = detail.current;
    if (!enabled || !root) return;
    let timer: number | undefined;
    let origin: Touch | undefined;
    let source: HTMLElement | null = null;
    let target: HTMLElement | null = null;
    const clear = () => {
      window.clearTimeout(timer);
      origin = undefined;
      source?.classList.remove("is-sorting");
      target?.classList.remove("is-sort-target");
      source = target = null;
    };
    const start = (event: TouchEvent) => {
      clear();
      if (event.touches.length !== 1 || !(event.target instanceof Element)) return;
      const row = event.target.closest('[data-field-key="label"], [data-field-key="sort_order"]')
        ?.closest<HTMLElement>("tr[data-row-key]");
      if (!row) return;
      origin = event.touches[0];
      timer = window.setTimeout(() => {
        source = row;
        row.classList.add("is-sorting");
      }, 400);
    };
    const move = (event: TouchEvent) => {
      if (!origin) return;
      if (event.touches.length !== 1) return clear();
      const { clientX: x, clientY: y } = event.touches[0];
      if (!source) {
        if (Math.hypot(x - origin.clientX, y - origin.clientY) > 8) clear();
        return;
      }
      if (!event.cancelable) return clear();
      event.preventDefault();
      target?.classList.remove("is-sort-target");
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("tr[data-row-key]");
      target = row && root.contains(row) && row !== source ? row : null;
      target?.classList.add("is-sort-target");
    };
    const finish = (event: TouchEvent) => {
      const from = source?.dataset.rowKey;
      const to = target?.dataset.rowKey;
      clear();
      if (!event.touches.length && from && to) {
        if (event.cancelable) event.preventDefault();
        startDrag(from);
        dropOn(to);
      }
    };
    root.addEventListener("touchstart", start, { passive: true });
    root.addEventListener("touchmove", move, { passive: false });
    root.addEventListener("touchend", finish);
    root.addEventListener("touchcancel", clear);
    return () => {
      clear();
      root.removeEventListener("touchstart", start);
      root.removeEventListener("touchmove", move);
      root.removeEventListener("touchend", finish);
      root.removeEventListener("touchcancel", clear);
    };
  }, [enabled, scope, startDrag, dropOn]);
  return detail;
}
