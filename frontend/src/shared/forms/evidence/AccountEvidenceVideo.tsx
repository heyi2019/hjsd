import { VideoCameraOutlined } from "@ant-design/icons";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useH5AdaptiveSheet } from "@h5/shared/hooks/useH5AdaptiveSheet";
import { useEffect, useRef } from "react";
import "./AccountEvidenceVideo.css";

export function AccountEvidenceVideo({ src, onClose }: { src: string; onClose: () => void }) {
  const mobile = useH5Viewport();
  const dialog = useRef<HTMLDialogElement>(null);
  useH5AdaptiveSheet(dialog, mobile);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog className="account-evidence-video h5-sheet-adaptive" ref={dialog} aria-label="凭证视频" onCancel={onClose}>
      {!mobile && <header><VideoCameraOutlined aria-hidden />凭证视频</header>}
      <video controls playsInline src={src} aria-label="播放凭证视频" />
      <div>
        <a href={src} download={`凭证.${src.startsWith("data:video/quicktime") ? "mov" : src.startsWith("data:video/webm") ? "webm" : "mp4"}`}>下载视频</a>
        <button type="button" onClick={onClose}>关闭预览</button>
      </div>
    </dialog>
  );
}
