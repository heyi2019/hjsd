import { Alert, Space, Switch, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";
import { PermissionButton } from "../../shared/ui/PermissionButton";
import { HelpHint } from "../../shared/ui/HelpHint";

export function WechatAutoAnalysisSettings({ onChange }: { onChange?: (enabled: boolean) => void }) {
  const { can } = useSession();
  const canConfigure = can("option-set.manage") && can("wechat.read") && can("wechat.manage");
  const [saved, setSaved] = useState<boolean | null>(null);
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState("");
  const request = useLatestRequest(); const action = useAsyncAction();
  const load = useCallback(async () => {
    const token = request.start(); setError("");
    try { const data = await wechatApi.autoSettings(); if (request.isCurrent(token)) { setSaved(data.auto_enabled); setDraft(data.auto_enabled); onChange?.(data.auto_enabled); } }
    catch (err) { if (request.isCurrent(token)) setError(normalizeError(err).message); }
  }, [request, onChange]);
  useEffect(() => { void load(); }, [load]);
  const save = async () => {
    if (saved === null) return;
    const token = request.current();
    await action.run(async () => { const result = await wechatApi.saveAutoSettings(draft, saved); if (request.isCurrent(token)) { setSaved(result.auto_enabled); setDraft(result.auto_enabled); onChange?.(result.auto_enabled); } });
  };
  return <section aria-label="自动分析设置">
    {error && <Alert type="error" message={error} action={<PermissionButton permission="wechat.read" onClick={() => void load()}>重新加载</PermissionButton>} />}
    {action.error && <Alert type="error" message={action.error.message} />}
    <Space wrap><span><Typography.Text>自动分析</Typography.Text><HelpHint label="自动分析">采集助手运行并同步后执行，关闭后停止后续请求。</HelpHint></span><Switch aria-label="自动分析" checked={draft} disabled={saved === null || !canConfigure || action.pending} onChange={setDraft} />
      <Typography.Text>{saved === null ? "未加载" : saved ? "已开启" : "已关闭"}</Typography.Text>
      <PermissionButton permission="option-set.manage" disabled={saved === null || !canConfigure} loading={action.pending} onClick={() => void save()}>保存自动分析设置</PermissionButton>
    </Space>
  </section>;
}
