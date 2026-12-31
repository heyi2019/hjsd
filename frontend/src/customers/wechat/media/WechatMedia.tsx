import { H5Actions } from "@h5/shared/ui/H5Actions";
import { PermissionButton } from "@/shared/ui";
import { useImagePreview } from "@/shared/hooks/useImagePreview";
import { Alert, Image, Typography } from "antd";
import { useEffect, useState } from "react";
import { normalizeError } from "../../../shared/api/client";
import { downloadBlob } from "../../../shared/api/download";
import { wechatApi, type RecognitionSettings, type WechatMessage } from "../../../shared/api/wechat.api";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";
import "./WechatMedia.css";

type Item = { status: string; text: string | null };
type MediaProps = { message: WechatMessage; settings: RecognitionSettings | null; canManage: boolean; onRecognitionChanged?: () => void };

export function WechatMedia(props: MediaProps) {
  const { id, kind } = props.message;
  return <MessageMedia key={`${id}:${kind}`} {...props} />;
}

function MessageMedia({ message, settings, canManage, onRecognitionChanged }: MediaProps) {
  const preview = useImagePreview();
  const [mediaUrl, setMediaUrl] = useState("");
  const mediaAction = useAsyncAction();
  const [item, setItem] = useState<Item | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const session = useRequestSession(message.id);
  const action = useAsyncAction();
  const isVoice = message.kind === "voice";
  useEffect(() => {
    const token = session.start(); setItem(null); setLoaded(false); setError("");
    void wechatApi.recognition(message.id).then((value) => {
      if (session.isCurrent(token)) { setItem(isVoice ? value.voice : value.image); setLoaded(true); }
    }).catch((err: unknown) => { if (session.isCurrent(token)) { setError(normalizeError(err).message); setLoaded(true); } });
  }, [message.id, isVoice, session]);
  useEffect(() => () => { if (mediaUrl) URL.revokeObjectURL(mediaUrl); }, [mediaUrl]);
  const loadMedia = async () => {
    if (!isVoice && mediaUrl) { preview.onVisibleChange(true); return; }
    const token = session.current();
    await mediaAction.run(async () => {
      const blob = isVoice ? await wechatApi.voice(message.id) : await wechatApi.image(message.id);
      if (!session.isCurrent(token)) return;
      setMediaUrl(URL.createObjectURL(blob));
      if (!isVoice) preview.onVisibleChange(true);
    });
  };
  const download = async () => {
    const token = session.current();
    await mediaAction.run(async () => { const blob = isVoice ? await wechatApi.downloadVoice(message.id) : await wechatApi.downloadImage(message.id); if (session.isCurrent(token)) downloadBlob(blob, isVoice ? `语音-${message.id}.wav` : `图片-${message.id}`); });
  };
  const run = async () => {
    const token = session.current();
    await action.run(async () => { const result = isVoice ? await wechatApi.transcribe(message.id) : await wechatApi.recognizeImage(message.id); if (session.isCurrent(token)) { setItem({ status: result.status, text: result.text }); onRecognitionChanged?.(); } });
  };
  const enabled = isVoice ? settings?.voice_enabled : settings?.image_enabled;
  return <H5Actions as="div">
    {error && <Alert type="error" showIcon message={error} />}
    {mediaAction.error && <Alert type="error" showIcon message={mediaAction.error.message} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    {!settings ? <Typography.Text type="secondary">识别设置未加载</Typography.Text> : !enabled && <Typography.Text type="secondary">{isVoice ? "语音转写已关闭" : "图片识别已关闭"}</Typography.Text>}
    {loaded && !item && !error && <Typography.Text type="secondary">{isVoice ? "可播放或转写的语音尚未生成" : "可查看或识别的图片尚未生成"}</Typography.Text>}
    {item && <PermissionButton permission="wechat.read" size="small" loading={mediaAction.pending} onClick={() => void loadMedia()}>{isVoice ? "播放语音" : "查看图片"}</PermissionButton>}
    {item && <PermissionButton permission="wechat.export" size="small" loading={mediaAction.pending} onClick={() => void download()}>{isVoice ? "下载语音" : "下载图片"}</PermissionButton>}
    {mediaUrl && (isVoice ? <audio controls src={mediaUrl} /> : <Image preview={preview} src={mediaUrl} alt="微信聊天图片" className="wechat-media-image" />)}
    {item?.status === "FAILED" && <Typography.Text type="danger">识别失败，可重试</Typography.Text>}
    {item?.text && <p>{item.text}</p>}
    {enabled && canManage && item && <PermissionButton permission="wechat.manage" size="small" loading={action.pending} onClick={() => void run()}>{isVoice ? "转写语音" : "识别图片"}</PermissionButton>}
  </H5Actions>;
}
