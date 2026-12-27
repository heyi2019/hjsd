import { ArrowLeftOutlined, ArrowRightOutlined, HolderOutlined } from "@ant-design/icons";
import { useScreenshotDrag } from "./useScreenshotDrag";
import { PermissionButton } from "@/shared/ui";

type Props = {
  index: number;
  count: number;
  disabled: boolean;
  onMove: (target: number) => void;
};

export function ScreenshotOrder({ index, count, disabled, onMove }: Props) {
  const drag = useScreenshotDrag(disabled ? undefined : onMove);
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
      {...drag}
    >{index + 1}</PermissionButton>
    <PermissionButton permission="artwork.use" size="small" disabled={disabled || index === count - 1}
      aria-label={`第${index + 1}张后移`} icon={<ArrowRightOutlined />} onClick={() => onMove(index + 1)} />
  </div>;
}
