import { ArrowLeftOutlined, ArrowRightOutlined, HolderOutlined } from "@ant-design/icons";
import { useRef, type PointerEvent } from "react";
import { PermissionButton } from "@/shared/ui";

type Props = {
  index: number;
  count: number;
  disabled: boolean;
  onMove: (target: number) => void;
};

export function ScreenshotOrder({ index, count, disabled, onMove }: Props) {
  const target = useRef<HTMLElement | null>(null);

  function clearTarget() {
    target.current?.classList.remove("art-drop-target");
    target.current = null;
  }

  function track(event: PointerEvent<HTMLElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    clearTarget();
    const card = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-art-order]");
    if (!card || !card.parentElement?.contains(event.currentTarget) || card.contains(event.currentTarget)) return;
    target.current = card;
    card.classList.add("art-drop-target");
  }

  return <div className="art-order">
    <PermissionButton permission="artwork.use" size="small" disabled={disabled || index === 0}
      aria-label={`第${index + 1}张前移`} icon={<ArrowLeftOutlined />} onClick={() => onMove(index - 1)} />
    <PermissionButton permission="artwork.use" size="small" disabled={disabled}
      className="art-order-handle" aria-label={`拖动第${index + 1}张排序`} title="拖动排序，也可按左右方向键"
      icon={<HolderOutlined />}
      onKeyDown={event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        onMove(index + (event.key === "ArrowLeft" ? -1 : 1));
      }}
      onPointerDown={event => {
        if (event.isPrimary && event.button === 0 && !disabled) event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={track}
      onPointerUp={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        track(event);
        const destination = target.current?.dataset.artOrder;
        clearTarget();
        if (destination !== undefined) onMove(Number(destination));
      }}
      onLostPointerCapture={clearTarget}
      onPointerCancel={clearTarget}
    >{index + 1}</PermissionButton>
    <PermissionButton permission="artwork.use" size="small" disabled={disabled || index === count - 1}
      aria-label={`第${index + 1}张后移`} icon={<ArrowRightOutlined />} onClick={() => onMove(index + 1)} />
  </div>;
}
