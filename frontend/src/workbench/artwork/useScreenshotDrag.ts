import { useRef, type MouseEvent, type PointerEvent } from "react";

export function useScreenshotDrag(onMove?: (target: number) => void) {
  const start = useRef({ x: 0, y: 0 });
  const dragged = useRef(false);
  const target = useRef<HTMLElement | null>(null);

  function clearTarget() {
    target.current?.classList.remove("art-drop-target");
    target.current = null;
  }

  function track(event: PointerEvent<HTMLElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!dragged.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) < 5) return;
    dragged.current = true;
    clearTarget();
    const card = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-art-order]");
    if (!card || !card.parentElement?.contains(event.currentTarget) || card.contains(event.currentTarget)) return;
    target.current = card;
    card.classList.add("art-drop-target");
  }

  if (!onMove) return {};
  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      start.current = { x: event.clientX, y: event.clientY };
      dragged.current = false;
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: track,
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      track(event);
      const destination = target.current?.dataset.artOrder;
      clearTarget();
      if (destination !== undefined) onMove(Number(destination));
    },
    onLostPointerCapture: clearTarget,
    onPointerCancel: clearTarget,
    onClick(event: MouseEvent<HTMLElement>) {
      if (dragged.current && event.detail) event.preventDefault();
      dragged.current = false;
    },
  };
}
