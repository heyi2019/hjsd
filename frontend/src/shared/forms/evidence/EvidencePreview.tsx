import { Image } from "antd";
import { AccountEvidenceVideo } from "./AccountEvidenceVideo";
import { isEvidenceVideo } from "./accountEvidence";

export function EvidencePreview({ source, onClose }: { source: string; onClose: () => void }) {
  if (!source) return null;
  if (isEvidenceVideo(source)) return <AccountEvidenceVideo src={source} onClose={onClose} />;
  return <span hidden><Image src={source} alt="凭证图片"
    preview={{ visible: true, onVisibleChange: visible => { if (!visible) onClose(); } }} /></span>;
}
