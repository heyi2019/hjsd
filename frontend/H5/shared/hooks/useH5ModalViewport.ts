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
    let observed: Element | null = null;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedule());
    const watch = (item: Element | null) => {
      if (item === observed) return;
      observer?.disconnect();
      observed = item;
      if (item) observer?.observe(item);
    };
    const sync = () => {
      frame = 0;
      if (viewport.scale !== 1 || viewport.height <= 0 || viewport.height >= window.innerHeight - 1) {
        watch(null);
        clear();
        return;
      }
      style.setProperty("--h5-modal-height", `${viewport.height}px`);
      style.setProperty("--h5-modal-top", `${Math.max(0, viewport.offsetTop)}px`);
      const field = document.activeElement;
      const body = field?.closest(".ant-modal-body");
      if (!field || !body || !field.matches("input, textarea, [contenteditable=true]")) {
        watch(null);
        return;
      }
      const item = field.closest(".h5-create-form .business-registration-form .ant-form-item");
      watch(item);
      const bounds = body.getBoundingClientRect();
      // 输入框优先。空间允许时连同校验提示和紧随末行的操作一起露出。
      const input = (item?.querySelector(".ant-form-item-control-input") ?? field).getBoundingClientRect();
      const row = item?.getBoundingClientRect();
      const submit = item?.closest("form")?.querySelector(".h5-form-submit")?.getBoundingClientRect();
      let bottom = input.bottom;
      if (row && row.bottom - input.top <= bounds.height) {
        bottom = Math.max(bottom, row.bottom);
        if (submit && submit.top >= row.bottom && submit.top - row.bottom <= 16 && submit.bottom - input.top <= bounds.height) {
          bottom = submit.bottom;
        }
      }
      if (input.top < bounds.top) body.scrollTop -= bounds.top - input.top;
      else if (bottom > bounds.bottom) body.scrollTop += bottom - bounds.bottom;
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
      observer?.disconnect();
      cancelAnimationFrame(frame);
      clear();
    };
  }, [mobile]);
}
