import { Alert, Input, Space, Switch, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type WechatBusinessRule, type WechatLeadRules } from "../../shared/api/wechat.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";
import { useSession } from "../../shared/state/session";
import { PermissionButton } from "../../shared/ui/PermissionButton";
import { HelpHint } from "../../shared/ui/HelpHint";

type DraftRule = Omit<WechatBusinessRule, "keywords"> & { keywordText: string; persisted: boolean };
const asDrafts = (rules: WechatBusinessRule[]): DraftRule[] => rules.map(({ keywords, ...rule }) => ({ ...rule, keywordText: keywords.join("，"), persisted: true }));

export function WechatLeadRulesSettings() {
  const { can } = useSession();
  const canConfigure = can("option-set.manage") && can("wechat.read") && can("wechat.manage");
  const [saved, setSaved] = useState<WechatLeadRules | null>(null);
  const [rows, setRows] = useState<DraftRule[]>([]);
  const [error, setError] = useState("");
  const request = useLatestRequest();
  const action = useAsyncAction();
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
  return <section aria-label="获客分类规则" className="ui-stack">
    <span><Typography.Text strong>获客分类规则</Typography.Text><HelpHint label="获客分类规则">编码以大写英文字母开头，可包含数字和下划线，保存后不可修改。关键词用逗号分隔，仅辅助判断，不直接代表客户意向；修改仅影响之后新建的分析任务，重新分析可能产生费用。已有分类可停用，历史结果保留原名称。</HelpHint></span>
    {error && <Alert type="error" showIcon message={error} action={<PermissionButton permission="wechat.read" onClick={() => void load()}>重新加载规则</PermissionButton>} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    {rows.map((row, index) => <Space key={`${index}-${saved?.business_types[index]?.code ?? "new"}`} wrap align="start">
      <Input aria-label={`分类编码 ${index + 1}`} placeholder="英文编码，如 RENT" maxLength={32} value={row.code} disabled={!canConfigure || action.pending || row.persisted} onChange={(event) => edit(index, { code: event.target.value })} />
      <Input aria-label={`分类名称 ${index + 1}`} placeholder="分类名称" maxLength={40} value={row.label} disabled={!canConfigure || action.pending} onChange={(event) => edit(index, { label: event.target.value })} />
      <Input aria-label={`分类关键词 ${index + 1}`} placeholder="关键词，用逗号分隔" maxLength={819} value={row.keywordText} disabled={!canConfigure || action.pending} onChange={(event) => edit(index, { keywordText: event.target.value })} />
      <Switch aria-label={`启用分类 ${index + 1}`} checked={row.enabled} disabled={!canConfigure || action.pending} onChange={(enabled) => edit(index, { enabled })} />
      {!row.persisted && <PermissionButton permission="option-set.manage" disabled={!canConfigure || action.pending} onClick={() => setRows((current) => current.filter((_, i) => i !== index))}>删除新分类</PermissionButton>}
    </Space>)}
    <Space wrap>
      <PermissionButton permission="option-set.manage" disabled={!saved || !canConfigure || action.pending || rows.length >= 50} onClick={() => setRows((current) => [...current, { code: "", label: "", enabled: true, keywordText: "", persisted: false }])}>新增业务分类</PermissionButton>
      <PermissionButton permission="option-set.manage" type="primary" disabled={!saved || !canConfigure} loading={action.pending} onClick={() => void save()}>保存获客规则</PermissionButton>
    </Space>
  </section>;
}
