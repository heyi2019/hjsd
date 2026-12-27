import { useLayoutEffect, type RefObject } from "react";

// 取布局高度，避免入场动画的缩放和 offsetHeight 的整数舍入改变临界值。
function layoutHeight(node: HTMLElement) {
  const style = getComputedStyle(node);
  return (style.boxSizing === "border-box" && parseFloat(style.height)) || node.offsetHeight;
}

function positionSheet(wrap: HTMLElement, panel: HTMLElement) {
  const viewport = window.visualViewport;
  // 原生 dialog 自身就是内容面板，没有占满可视区的外壳。
  const available = wrap === panel
    ? (viewport?.scale === 1 ? viewport.height : window.innerHeight)
    : wrap.clientHeight;
  if (!available) return;
  const fits = () => {
    const height = layoutHeight(panel);
    return height > 0 && height * 3 < available;
  };
  // 底部展开后文字可能少换一行。此时沿用展开宽度居中，避免短窗留在底部或反复跳动。
  if (!wrap.hasAttribute("data-centered") && !fits()) return;
  wrap.dataset.centered = "";
  if (fits()) return;
  wrap.removeAttribute("data-centered");
  if (fits()) wrap.dataset.centered = "wide";
}

export function useH5AdaptiveSheet(root: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    let cleanup: (() => void) | undefined;
    function attach() {
      const target = root.current?.closest<HTMLElement>(".h5-sheet-adaptive");
      const panel = target?.matches("dialog") ? target :
        target?.querySelector<HTMLElement>(".ant-modal-content, .ant-drawer-content-wrapper");
      if (!target || !panel) return false;
      const position = () => positionSheet(target, panel);
      const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
      observer?.observe(panel, { box: "border-box" });
      if (panel !== target) observer?.observe(target);
      const viewport = panel === target || !observer ? window.visualViewport ?? window : null;
      viewport?.addEventListener("resize", position);
      position();
      cleanup = () => {
        observer?.disconnect();
        viewport?.removeEventListener("resize", position);
        target.removeAttribute("data-centered");
      };
      return true;
    }
    // 首次打开时 Portal 可能在下一次提交才挂载。
    const frame = attach() ? 0 : requestAnimationFrame(attach);
    return () => {
      cancelAnimationFrame(frame);
      cleanup?.();
    };
  }, [root, active]);
}
