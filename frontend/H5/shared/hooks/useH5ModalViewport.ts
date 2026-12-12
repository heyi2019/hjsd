import { useEffect } from "react";
import { useH5Viewport } from "./useH5Viewport";

/** 软键盘可能只缩小可视区域，布局视口仍保持原高。缩放时保留浏览器的平移行为。 */
export function useH5ModalViewport() {
  const mobile = useH5Viewport();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!mobile || !viewport) return;
    const style = document.documentElement.style;
    const clear = () => {
      style.removeProperty("--h5-modal-height");
      style.removeProperty("--h5-modal-top");
    };
    let frame = 0;
    const sync = () => {
      frame = 0;
      if (viewport.scale !== 1 || viewport.height <= 0 || viewport.height >= window.innerHeight - 1) {
        clear();
        return;
      }
      style.setProperty("--h5-modal-height", `${viewport.height}px`);
      style.setProperty("--h5-modal-top", `${Math.max(0, viewport.offsetTop)}px`);
      const field = document.activeElement;
      const body = field?.closest(".ant-modal-body");
      if (!field || !body || !field.matches("input, textarea, [contenteditable=true]")) return;
      const bounds = body.getBoundingClientRect();
      const input = field.getBoundingClientRect();
      if (input.bottom > bounds.bottom) body.scrollTop += input.bottom - bounds.bottom;
      else if (input.top < bounds.top) body.scrollTop -= bounds.top - input.top;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(sync);
    };
    schedule();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    document.addEventListener("focusin", schedule);
    return () => {
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      document.removeEventListener("focusin", schedule);
      cancelAnimationFrame(frame);
      clear();
    };
  }, [mobile]);
}
