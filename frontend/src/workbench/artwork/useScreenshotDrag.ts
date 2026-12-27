import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";

function scrollContainer(source: HTMLElement) {
  for (let parent = source.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  const root = document.scrollingElement ?? document.documentElement;
  return root.scrollHeight > root.clientHeight ? root : document.body;
}

function startDrag(source: HTMLElement) {
  const scroller = scrollContainer(source);
  const ghost = document.createElement("img");
  ghost.alt = "";
  ghost.className = "art-drag-preview";
  const image = source.querySelector("img");
  if (image) {
    ghost.src = image.src;
    document.body.append(ghost);
  }
  let target: HTMLElement | undefined;
  let frame = 0;
  let x = 0;
  let y = 0;

  function highlight() {
    const card = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-art-order]");
    const next = card && card !== source && card.parentElement === source.parentElement ? card : undefined;
    if (next === target) return;
    target?.classList.remove("art-drop-target");
    target = next;
    target?.classList.add("art-drop-target");
  }

  function scroll() {
    frame = 0;
    const bounds = scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
    const down = Math.max(0, y - Math.min(innerHeight, bounds.bottom) + 60);
    const up = Math.max(0, Math.max(0, bounds.top) + 60 - y);
    const delta = Math.max(-16, Math.min(16, (down - up) / 3));
    if (!delta) return;
    const before = scroller.scrollTop;
    scroller.scrollBy({ top: delta, behavior: "instant" });
    if (before === scroller.scrollTop) return;
    highlight();
    frame = requestAnimationFrame(scroll);
  }

  return {
    update(clientX: number, clientY: number) {
      x = clientX;
      y = clientY;
      ghost.style.transform = `translate3d(${x - 36}px, ${y - 44}px, 0)`;
      highlight();
      if (!frame) frame = requestAnimationFrame(scroll);
      return target?.dataset.artOrder;
    },
    stop() {
      cancelAnimationFrame(frame);
      target?.classList.remove("art-drop-target");
      ghost.remove();
    },
  };
}

export function useScreenshotDrag(onMove?: (target: number) => void) {
  const start = useRef({ x: 0, y: 0 });
  const dragged = useRef(false);
  const drag = useRef<ReturnType<typeof startDrag> | null>(null);
  const enabled = !!onMove;

  function stop() {
    drag.current?.stop();
    drag.current = null;
  }
  useEffect(() => stop, [enabled]);

  function track(event: PointerEvent<HTMLElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    if (!dragged.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) < 5) return;
    const source = event.currentTarget.closest<HTMLElement>("[data-art-order]");
    if (!source) return;
    dragged.current = true;
    drag.current ??= startDrag(source);
    return drag.current.update(event.clientX, event.clientY);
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
      const destination = track(event);
      stop();
      if (destination !== undefined) onMove(Number(destination));
    },
    onLostPointerCapture: stop,
    onPointerCancel: stop,
    onClick(event: MouseEvent<HTMLElement>) {
      if (dragged.current && event.detail) event.preventDefault();
      dragged.current = false;
    },
  };
}
