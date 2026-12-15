import { useCallback, useEffect, useRef } from "react";

/** 焦点归还：最近聚焦的「稳定」元素（不在临时浮层内）。
 *  下拉菜单项触发弹窗时，打开瞬间焦点停在菜单项，但菜单卸载后该节点消失，
 *  rc-dialog 的 focusTriggerAfterClose 因此失效、焦点落 body。
 *  此追踪器记录链路上的触发按钮（如「新建订单」），供弹窗关闭后补还。 */
let lastStableFocusedElement: HTMLElement | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    // 弹层/下拉内的焦点是临时的，不作为归还目标。
    if (el.closest(".ant-dropdown, .ant-select-dropdown, .ant-picker-dropdown, .ant-popover, .ant-modal-wrap, .ant-drawer")) return;
    lastStableFocusedElement = el;
  }, true);
}

/** 按每次打开记录入口。条件卸载和保留实例的关闭动画都可归还焦点。 */
export function useOverlayFocusReturn(open: boolean) {
  const trigger = useRef<HTMLElement | null>(null);
  const restore = useCallback(() => {
    const target = trigger.current;
    if (!target) return;
    window.setTimeout(() => {
      if (target.isConnected && document.activeElement === document.body) {
        target.focus({ preventScroll: true });
      }
    }, 0);
  }, []);

  useEffect(() => {
    if (!open) return;
    trigger.current = lastStableFocusedElement;
    return restore;
  }, [open, restore]);
  return restore;
}
