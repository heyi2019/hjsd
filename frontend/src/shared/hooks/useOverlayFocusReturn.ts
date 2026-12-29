import { useCallback, useEffect, useRef } from "react";

/** 焦点归还：最近聚焦的「稳定」元素（不在临时浮层内）。
 *  下拉菜单项触发弹窗时，打开瞬间焦点停在菜单项，但菜单卸载后该节点消失，
 *  rc-dialog 的 focusTriggerAfterClose 因此失效、焦点落 body。
 *  此追踪器记录链路上的触发按钮（如「新建订单」），供弹窗关闭后补还。 */
type FocusTarget = { deref: () => HTMLElement | undefined };
const WeakTarget = (globalThis as typeof globalThis & {
  WeakRef?: new (element: HTMLElement) => FocusTarget;
}).WeakRef;
let lastStableFocusedElement: FocusTarget | null = null;
if (typeof document !== "undefined") {
  // 在真实控件间循环，避免 Tab 停在组件库的零尺寸边界节点。
  document.addEventListener("keydown", event => {
    if (event.key !== "Tab" || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
    const current = document.activeElement;
    const shell = current?.closest(".ant-modal,.ant-drawer");
    if (!shell) return;
    const dialog = shell.matches('[role="dialog"]') ? shell : shell.querySelector('[role="dialog"]');
    if (!dialog || !dialog.matches('[aria-modal="true"]')) return;
    const items = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href],button,input,textarea,select,summary,[tabindex],[contenteditable="true"]'
    )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled,[data-sentinel],.ant-modal > div[tabindex="0"]')
      && !el.closest('[inert],[aria-hidden="true"]') && el.getClientRects().length &&
      el.checkVisibility({checkVisibilityCSS:true}) && (el.offsetHeight || el.closest(".ant-segmented-item")));
    const first = items[0], last = items[items.length - 1];
    if (!first || (current !== shell && current !== dialog && current !== (event.shiftKey ? first : last)
        && !current?.matches('.ant-modal > div[tabindex="0"]'))) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }, true);
  document.addEventListener("focusin", (event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    // 弹层/下拉内的焦点是临时的，不作为归还目标。
    if (el.closest(".ant-dropdown, .ant-select-dropdown, .ant-picker-dropdown, .ant-popover, .ant-modal-wrap, .ant-drawer")) return;
    // 已移除的入口不应让整个旧页面一直存活。旧浏览器仍保留焦点归还能力。
    lastStableFocusedElement = WeakTarget ? new WeakTarget(el) : { deref: () => el };
  }, true);
}

/** 按每次打开记录入口。条件卸载和保留实例的关闭动画都可归还焦点。 */
export function useOverlayFocusReturn(open: boolean) {
  const trigger = useRef<FocusTarget | null>(null);
  const restore = useCallback(() => {
    const target = trigger.current?.deref();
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
