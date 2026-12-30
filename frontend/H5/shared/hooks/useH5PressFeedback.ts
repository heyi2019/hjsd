import { useEffect } from "react";

// 触屏浏览器可能到松手时才应用 :active。只更新当前控件，不拦截滚动和原生点击。
export function useH5PressFeedback() {
  useEffect(() => {
    let pressed: HTMLElement | null = null;
    let pointerId: number | undefined;
    function clear() {
      pressed?.removeAttribute("data-touch-pressed");
      pressed = null;
      pointerId = undefined;
    }
    function start(event: PointerEvent) {
      if (event.pointerType !== "touch") return;
      clear();
      if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return;
      const target = event.target.closest<HTMLElement>(
        ".nav-item:enabled, .ant-tabs-tab:not(.ant-tabs-tab-disabled), .h5-card-trigger:enabled, button.h5-card-button:enabled, button[data-press-feedback]:enabled",
      );
      if (!target || event.target.closest('[aria-disabled="true"], .ant-tabs-tab-remove')) return;
      pressed = target.closest<HTMLElement>(".h5-card-button--linked") ?? target;
      pointerId = event.pointerId;
      pressed.setAttribute("data-touch-pressed", "");
    }
    function end(event: PointerEvent) {
      if (event.pointerId === pointerId) clear();
    }
    document.addEventListener("pointerdown", start, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clear();
      document.removeEventListener("pointerdown", start, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, []);
}
