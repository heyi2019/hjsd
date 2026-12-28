import type { PointerEvent } from "react";

const orderTrigger = [
  '[data-field-key="order_no"] button',
  'a[href*="/business/ledger/"]',
  ".report-value-link",
  "button.funds-order-link",
  "button.orders-h5-row__main",
  "button.inventory-h5-row__main",
].join(",");

// 部分手机在触摸结束后才应用 :active。沿用浏览器的触摸捕获，滚动取消时立即清除。
export function showOrderPress(event: PointerEvent<HTMLElement>) {
  if (!event.isPrimary || event.pointerType !== "touch" || !(event.target instanceof Element)) return;
  const trigger = event.target.closest<HTMLElement>(orderTrigger);
  if (!trigger || trigger.matches(":disabled")) return;
  trigger.dataset.orderPressed = "";
  const release = () => {
    delete trigger.dataset.orderPressed;
    trigger.removeEventListener("pointerup", release);
    trigger.removeEventListener("pointercancel", release);
    trigger.removeEventListener("lostpointercapture", release);
  };
  trigger.addEventListener("pointerup", release);
  trigger.addEventListener("pointercancel", release);
  trigger.addEventListener("lostpointercapture", release);
}
