import { useAiDraft } from "@/settings/ai_configuration/AiDraftGuard";
import { ErrorBanner, HelpHint, PermissionButton } from "@/shared/ui";
import { Alert, Space, Switch, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type RecognitionSettings } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";

export function WechatRecognitionSettings({ onChange }: { onChange?: (settings: RecognitionSettings) => void }) {
  const { can } = useSession();
  const canConfigure = can("option-set.ai") && can("wechat.read") && can("wechat.manage");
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
  useAiDraft("识别设置", !!saved && !!draft && (saved.voice_enabled !== draft.voice_enabled || saved.image_enabled !== draft.image_enabled));
  return <section aria-label="识别设置" className="ui-stack ai-acquisition-setting">
    <HelpHint label="识别设置" text={<Typography.Text strong>识别设置</Typography.Text>}>语音转写和图片识别分别保存开关状态。开启后分析对应消息可能产生模型调用费用。</HelpHint>
    {error && <ErrorBanner error={{ message: error }} retryPermission="wechat.read" onRetry={() => void load()} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    <Space wrap>
      <span>语音转写 <Switch aria-label="语音转写" checked={draft?.voice_enabled ?? false} disabled={!draft || !canConfigure || action.pending} onChange={(value) => setDraft((old) => old && { ...old, voice_enabled: value })} /> {!draft || !saved ? "未加载" : draft.voice_enabled !== saved.voice_enabled ? `${draft.voice_enabled ? "开启" : "关闭"}（未保存）` : draft.voice_enabled ? "已开启" : "已关闭"}</span>
      <span>图片识别 <Switch aria-label="图片识别" checked={draft?.image_enabled ?? false} disabled={!draft || !canConfigure || action.pending} onChange={(value) => setDraft((old) => old && { ...old, image_enabled: value })} /> {!draft || !saved ? "未加载" : draft.image_enabled !== saved.image_enabled ? `${draft.image_enabled ? "开启" : "关闭"}（未保存）` : draft.image_enabled ? "已开启" : "已关闭"}</span>
      <PermissionButton permission="option-set.ai" disabled={!draft || !saved || !canConfigure} loading={action.pending} onClick={() => void save()}>保存识别设置</PermissionButton>
    </Space>
  </section>;
}
