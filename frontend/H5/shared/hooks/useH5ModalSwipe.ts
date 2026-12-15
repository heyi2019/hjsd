import { useEffect } from "react";
import { useH5Viewport } from "./useH5Viewport";

const DIRECTION_SLOP = 10;
const OVERLAYS = ".ant-modal-wrap, .ant-drawer";
const OPEN_POPUPS = ".ant-select-open, .ant-picker-dropdown:not(.ant-picker-dropdown-hidden), .ant-dropdown:not(.ant-dropdown-hidden), .ant-popover:not(.ant-popover-hidden)";

function visible(element: Element) {
  const style = window.getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && !element.closest("[aria-hidden='true']");
}

function hasOpenPopup() {
  return Array.from(document.querySelectorAll(OPEN_POPUPS)).some(visible);
}

function topOverlay() {
  const overlays = Array.from(document.querySelectorAll<HTMLElement>(OVERLAYS))
    .filter((element) => visible(element) && !element.classList.contains("ant-drawer-hidden"))
    .sort((a, b) => (Number.parseInt(window.getComputedStyle(a).zIndex, 10) || 0) -
      (Number.parseInt(window.getComputedStyle(b).zIndex, 10) || 0));
  return overlays[overlays.length - 1];
}

function canSwipeFrom(target: Element, overlay: HTMLElement) {
  if (target.closest("input, textarea, select, button, [contenteditable='true']")) return false;
  for (let node: Element | null = target; node && node !== overlay; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth) return false;
  }
  return true;
}

export function useH5ModalSwipe() {
  const mobile = useH5Viewport();
  useEffect(() => {
    if (!mobile) return;
    let start: { id: number; x: number; y: number; overlay: HTMLElement } | null = null;
    const onStart = (event: TouchEvent) => {
      start = null;
      if (event.touches.length !== 1 || !(event.target instanceof Element)) return;
      const overlay = topOverlay();
      if (!overlay || !overlay.contains(event.target) || !canSwipeFrom(event.target, overlay) ||
          hasOpenPopup()) return;
      const touch = event.touches[0];
      start = { id: touch.identifier, x: touch.clientX, y: touch.clientY, overlay };
    };
    const onMove = (event: TouchEvent) => {
      if (!start || event.touches.length !== 1) { start = null; return; }
      const touch = event.touches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      // 一旦开始纵向滚动或向左滑，本次触摸就不再用于关闭弹窗。
      if (touch.identifier !== start.id || dx < -DIRECTION_SLOP || (Math.abs(dy) >= DIRECTION_SLOP && Math.abs(dy) >= Math.abs(dx))) {
        start = null;
        return;
      }
      if (dx > 30 && Math.abs(dy) < dx * 0.5 && event.cancelable) event.preventDefault();
    };
    const onEnd = (event: TouchEvent) => {
      if (!start) return;
      const gesture = start;
      start = null;
      const touch = Array.from(event.changedTouches).find((item) => item.identifier === gesture.id);
      if (!touch || touch.clientX - gesture.x < 80 || Math.abs(touch.clientY - gesture.y) > (touch.clientX - gesture.x) * 0.5) return;
      if (topOverlay() !== gesture.overlay || hasOpenPopup()) return;
      const close = gesture.overlay.querySelector<HTMLButtonElement>(".ant-modal-close, .ant-drawer-close, .ant-drawer-header .h5-drilldown-page__back");
      if (close && visible(close) && !close.disabled) close.click();
    };
    const onCancel = () => { start = null; };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onCancel);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
    };
  }, [mobile]);
}
