import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import "./ResizableModal.css";

type ResizeDirection = "n" | "e" | "s" | "w" | "nw" | "ne" | "sw" | "se";

type ResizableModalProps = {
  children: ReactNode;
  disabled?: boolean;
  /** 根据当前弹窗宽度返回布局标识，例如 single/double/three/four。 */
  getLayout?: (width: number) => string;
  /** 布局标识写入的属性名，默认是 data-modal-layout。 */
  layoutAttribute?: string;
  h5Breakpoint?: number;
  minWidth?: number;
  minHeight?: number;
};

function positionInViewport(modal: HTMLElement, left: number, top: number, width: number, height: number) {
  const x = Math.max(0, Math.min(left, window.innerWidth - width));
  const y = Math.max(0, Math.min(top, window.innerHeight - height));
  modal.style.left = x + "px";
  modal.style.top = y + "px";
}

/** 可拖动、可四边/四角缩放的通用弹窗外壳。 */
export function ResizableModal({
  children,
  disabled = false,
  getLayout,
  layoutAttribute = "data-modal-layout",
  h5Breakpoint = 640,
  minWidth = 520,
  minHeight = 360,
}: ResizableModalProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const widthVariable = "--resizable-modal-width";
  const heightVariable = "--resizable-modal-height";

  useEffect(() => {
    const shell = shellRef.current;
    const modal = shell?.closest<HTMLElement>(".ant-modal");
    if (!modal) return;

    const syncLayout = () => {
      if (!getLayout) return;
      const resizedWidth = Number.parseFloat(modal.style.getPropertyValue(widthVariable));
      const width = Number.isFinite(resizedWidth) ? resizedWidth : modal.getBoundingClientRect().width;
      modal.setAttribute(layoutAttribute, getLayout(width));
    };
    syncLayout();
    const observer = new ResizeObserver(syncLayout);
    observer.observe(modal);
    return () => observer.disconnect();
  }, [getLayout, layoutAttribute]);

  useEffect(() => {
    const modal = shellRef.current?.closest<HTMLElement>(".ant-modal");
    if (!modal || disabled) return;
    const keepInside = () => {
      if (modal.style.position !== "fixed") return;
      const { left, top, width, height } = modal.getBoundingClientRect();
      if (width && height) positionInViewport(modal, left, top, width, height);
    };
    const observer = new ResizeObserver(keepInside);
    observer.observe(modal);
    window.addEventListener("resize", keepInside);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", keepInside);
    };
  }, [disabled]);

  const isH5 = () => window.matchMedia(`(max-width: ${h5Breakpoint}px)`).matches;

  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), [disabled]);

  // 第一次移动立即响应。同帧只保留最后一次后续移动，松手时补齐末次坐标。
  const trackPointer = (id: number, apply: (event: globalThis.PointerEvent) => void) => {
    release.current?.();
    let frame: number | undefined;
    let pending: globalThis.PointerEvent | undefined;
    const flush = () => {
      frame = undefined;
      if (pending) apply(pending);
      pending = undefined;
    };
    const move = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== id) return;
      if (frame === undefined) {
        apply(event);
        frame = window.requestAnimationFrame(flush);
      } else {
        event.preventDefault();
        pending = event;
      }
    };
    const finish = (event: globalThis.PointerEvent) => {
      if (event.pointerId !== id) return;
      stop();
      if (event.type === "pointerup") flush();
    };
    const stop = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", stop);
      release.current = null;
    };
    release.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("blur", stop);
  };

  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (isH5() || event.pointerType !== "mouse" || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("input, textarea, button, [role='combobox'], .ant-select, .ant-picker, .resizable-modal__resize-handle")) return;
    const shell = shellRef.current;
    const modal = shell?.closest<HTMLElement>(".ant-modal");
    if (!shell || !modal) return;

    const initial = modal.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;
    const move = (moveEvent: globalThis.PointerEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      if (!dragging && Math.hypot(deltaX, deltaY) < 6) return;
      dragging = true;
      moveEvent.preventDefault();
      modal.style.position = "fixed";
      positionInViewport(modal, initial.left + deltaX, initial.top + deltaY, initial.width, initial.height);
      modal.style.margin = "0";
      modal.style.transform = "none";
    };
    trackPointer(event.pointerId, move);
  };

  const startResize = (event: PointerEvent<HTMLElement>, direction: ResizeDirection) => {
    if (isH5() || event.button !== 0) return;
    const shell = shellRef.current;
    const modal = shell?.closest<HTMLElement>(".ant-modal");
    if (!shell || !modal) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const initial = modal.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const widthFloor = Math.min(minWidth, window.innerWidth - 32);
    const widthCeiling = Math.max(widthFloor, window.innerWidth - 32);
    const heightCeiling = Math.max(1, window.innerHeight - 32);
    const move = (moveEvent: globalThis.PointerEvent) => {
      moveEvent.preventDefault();
      const deltaX = moveEvent.clientX - startX;
      const deltaY = moveEvent.clientY - startY;
      const fromWest = direction.includes("w");
      const fromNorth = direction.includes("n");
      const width = Math.min(widthCeiling, Math.max(widthFloor, initial.width + (fromWest ? -deltaX : deltaX)));
      const height = Math.min(heightCeiling, Math.max(minHeight, initial.height + (fromNorth ? -deltaY : deltaY)));
      const left = fromWest ? initial.left + initial.width - width : initial.left;
      const top = fromNorth ? initial.top + initial.height - height : initial.top;

      modal.style.position = "fixed";
      positionInViewport(modal, left, top, width, height);
      modal.style.margin = "0";
      modal.style.transform = "none";
      modal.style.setProperty(widthVariable, `${width}px`);
      modal.style.setProperty(heightVariable, `${height}px`);
      if (getLayout) modal.setAttribute(layoutAttribute, getLayout(width));
    };
    trackPointer(event.pointerId, move);
  };

  return (
    <div ref={shellRef} className={disabled ? undefined : "resizable-modal__drag-shell"} onPointerDown={disabled ? undefined : startDrag}>
      {children}
      {!disabled && (["n", "e", "s", "w", "nw", "ne", "sw", "se"] as ResizeDirection[]).map((direction) => (
        <span
          key={direction}
          aria-hidden="true"
          className={`resizable-modal__resize-handle resizable-modal__resize-handle--${direction}`}
          onPointerDown={(event) => startResize(event, direction)}
        />
      ))}
    </div>
  );
}
