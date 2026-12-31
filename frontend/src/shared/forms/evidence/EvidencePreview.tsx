import { useImageTapClose } from "@/shared/hooks/useImagePreview";
import { CloseOutlined, RotateLeftOutlined, RotateRightOutlined, SwapOutlined, ZoomInOutlined, ZoomOutOutlined } from "@ant-design/icons";
import { Image } from "antd";
import "./EvidencePreview.css";
import { AccountEvidenceVideo } from "./AccountEvidenceVideo";
import { isEvidenceVideo } from "./accountEvidence";

const minScale = 1;
const maxScale = 50;

export function EvidencePreview({ source, onClose }: { source: string; onClose: () => void }) {
  const imageRender = useImageTapClose(onClose);
  if (!source) return null;
  if (isEvidenceVideo(source)) return <AccountEvidenceVideo src={source} onClose={onClose} />;
  return <span hidden><Image src={source} alt="凭证图片" preview={{
    visible: true, imageRender, minScale, maxScale, rootClassName: "evidence-preview",
    onVisibleChange: visible => { if (!visible) onClose(); },
    closeIcon: <CloseOutlined aria-label="关闭凭证预览" />,
    toolbarRender: (_, { actions, transform }) => (
      <div className="evidence-preview-tools" role="group" aria-label="凭证图片操作">
        <button type="button" aria-label="上下翻转" onClick={actions.onFlipY}><SwapOutlined rotate={90} /></button>
        <button type="button" aria-label="左右翻转" onClick={actions.onFlipX}><SwapOutlined /></button>
        <button type="button" aria-label="向左旋转" onClick={actions.onRotateLeft}><RotateLeftOutlined /></button>
        <button type="button" aria-label="向右旋转" onClick={actions.onRotateRight}><RotateRightOutlined /></button>
        <button type="button" aria-label="缩小" disabled={transform.scale <= minScale} onClick={actions.onZoomOut}><ZoomOutOutlined /></button>
        <button type="button" aria-label="放大" disabled={transform.scale >= maxScale} onClick={actions.onZoomIn}><ZoomInOutlined /></button>
      </div>
    ),
  }} /></span>;
}
