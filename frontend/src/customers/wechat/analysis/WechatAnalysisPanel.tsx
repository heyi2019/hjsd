import { formatWechatTime } from "../wechat-time";
import { copyText } from "@/shared/lib/clipboard";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";
import { HelpHint, PermissionButton } from "@/shared/ui";
import { Alert, Input, Space, Typography } from "antd";
import { useEffect, useId, useRef, useState } from "react";
import { normalizeError } from "../../../shared/api/client";
import { wechatApi, type WechatAnalysis, type WechatMessage } from "../../../shared/api/wechat.api";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../../shared/hooks/useLatestRequest";

function ReplyDraft({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  const [copied, setCopied] = useState(false);
  const action = useAsyncAction();
  const session = useRequestSession(initial);
  const copy = () => {
    const token = session.current();
    void action.run(async () => {
      await copyText(text.trim());
      if (session.isCurrent(token)) setCopied(true);
    });
  };
  return <section className="ui-stack" aria-label="AI 辅助回复">
    <Typography.Text strong>建议回复</Typography.Text>
    <Input.TextArea aria-label="建议回复" autoSize={{ minRows: 2, maxRows: 6 }} value={text}
      disabled={action.pending} onChange={(event) => {
        setText(event.target.value);
        setCopied(false);
        action.clearError();
      }} />
    <Space wrap>
      <PermissionButton permission="wechat.manage" loading={action.pending} disabled={!text.trim()} onClick={copy}>复制回复</PermissionButton>
      <Typography.Text type="secondary" role="status">{copied ? "已复制，请在微信核对收件人后粘贴发送" : "请核对内容，修改仅在当前窗口有效"}</Typography.Text>
    </Space>
    {action.error && <Alert type="warning" showIcon message="无法访问剪贴板，请手动选中回复并复制" />}
  </section>;
}

type Props = { conversationId: number; selectedIds: number[]; canManage: boolean; onConfirmed: () => void; displaySender: (sender: string) => string };
export function WechatAnalysisPanel({ conversationId, selectedIds, canManage, onConfirmed, displaySender }: Props) {
  const mobile = useH5Viewport();
  const fieldId = useId();
  const [items, setItems] = useState<WechatAnalysis[]>([]);
  const [error, setError] = useState("");
  const [evidence, setEvidence] = useState<{ analysisId: number; message: WechatMessage } | null>(null);
  const [evidenceError, setEvidenceError] = useState("");
  const [expandedEvidence, setExpandedEvidence] = useState<number[]>([]);
  const evidenceRequest = useRequestSession(conversationId);
  const pendingEvidence = useRef<{ analysisId: number; id: number; token: number }>();
  const [loadingEvidence, setLoadingEvidence] = useState<{ analysisId: number; id: number }>();
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const session = useRequestSession(conversationId);
  const action = useAsyncAction();
  useEffect(() => {
    const token = session.start(); setItems([]); setDrafts({}); setError(""); setEvidence(null); setEvidenceError(""); setLoadingEvidence(undefined); setExpandedEvidence([]); evidenceRequest.invalidate(); action.clearError();
    void wechatApi.analyses(conversationId).then((rows) => { if (session.isCurrent(token)) setItems(rows); })
      .catch((err: unknown) => { if (session.isCurrent(token)) setError(normalizeError(err).message); });
  }, [conversationId, session, evidenceRequest, action.clearError]);
  const analyze = async () => {
    const token = session.current();
    await action.run(async () => { const result = await wechatApi.analyze(conversationId, selectedIds); if (session.isCurrent(token)) setItems((rows) => [result, ...rows]); });
  };
  const confirm = async (item: WechatAnalysis) => {
    const token = session.current(); const summary = drafts[item.id] ?? item.manual_summary ?? item.summary;
    await action.run(async () => { const result = await wechatApi.confirm(item.id, summary, item.manual_summary); if (session.isCurrent(token)) { setItems((rows) => rows.map((row) => row.id === item.id ? { ...row, manual_summary: summary, manual_confirmed_by: result.manual_confirmed_by, manual_confirmed_at: result.manual_confirmed_at } : row)); onConfirmed(); } });
  };
  const showEvidence = async (analysisId: number, id: number) => {
    const pending = pendingEvidence.current;
    if (pending?.analysisId === analysisId && pending.id === id && evidenceRequest.isCurrent(pending.token)) return;
    const token = evidenceRequest.start();
    pendingEvidence.current = { analysisId, id, token };
    setLoadingEvidence({ analysisId, id });
    setEvidence(null);
    setEvidenceError("");
    try {
      const message = await wechatApi.message(conversationId, id);
      if (evidenceRequest.isCurrent(token)) setEvidence({ analysisId, message });
    } catch (err) {
      if (evidenceRequest.isCurrent(token)) setEvidenceError(normalizeError(err).message);
    } finally {
      if (evidenceRequest.isCurrent(token)) {
        pendingEvidence.current = undefined;
        setLoadingEvidence(undefined);
      }
    }
  };
  return <section aria-label="AI 分析" className="ui-stack">
    <Space wrap><Typography.Text>已选 {selectedIds.length} 条消息</Typography.Text><HelpHint label="分析" text={canManage ? <PermissionButton permission="wechat.manage" disabled={!selectedIds.length} loading={action.pending} onClick={() => void analyze()}>分析选中消息</PermissionButton> : "消息分析"}>所选消息将发送至 DeepSeek，可能产生费用。</HelpHint></Space>
    {error && <Alert type="error" showIcon message={error} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}
    {evidenceError && <Alert type="error" showIcon message={evidenceError} />}
    {items.filter((item) => item.kind !== "BATCH_SEGMENT").sort((a, b) => Number(b.kind === "BATCH_SUMMARY") - Number(a.kind === "BATCH_SUMMARY")).map((item) => <article key={item.id} className="wechat-analysis-card">
      <Typography.Text strong>{item.kind === "BATCH_SUMMARY" ? "整会话综合分析" : "AI 建议"}{item.status === "FAILED" ? " · 分析失败" : ""}</Typography.Text><p className="wechat-analysis-card__summary">{item.summary}</p>
      {canManage && item.status === "COMPLETE" && item.lead_data?.reply_draft && <ReplyDraft initial={item.lead_data.reply_draft} />}
      <H5Actions as="div" className="wechat-analysis-card__evidence"><Typography.Text type="secondary">依据消息（{item.evidence_ids.length}）</Typography.Text><Space wrap size={[4, 4]}>{item.evidence_ids.slice(0, expandedEvidence.includes(item.id) ? undefined : 5).map((id) => <PermissionButton permission="wechat.read" key={id} size="small" loading={loadingEvidence?.analysisId === item.id && loadingEvidence.id === id} onClick={() => void showEvidence(item.id, id)}>查看依据 {id}</PermissionButton>)}{item.evidence_ids.length > 5 && <PermissionButton permission="wechat.read" size="small" onClick={() => setExpandedEvidence((ids) => ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id])}>{expandedEvidence.includes(item.id) ? "收起依据" : `展开其余 ${item.evidence_ids.length - 5} 条依据`}</PermissionButton>}</Space></H5Actions>
      {evidence?.analysisId === item.id && <div className="wechat-analysis-card__source"><Typography.Text type="secondary">{formatWechatTime(new Date(evidence.message.sent_at * 1000))} {displaySender(evidence.message.sender)}</Typography.Text><p>{evidence.message.content}</p></div>}
      <Typography.Text type="secondary">{item.manual_summary !== null ? `已人工确认：${item.manual_confirmed_by ?? "未知"}${item.manual_confirmed_at ? ` · ${item.manual_confirmed_at.replace("T", " ")}` : ""}` : "尚未人工确认"}</Typography.Text>
      {!mobile && <label htmlFor={`${fieldId}-${item.id}`}>人工确认内容</label>}
      <Input.TextArea id={`${fieldId}-${item.id}`} autoSize={{ minRows: 2, maxRows: 6 }} disabled={!canManage} aria-label={`人工确认 ${item.id}`} value={drafts[item.id] ?? item.manual_summary ?? item.summary} onChange={(event) => setDrafts((old) => ({ ...old, [item.id]: event.target.value }))} />
      {canManage && item.status === "COMPLETE" && <PermissionButton permission="wechat.manage" loading={action.pending} onClick={() => void confirm(item)}>确认分析</PermissionButton>}
      {canManage && item.status === "COMPLETE" && <AiFeedback feature="acquisition" input="" output={item.summary}
        correction={(drafts[item.id] ?? item.manual_summary ?? item.summary) !== item.summary
          ? drafts[item.id] ?? item.manual_summary ?? undefined : undefined} />}
    </article>)}
  </section>;
}
