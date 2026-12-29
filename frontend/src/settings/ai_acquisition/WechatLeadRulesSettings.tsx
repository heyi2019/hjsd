import { useAiDraft } from "@/settings/ai_configuration/AiDraftGuard";
import { ErrorBanner, HelpHint, PermissionButton } from "@/shared/ui";
import { Alert, Input, Space, Switch, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type WechatBusinessRule, type WechatLeadRules } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";
import "./WechatLeadRulesSettings.css";

type DraftRule = Omit<WechatBusinessRule, "keywords"> & { keywordText: string; persisted: boolean };
const asDrafts = (rules: WechatBusinessRule[]): DraftRule[] => rules.map(({ keywords, ...rule }) => ({ ...rule, keywordText: keywords.join("，"), persisted: true }));

export function WechatLeadRulesSettings() {
  const { can } = useSession();
  const canConfigure = can("option-set.ai") && can("wechat.read") && can("wechat.manage");
  const [saved, setSaved] = useState<WechatLeadRules | null>(null);
  const [rows, setRows] = useState<DraftRule[]>([]);
  const [error, setError] = useState("");
  const request = useLatestRequest();
  const action = useAsyncAction();
  const mobile = useH5Viewport();
  const actions = useRef<HTMLDivElement>(null);
  const [creation, setCreation] = useState(0);
  const hasDraft = rows.some(row => !row.persisted);
  const { firstField, triggerId } = useInlineEditorFocus(mobile, hasDraft ? String(creation) : null, action.pending, actions);
  const load = useCallback(async () => {
    const token = request.start(); setError("");
    try {
      const result = await wechatApi.leadRules();
      if (request.isCurrent(token)) { setSaved(result); setRows(asDrafts(result.business_types)); }
    } catch (err) { if (request.isCurrent(token)) setError(normalizeError(err).message); }
  }, [request]);
  useEffect(() => { void load(); }, [load]);
  const edit = (index: number, value: Partial<DraftRule>) => setRows((current) => current.map((row, i) => i === index ? { ...row, ...value } : row));
  const save = async () => {
    if (!saved || !canConfigure) return;
    setError("");
    const businessTypes = rows.map(({ code, label, enabled, keywordText }) => ({ code: code.trim(), label: label.trim(), enabled, keywords: keywordText.split(/[,，\n]/).map((value) => value.trim()).filter(Boolean) }));
    const token = request.current();
    await action.run(async () => {
      const result = await wechatApi.saveLeadRules(saved.revision, businessTypes);
      if (request.isCurrent(token)) { setSaved(result); setRows(asDrafts(result.business_types)); }
    });
  };
  useAiDraft("获客规则", !!saved && JSON.stringify(rows) !== JSON.stringify(asDrafts(saved.business_types)));
  return <section aria-busy={!saved && !error} aria-label="获客分类规则" className="ui-stack wechat-lead-rules">
    <span><HelpHint label="获客分类规则" text={<Typography.Text strong>获客分类规则</Typography.Text>}>编码以大写英文字母开头，可包含数字和下划线，保存后不可修改。关键词用逗号分隔，仅辅助判断，不直接代表客户意向；修改仅影响之后新建的分析任务，重新分析可能产生费用。已有分类可停用，历史结果保留原名称。</HelpHint></span>
    {error && <ErrorBanner error={{ message: error }} retryPermission="wechat.read" retryText="重新加载规则" onRetry={() => void load()} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    {!mobile && rows.length > 0 && <div className="wechat-lead-rules__head" aria-hidden>
      <span>分类编码</span><span>分类名称</span><span>关键词</span>
      <span className="wechat-lead-rules__enabled-label">启用</span>
      {hasDraft && <span className="wechat-lead-rules__action-label">操作</span>}
    </div>}
    {rows.map((row, index) => <Space className="wechat-lead-rules__row" key={`${index}-${saved?.business_types[index]?.code ?? "new"}`} wrap align="start">
      <Input ref={!row.persisted && index === rows.length - 1 ? firstField : undefined} aria-label={`分类编码 ${index + 1}`} placeholder="英文编码，如 RENT" maxLength={32} value={row.code} disabled={!canConfigure || action.pending || row.persisted} onChange={(event) => edit(index, { code: event.target.value })} />
      <Input aria-label={`分类名称 ${index + 1}`} placeholder="分类名称" maxLength={40} value={row.label} disabled={!canConfigure || action.pending} onChange={(event) => edit(index, { label: event.target.value })} />
      <Input aria-label={`分类关键词 ${index + 1}`} placeholder="关键词，用逗号分隔" maxLength={819} value={row.keywordText} disabled={!canConfigure || action.pending} onChange={(event) => edit(index, { keywordText: event.target.value })} />
      <Switch aria-label={`启用分类 ${index + 1}`} checked={row.enabled} disabled={!canConfigure || action.pending} onChange={(enabled) => edit(index, { enabled })} />
      {!row.persisted && <PermissionButton permission="option-set.ai" danger={!mobile} disabled={!canConfigure || action.pending} onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>删除新分类</PermissionButton>}
    </Space>)}
    <Space ref={actions} wrap className="wechat-lead-rules__actions">
      <PermissionButton permission="option-set.ai" id={triggerId(String(creation))} disabled={!saved || !canConfigure || action.pending || rows.length >= 50} onClick={() => {
        setCreation(current => current + 1);
        setRows((current) => [...current, { code: "", label: "", enabled: true, keywordText: "", persisted: false }]);
      }}>新增业务分类</PermissionButton>
      <PermissionButton permission="option-set.ai" type="primary" disabled={!saved || !canConfigure} loading={action.pending} onClick={() => void save()}>保存获客规则</PermissionButton>
    </Space>
  </section>;
}
