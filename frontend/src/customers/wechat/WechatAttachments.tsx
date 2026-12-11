import { Alert, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { wechatApi } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { PermissionButton } from "../../shared/ui/PermissionButton";
import "./WechatMedia.css";

type Attachment = { id: number; filename: string; size: number };
const canPreview = (filename: string) => /\.(txt|pdf|mp4|webm)$/i.test(filename);
export function WechatAttachments({ messageId, emptyText = "附件尚未归档" }: { messageId: number; emptyText?: string }) {
  const [items, setItems] = useState<Attachment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ url: string; mime: string } | null>(null);
  const session = useRequestSession(messageId);
  const action = useAsyncAction();
  useEffect(() => {
    const token = session.start(); setItems([]); setLoaded(false); setError("");
    void wechatApi.attachments(messageId).then((data) => { if (session.isCurrent(token)) { setItems(data.items); setLoaded(true); } })
      .catch((err: unknown) => { if (session.isCurrent(token)) { setError(normalizeError(err).message); setLoaded(true); } });
  }, [messageId, session]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);
  const show = async (item: Attachment) => {
    const token = session.current();
    await action.run(async () => { const blob = await wechatApi.previewAttachment(item.id); const url = URL.createObjectURL(blob); if (session.isCurrent(token)) setPreview({ url, mime: blob.type }); else URL.revokeObjectURL(url); });
  };
  const download = async (item: Attachment) => {
    const token = session.current();
    await action.run(async () => { const blob = await wechatApi.downloadAttachment(item.id); if (session.isCurrent(token)) downloadBlob(blob, item.filename); });
  };
  return <div>
    {error && <Alert type="error" showIcon message={error} />}{action.error && <Alert type="error" showIcon message={action.error.message} />}
    {loaded && !error && !items.length && <Typography.Text type="secondary">{emptyText}</Typography.Text>}
    {items.map((item) => <Space key={item.id} wrap><span>{item.filename}（{item.size} 字节）</span>{canPreview(item.filename) && <PermissionButton permission="wechat.read" size="small" loading={action.pending} onClick={() => void show(item)}>预览 {item.filename}</PermissionButton>}<PermissionButton size="small" permission="wechat.export" loading={action.pending} onClick={() => void download(item)}>下载 {item.filename}</PermissionButton></Space>)}
    {preview && (preview.mime.startsWith("video/") ? <video className="wechat-media-image" controls src={preview.url} /> : <iframe className="wechat-media-preview" title="附件预览" sandbox="" src={preview.url} />)}
  </div>;
}
