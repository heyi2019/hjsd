import { useAiDraft } from "@/settings/ai_configuration/AiDraftGuard";
import { FixedForm } from "@/shared/ui/FixedForm";
import { findCrossGroupSimilar, type SimilarPair } from "./similar-samples";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { AiTrainingPanel } from "./AiTrainingPanel";
import { useTrainingPagination } from "./useTrainingPagination";
import { LibraryTransfer } from "@/settings/shared/LibraryTransfer";
import { Alert, Card, Form, Input, Space, Tabs, Empty } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useCallback, useEffect, useRef, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useInlineEditorFocus } from "@/shared/hooks/useInlineEditorFocus";
import "./AiFinderSamplesPanel.css";
import { aiFinderApi, type AiFinderEvaluation, type AiFinderSample } from "../../shared/api/aiFinder.api";
import { downloadBlob } from "../../shared/api/download";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { ConfirmButton, ErrorBanner, HelpHint, MoneyInput, PermissionButton, PermissionGate, Select } from "../../shared/ui";
import { moneyRules } from "../../shared/lib/validators";
import { appMessage } from "../../shared/ui/appFeedback";
import { AiFinderBatchEvaluation } from "./AiFinderBatchEvaluation";

type Values = { requirement: string; purpose: "train" | "validation" | "test"; game?: string; platform?: string; region?: string; price_min?: string | number | null; price_max?: string | number | null; keywords?: string; exclude_keywords?: string };
const words = (value?: string) => (value ?? "").split(/[，,、\n]/).map((x) => x.trim()).filter(Boolean);
const text = (value?: string) => value?.trim() || null;
const group = (purpose: AiFinderSample["purpose"]) => purpose === "train" ? "训练集" : purpose === "validation" ? "验证集" : "测试集";
const status = (value: AiFinderSample["status"]) => value === "approved" ? "已启用" : value === "pending" ? "未启用" : value === "rejected" ? "已停用" : "历史沿用";
export function AiFinderSamplesPanel() {
  const load = useCallback(() => aiFinderApi.samples.list(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const action = useAsyncAction();
  const session = useRequestSession("ai-finder-samples");
  const [form] = Form.useForm<Values>();
  const requirement = Form.useWatch("requirement", form);
  const [editing, setEditing] = useState<AiFinderSample | null | undefined>(undefined);
  const [evaluation, setEvaluation] = useState<AiFinderEvaluation | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const mobile = useH5Viewport();
  const editor = useRef<HTMLDivElement>(null);
  const { triggerId } = useInlineEditorFocus(mobile, editing === undefined ? null : editing?.id ?? "create",
    loading || action.pending || batchRunning, editor);
  const [similar, setSimilar] = useState<SimilarPair[] | null>(null);
  const [modified, setModified] = useState(false);
  useAiDraft("找号话术", editing !== undefined && modified);
  const locked = loading || !!error || action.pending || batchRunning || editing !== undefined;
  const samples = useTrainingPagination(data ?? [], "话术样本", locked);
  const comparisons = useTrainingPagination(similar ?? [], "相似话术", action.pending, "finder", 20);
  useEffect(() => { setSimilar(null); }, [data]);
  const open = (sample: AiFinderSample | null) => {
    session.start();
    setModified(false);
    action.clearError(); setEditing(sample); setEvaluation(null);
    form.resetFields();
    if (sample) form.setFieldsValue({ ...sample.expected, ...sample, purpose: sample.purpose === "eval" ? "test" : sample.purpose, game: sample.expected.game ?? "", platform: sample.expected.platform ?? "", region: sample.expected.region ?? "", keywords: sample.expected.keywords.join("，"), exclude_keywords: sample.expected.exclude_keywords.join("，") });
    else form.setFieldsValue({ purpose: "test" });
  };
  const save = async (value: Values) => {
    const priceMin = value.price_min == null || value.price_min === "" ? null : Number(value.price_min);
    const priceMax = value.price_max == null || value.price_max === "" ? null : Number(value.price_max);
    if (priceMin != null && priceMax != null && priceMin > priceMax) {
      form.setFields([{ name: "price_max", errors: ["最高预算不能低于最低预算"] }]); return;
    }
    const payload = { requirement: value.requirement.trim(), purpose: value.purpose, expected: {
      game: text(value.game), platform: text(value.platform), region: text(value.region),
      price_min: priceMin, price_max: priceMax,
      keywords: words(value.keywords), exclude_keywords: words(value.exclude_keywords),
    } };
    const token = session.start();
    await action.run(async () => {
      if (editing) await aiFinderApi.samples.update({ ...editing, ...payload });
      else await aiFinderApi.samples.create(payload);
      if (!session.isCurrent(token)) return;
      if (!editing) samples.setPage(1);
      setEditing(undefined); await reload();
    });
  };
  const suggest = async () => {
    const value = String(form.getFieldValue("requirement") || "").trim();
    if (!value || action.isPending() || batchRunning) return;
    const token = session.start();
    await action.run(async () => {
      const result = await aiFinderApi.samples.suggest(value);
      if (!session.isCurrent(token)) return;
      setModified(true);
      form.setFieldsValue({ game: result.game ?? "", platform: result.platform ?? "", region: result.region ?? "", price_min: result.price_min, price_max: result.price_max, keywords: result.keywords.join("，"), exclude_keywords: result.exclude_keywords.join("，") });
      appMessage.success("AI 已填写建议，请核对后保存");
    });
  };
  const exportSamples = async (purpose: "train" | "validation" | "test", label: string) => {
    if (action.isPending() || batchRunning) return;
    const token = session.start();
    await action.run(async () => {
      const fresh = await aiFinderApi.samples.list();
      if (!session.isCurrent(token)) return;
      const selected = fresh.filter((sample) => sample.purpose === purpose && sample.status === "approved");
      if (!selected.length) { appMessage.warning(`当前${label}没有已启用样本`); return; }
      const jsonl = selected.map(({ id, version, purpose: samplePurpose, requirement, expected }) => JSON.stringify({ id, version, purpose: samplePurpose, requirement, expected })).join("\n") + "\n";
      downloadBlob(new Blob([jsonl], { type: "application/x-ndjson;charset=utf-8" }), `AI找号_${label}.jsonl`);
    });
  };
  const cancelSimilarity = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelSimilarity.current?.(), [data]);

  const checkSimilar = async () => {
    if (action.isPending() || batchRunning) return;
    const token = session.start();
    setSimilar(null);
    comparisons.setPage(1);
    await action.run(async () => {
      const fresh = await aiFinderApi.samples.list();
      if (!session.isCurrent(token)) return;
      if (fresh.length < 500 || typeof Worker === "undefined") {
        setSimilar(findCrossGroupSimilar(fresh));
        return;
      }
      const worker = new Worker(new URL("./similar-samples.worker.ts", import.meta.url), { type: "module" });
      try {
        const pairs = await new Promise<SimilarPair[] | null>((resolve, reject) => {
          cancelSimilarity.current = () => { worker.terminate(); resolve(null); };
          worker.onmessage = event => resolve(event.data);
          worker.onerror = () => reject(new Error("相似话术检查失败，请重试"));
          worker.onmessageerror = () => reject(new Error("相似话术结果读取失败，请重试"));
          worker.postMessage(fresh);
        });
        if (pairs && session.isCurrent(token)) setSimilar(pairs);
      } finally {
        worker.terminate();
        cancelSimilarity.current = null;
      }
    });
  };
  const notices = <>
    <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
    <ErrorBanner error={action.error} />
  </>;
  const batch = <AiFinderBatchEvaluation samples={data ?? []} disabled={action.pending || editing !== undefined || loading || !!error} onRunningChange={setBatchRunning} />;
  const comparison = <>
    <PermissionButton permission="option-set.ai" disabled={loading || !!error || action.pending || batchRunning || editing !== undefined} onClick={() => void checkSimilar()}>检查跨组相似话术</PermissionButton>
    {similar && <section aria-label="跨组相似话术检查结果"><p>发现 {similar.length} 组可能相似的话术，按文字相似度提示，需人工判断；样本变化后请重新检查。</p>
      {comparisons.rows.map(({ first, second, score }) => <p key={`${first.id}-${second.id}`}>{group(first.purpose)}（{status(first.status)}）：{first.requirement}；{group(second.purpose)}（{status(second.status)}）：{second.requirement}（相似度 {Math.round(score * 100)}%）</p>)}
      {mobile ? <PermissionGate permission="option-set.ai">{comparisons.pager}</PermissionGate> : comparisons.pager}
    </section>}
  </>;
  const phrases = <ListCard className="settings-record-card ai-finder-samples" headingLevel={3} title={<><HelpHint label="找号话术样本" text="找号话术样本">
    先去除客户身份和联系方式，再填写原话和正确条件。选择「训练集」后保存即生效，不改变模型参数。
    原话一致时可参考完整答案。同一游戏的相似话术只帮助理解说法，预算、平台和排除条件以本次要求为准。
    验证集和测试集用于独立评测。评测时使用词库，不引用训练样本。
    按组导出已启用样本为 JSONL，历史沿用样本需先启用。导出后请按训练工具要求转换格式，并人工复核跨组近似话术。
  </HelpHint></>} extra={<PermissionButton permission="option-set.ai" id={triggerId("create")} type={mobile ? "default" : "primary"} disabled={loading || !!error || action.pending || batchRunning} onClick={() => open(null)}>新增话术样本</PermissionButton>}>
    {notices}
    <LibraryTransfer example={{ requirement: "王者荣耀预算一千", purpose: "train", expected: { game: "王者荣耀", price_max: 1000 } }}
        title="找号话术" target="phrases" reload={() => void reload()}
      disabled={loading || !!error || action.pending || batchRunning || editing !== undefined} />
    <Space wrap>{([ ["train", "训练集"], ["validation", "验证集"], ["test", "测试集"] ] as const).map(([purpose, label]) => <PermissionButton key={purpose} permission="option-set.ai" disabled={loading || !!error || action.pending || batchRunning || editing !== undefined || !data?.some((item) => item.purpose === purpose && item.status === "approved")} onClick={() => void exportSamples(purpose, label)}>导出{label}</PermissionButton>)}</Space>
    {mobile && comparison}
    {editing !== undefined && <div ref={editor} className="ai-finder-samples__editor"><FixedForm fixedPurpose="configuration" form={form} layout="vertical" onValuesChange={() => setModified(true)} disabled={action.pending || batchRunning} onFinish={(value: Values) => void save(value)}>
      <Form.Item name="requirement" label="找号原话" rules={[{ required: true, whitespace: true, message: "请输入找号原话" }]}><Input.TextArea placeholder="请先移除客户姓名、手机号、微信号和密码" maxLength={500} /></Form.Item>
      <ConfirmButton permission="option-set.ai" disabled={!requirement?.trim() || action.pending || batchRunning}
        title="将原话和相关词库发送给所选找号模型，可能产生费用；识别结果会覆盖当前条件。请独立核对，尤其验证集和测试集不能把 AI 建议直接当成标准答案。"
        okText="确认识别" onConfirm={suggest}>AI 识别填写</ConfirmButton>
      <Form.Item name="purpose" label="样本用途" rules={[{ required: true }]}><Select options={[{ value: "train", label: "训练集" }, { value: "validation", label: "验证集" }, { value: "test", label: "测试集" }]} /></Form.Item>
      <Form.Item name="game" label="游戏"><Input /></Form.Item><Form.Item name="platform" label="平台"><Input /></Form.Item><Form.Item name="region" label="区服"><Input /></Form.Item>
      <Form.Item name="price_min" label="最低预算" rules={moneyRules("最低预算")}><MoneyInput /></Form.Item><Form.Item name="price_max" label="最高预算" rules={moneyRules("最高预算")}><MoneyInput /></Form.Item>
      <Form.Item name="keywords" label="需要包含（逗号分隔）"><Input /></Form.Item><Form.Item name="exclude_keywords" label="需要排除（逗号分隔）"><Input /></Form.Item>
      <Space className="ai-save-actions" wrap><PermissionButton permission="option-set.ai" type="primary" htmlType="submit" disabled={batchRunning} loading={action.pending}>保存样本</PermissionButton><PermissionButton permission="option-set.ai" disabled={action.pending || batchRunning} onClick={() => setEditing(undefined)}>取消</PermissionButton></Space>
    </FixedForm></div>}
    {mobile && batch}
    {!mobile && !loading && !error && !data?.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无话术样本" />}
    {samples.rows.map((sample) => <div key={sample.id} className="ai-finder-samples__row">
      <p>{sample.requirement} · {group(sample.purpose)} · {status(sample.status)}</p>
      <p>游戏：{sample.expected.game || "不限"}；平台：{sample.expected.platform || "不限"}；区服：{sample.expected.region || "不限"}；预算：{sample.expected.price_min ?? "不限"} 至 {sample.expected.price_max ?? "不限"}；需要包含：{sample.expected.keywords.join("、") || "无"}；需要排除：{sample.expected.exclude_keywords.join("、") || "无"}</p>
      <H5Actions><PermissionButton permission="option-set.ai" id={triggerId(sample.id)} disabled={action.pending || batchRunning} onClick={() => open(sample)}>编辑样本</PermissionButton>
        {sample.status !== "approved" && <PermissionButton permission="option-set.ai" disabled={action.pending || batchRunning} onClick={() => { if (action.isPending()) return; const token = session.start(); void action.run(async () => { await aiFinderApi.samples.review(sample.id, sample.version, "approved"); if (session.isCurrent(token)) await reload(); }); }}>启用话术</PermissionButton>}
        {sample.status !== "rejected" && <PermissionButton permission="option-set.ai" disabled={action.pending || batchRunning} onClick={() => { if (action.isPending()) return; const token = session.start(); void action.run(async () => { await aiFinderApi.samples.review(sample.id, sample.version, "rejected"); if (session.isCurrent(token)) await reload(); }); }}>停用话术</PermissionButton>}
        <ConfirmButton permission="option-set.ai" disabled={action.pending || batchRunning} danger title="删除话术样本"
          description="删除后无法恢复，该样本将不再用于训练或评测。" okText="确认删除"
          onConfirm={async () => { if (action.isPending()) return; const token = session.start(); await action.run(async () => { await aiFinderApi.samples.remove(sample); if (!session.isCurrent(token)) return; setEditing(undefined); setEvaluation(null); await reload(); }); }}>删除样本</ConfirmButton>
        {sample.purpose !== "train" && (sample.status === "approved" || sample.status === "legacy" || !sample.status) && <ConfirmButton
          permission="option-set.ai" disabled={batchRunning || action.pending}
          title="将发送样本及相关词库至所选找号模型，最多调用 3 次并产生费用，确认测试？" okText="确认测试"
          onConfirm={async () => {
            if (action.isPending() || batchRunning) return;
            const token = session.start();
            setEvaluation(null);
            await action.run(async () => {
              const value = await aiFinderApi.samples.evaluate(sample.id, sample.version);
              if (session.isCurrent(token)) setEvaluation(value);
            });
          }}>测试识别</ConfirmButton>}</H5Actions>
      {evaluation?.sample_id === sample.id && <Alert type={evaluation.success ? "info" : "warning"} showIcon message={evaluation.notice || `识别耗时 ${evaluation.elapsed_ms} 毫秒`} description={evaluation.success && evaluation.actual ? Object.entries({ game: "游戏", platform: "平台", region: "区服", price_min: "最低预算", price_max: "最高预算", keywords: "需要包含", exclude_keywords: "需要排除" }).map(([key, label]) => { const field = key as keyof typeof evaluation.fields; const actual = evaluation.actual?.[field]; const expected = evaluation.expected[field]; const show = (v: unknown) => Array.isArray(v) ? v.join("、") || "不限" : v ?? "不限"; return <div key={key}>{label}：{evaluation.fields[field] ? "一致" : `期望 ${show(expected)}，识别为 ${show(actual)}`}</div>; }) : "本次未完成识别"} />}
    </div>)}
    {samples.pager}
  </ListCard>;
  const training = <AiTrainingPanel feature="finder" />;
  if (mobile) return <div className="ui-stack finder-training">{training}{phrases}</div>;
  return <Tabs className="ai-training-tabs" type="card" items={[
    { key: "training", label: "训练样本", children: training },
    { key: "phrases", label: "话术样本", children: phrases },
    { key: "batch", label: "批量评测", children: <Card className="glass settings-record-card ai-finder-samples">{notices}{batch}</Card> },
    { key: "similar", label: "相似话术", children: <Card className="glass settings-record-card ai-finder-samples ui-list-card--summary ui-card-heading-gap-14" title={<><HelpHint label="相似话术检查" text="相似话术检查">比较训练集、验证集和测试集中的近似原话，避免重复样本影响评测。</HelpHint></>}>
      {notices}
      {comparison}
    </Card> },
  ]} />;
}
