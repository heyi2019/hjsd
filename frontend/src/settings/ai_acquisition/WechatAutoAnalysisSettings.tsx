/** 微信获客 AI 设置目录（采集会话、自动分析、识别与线索规则、用量）的自动分析面板。 */
import { useAiDraft } from "@/settings/ai_configuration/AiDraftGuard";
import { ErrorBanner, HelpHint, PermissionButton } from "@/shared/ui";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Space, Switch, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type WechatRegistrationMode } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";
import "./WechatAutoAnalysisSettings.css";

export function WechatAutoAnalysisSettings({ onChange }: { onChange?: (enabled: boolean) => void }) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const canConfigure = can("option-set.ai") && can("wechat.read") && can("wechat.manage");
  const [saved, setSaved] = useState<boolean | null>(null);
  const [draft, setDraft] = useState(false);
  const [mode, setMode] = useState<WechatRegistrationMode>("OFF");
  const [savedMode, setSavedMode] = useState<WechatRegistrationMode>("OFF");
  const applySettings = useCallback((data: Awaited<ReturnType<typeof wechatApi.autoSettings>>) => {
    setSaved(data.auto_enabled);
    setDraft(data.auto_enabled);
    setMode(data.registration_mode ?? "OFF");
    setSavedMode(data.registration_mode ?? "OFF");
    onChange?.(data.auto_enabled);
  }, [onChange]);
  const [error, setError] = useState("");
  const request = useLatestRequest(); const action = useAsyncAction();
  const load = useCallback(async () => {
    const token = request.start(); setError("");
    try { const data = await wechatApi.autoSettings(); if (request.isCurrent(token)) applySettings(data); }
    catch (err) { if (request.isCurrent(token)) setError(normalizeError(err).message); }
  }, [request, applySettings]);
  useEffect(() => { void load(); }, [load]);
  const save = async () => {
    if (saved === null) return;
    const token = request.current();
    await action.run(async () => { const result = await wechatApi.saveAutoSettings(draft, saved, mode, savedMode); if (request.isCurrent(token)) applySettings(result); });
  };
  useAiDraft("自动分析", saved !== null && (saved !== draft || mode !== savedMode));
  const title = <span><HelpHint label="自动分析" text={<Typography.Text strong={!mobile}>自动分析</Typography.Text>}>微信助手运行并同步后执行，关闭后停止后续请求。</HelpHint></span>;
  const toggle = <Switch aria-label="自动分析" checked={draft} disabled={saved === null || !canConfigure || action.pending} onChange={setDraft} />;
  const status = <Typography.Text>{saved === null ? "未加载" : draft ? "已开启" : "已关闭"}</Typography.Text>;
  const registration = <span><HelpHint label="微信自动建档" text="微信自动建档">仅处理已授权同步且收到对方消息的业务私信。开启后，同一员工换微信时按对方标识匹配唯一有效档案。按意向建档需先完成综合分析。群聊不自动建档。</HelpHint></span>;
  const modeSelect = <select aria-label="微信自动建档" className="wechat-auto-analysis__registration-mode" value={mode}
    disabled={saved === null || !canConfigure || action.pending}
    onChange={(event) => setMode(event.target.value as WechatRegistrationMode)}>
    <option value="OFF">关闭</option>
    <option value="ALL">全部业务私信</option>
    <option value="LOW">低意向及以上</option>
    <option value="MEDIUM">中意向及以上</option>
    <option value="HIGH">仅高意向</option>
  </select>;
  const saveButton = <PermissionButton permission="option-set.ai" disabled={saved === null || !canConfigure} loading={action.pending} onClick={() => void save()}>保存自动分析设置</PermissionButton>;
  return <section aria-label="自动分析设置" className="ai-acquisition-setting">
    {!mobile && title}
    {error && <ErrorBanner error={{ message: error }} retryPermission="wechat.read" showIcon={false} onRetry={() => void load()} />}
    {action.error && <Alert type="error" message={action.error.message} />}
    {mobile ? <Space wrap>{title}{toggle}{status}{registration}{modeSelect}{saveButton}</Space> :
      <Space wrap><Space>{toggle}{status}</Space><Space>{registration}{modeSelect}</Space>{saveButton}</Space>}
  </section>;
}
