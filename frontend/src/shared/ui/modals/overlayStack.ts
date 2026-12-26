const OPEN_POPUPS = [
  ".ant-image-preview-wrap",
  "dialog.account-evidence-video[open]",
  ".ant-select-open",
  ".ant-picker-open",
  ".ant-picker-dropdown:not(.ant-picker-dropdown-hidden)",
  ".ant-cascader-open",
  ".ant-dropdown:not(.ant-dropdown-hidden)",
  ".ant-popover:not(.ant-popover-hidden)",
].join(", ");
export const OVERLAYS = ".ant-modal-wrap, .ant-drawer:not(.ant-drawer-hidden)";

export function isOverlayControlVisible(element: Element, style = getComputedStyle(element)) {
  return style.display !== "none" && style.visibility !== "hidden" && !element.closest("[aria-hidden='true']");
}

export function hasOpenPopup() {
  return Array.from(document.querySelectorAll(OPEN_POPUPS)).some(element => isOverlayControlVisible(element));
}

export function topOverlay() {
  let top: HTMLElement | undefined;
  let zIndex = -Infinity;
  for (const element of document.querySelectorAll<HTMLElement>(OVERLAYS)) {
    const style = getComputedStyle(element);
    if (!isOverlayControlVisible(element, style)) continue;
    const z = Number.parseInt(style.zIndex, 10) || 0;
    if (z >= zIndex) {
      top = element;
      zIndex = z;
    }
  }
  return top;
}
