import { useAiDraft } from "@/settings/ai_configuration/AiDraftGuard";
import { ErrorBanner, HelpHint, PermissionButton } from "@/shared/ui";
import { Alert, InputNumber, Space, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";

export function WechatCollectorSessionSettings() {
  const { can } = useSession();
  const canConfigure = can("option-set.ai") && can("wechat.read") && can("wechat.manage");
  const [saved, setSaved] = useState<number | null>(null);
  const [hours, setHours] = useState<number | null>(null);
  const [error, setError] = useState("");
  const request = useLatestRequest();
  const action = useAsyncAction();
  const load = useCallback(async () => {
    const token = request.start(); setError("");
    try { const result = await wechatApi.collectorSettings(); if (request.isCurrent(token)) { setSaved(result.hours); setHours(result.hours); } }
    catch (err) { if (request.isCurrent(token)) setError(normalizeError(err).message); }
  }, [request]);
  useEffect(() => { void load(); }, [load]);
  const save = async () => {
    if (saved === null || hours === null || !Number.isInteger(hours) || hours < 1 || hours > 720) return;
    const token = request.current();
    await action.run(async () => { const result = await wechatApi.saveCollectorSettings(hours, saved); if (request.isCurrent(token)) { setSaved(result.hours); setHours(result.hours); } });
  };
  useAiDraft("登录有效期", saved !== null && hours !== saved);
  return <section aria-label="微信助手登录设置" className="ui-stack ai-acquisition-setting">
    <span><HelpHint label="微信助手登录有效期" text={<Typography.Text strong>微信助手登录有效期</Typography.Text>}>仅影响之后新登录的微信助手；ERP 网页登录期限不变。已签发的登录凭证按原期限到期。</HelpHint></span>
    {error && <ErrorBanner error={{ message: error }} retryPermission="wechat.read" onRetry={() => void load()} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    <Space wrap><InputNumber aria-label="微信助手登录有效期（小时）" min={1} max={720} precision={0} value={hours} disabled={saved === null || !canConfigure || action.pending} onChange={setHours} /> <Typography.Text>小时（1–720）</Typography.Text>
      <PermissionButton permission="option-set.ai" disabled={saved === null || hours === null || hours < 1 || hours > 720 || !canConfigure} loading={action.pending} onClick={() => void save()}>保存登录有效期</PermissionButton></Space>
  </section>;
}
