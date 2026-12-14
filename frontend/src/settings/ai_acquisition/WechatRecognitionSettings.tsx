import { PermissionButton } from "@/shared/ui";
import { Alert, Space, Switch, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type RecognitionSettings } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";

export function WechatRecognitionSettings({ onChange }: { onChange?: (settings: RecognitionSettings) => void }) {
  const { can } = useSession();
  const canConfigure = can("option-set.manage") && can("wechat.read") && can("wechat.manage");
  const [saved, setSaved] = useState<RecognitionSettings | null>(null);
  const [draft, setDraft] = useState<RecognitionSettings | null>(null);
  const [error, setError] = useState("");
  const request = useLatestRequest();
  const action = useAsyncAction();
  const load = useCallback(async () => {
    const token = request.start(); setError("");
    try { const result = await wechatApi.recognitionSettings(); if (request.isCurrent(token)) { setSaved(result); setDraft(result); onChange?.(result); } }
    catch (err) { if (request.isCurrent(token)) setError(normalizeError(err).message); }
  }, [request, onChange]);
  useEffect(() => { void load(); }, [load]);
  const save = async () => {
    if (!draft || !saved) return;
    const token = request.current();
    await action.run(async () => { const result = await wechatApi.saveRecognitionSettings(draft, saved); if (request.isCurrent(token)) { setSaved(result); setDraft(result); onChange?.(result); } });
  };
  return <section aria-label="识别设置" className="ui-stack ai-acquisition-setting">
    <Typography.Text strong>识别设置</Typography.Text>
    {error && <Alert type="error" showIcon message={error} action={<PermissionButton permission="wechat.read" onClick={() => void load()}>重新加载</PermissionButton>} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    <Space wrap>
      <span>语音转写 <Switch aria-label="语音转写" checked={draft?.voice_enabled ?? false} disabled={!draft || !canConfigure || action.pending} onChange={(value) => setDraft((old) => old && { ...old, voice_enabled: value })} /> {!draft || !saved ? "未加载" : draft.voice_enabled !== saved.voice_enabled ? `${draft.voice_enabled ? "开启" : "关闭"}（未保存）` : draft.voice_enabled ? "已开启" : "已关闭"}</span>
      <span>图片识别 <Switch aria-label="图片识别" checked={draft?.image_enabled ?? false} disabled={!draft || !canConfigure || action.pending} onChange={(value) => setDraft((old) => old && { ...old, image_enabled: value })} /> {!draft || !saved ? "未加载" : draft.image_enabled !== saved.image_enabled ? `${draft.image_enabled ? "开启" : "关闭"}（未保存）` : draft.image_enabled ? "已开启" : "已关闭"}</span>
      <PermissionButton permission="option-set.manage" disabled={!draft || !saved || !canConfigure} loading={action.pending} onClick={() => void save()}>保存识别设置</PermissionButton>
    </Space>
  </section>;
}
