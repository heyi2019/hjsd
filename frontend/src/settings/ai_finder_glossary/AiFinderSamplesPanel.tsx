import { Alert, Card, Form, Input, InputNumber, Popconfirm, Space } from "antd";
import { useCallback, useState } from "react";
import { aiFinderApi, type AiFinderEvaluation, type AiFinderSample } from "../../shared/api/aiFinder.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";
import { useSettingsResource } from "../../shared/state/useSettingsResource";
import { ErrorBanner, PermissionButton, Select } from "../../shared/ui";
import { AiFinderBatchEvaluation } from "./AiFinderBatchEvaluation";

type Values = { requirement: string; purpose: "train" | "validation" | "test"; game?: string; platform?: string; region?: string; price_min?: number | null; price_max?: number | null; keywords?: string; exclude_keywords?: string };
const words = (value?: string) => (value ?? "").split(/[，,、\n]/).map((x) => x.trim()).filter(Boolean);
const text = (value?: string) => value?.trim() || null;
const group = (purpose: AiFinderSample["purpose"]) => purpose === "train" ? "训练集" : purpose === "validation" ? "验证集" : "测试集";
const status = (value: AiFinderSample["status"]) => value === "approved" ? "已审核" : value === "pending" ? "待审核" : value === "rejected" ? "已拒绝" : "历史沿用";

export function AiFinderSamplesPanel() {
  const load = useCallback(() => aiFinderApi.samples.list(), []);
  const { data, loading, error, reload } = useSettingsResource(load);
  const action = useAsyncAction();
  const session = useRequestSession("ai-finder-samples");
  const [form] = Form.useForm<Values>();
  const [editing, setEditing] = useState<AiFinderSample | null | undefined>(undefined);
  const [evaluation, setEvaluation] = useState<AiFinderEvaluation | null>(null);
  const [evaluatingId, setEvaluatingId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const open = (sample: AiFinderSample | null) => {
    session.start();
    action.clearError(); setEditing(sample); setEvaluation(null);
    form.resetFields();
    if (sample) form.setFieldsValue({ ...sample.expected, ...sample, purpose: sample.purpose === "eval" ? "test" : sample.purpose, game: sample.expected.game ?? "", platform: sample.expected.platform ?? "", region: sample.expected.region ?? "", keywords: sample.expected.keywords.join("，"), exclude_keywords: sample.expected.exclude_keywords.join("，") });
    else form.setFieldsValue({ purpose: "test" });
  };
  const save = async (value: Values) => {
    if (value.price_min != null && value.price_max != null && value.price_min > value.price_max) {
      form.setFields([{ name: "price_max", errors: ["最高预算不能低于最低预算"] }]); return;
    }
    const payload = { requirement: value.requirement.trim(), purpose: value.purpose, expected: {
      game: text(value.game), platform: text(value.platform), region: text(value.region),
      price_min: value.price_min ?? null, price_max: value.price_max ?? null,
      keywords: words(value.keywords), exclude_keywords: words(value.exclude_keywords),
    } };
    const token = session.start();
    await action.run(async () => {
      if (editing) await aiFinderApi.samples.update({ ...editing, ...payload });
      else await aiFinderApi.samples.create(payload);
      if (!session.isCurrent(token)) return;
      setEditing(undefined); await reload();
    });
  };
  return <Card className="glass" title="找号话术样本" extra={<PermissionButton permission="option-set.manage" disabled={loading || !!error || action.pending || batchRunning} onClick={() => open(null)}>新增话术样本</PermissionButton>}>
    <p>记录真实找号原话和正确条件。训练样本审核通过后用于识别时提供参考，不改变模型参数；评测时使用词库，不引用训练样本。新增或修改样本须重新审核。</p>
    <ErrorBanner error={error} onRetry={() => void reload()} retrying={loading} />
    <ErrorBanner error={action.error} />
    {editing !== undefined && <Form form={form} layout="vertical" disabled={action.pending || batchRunning} onFinish={(value: Values) => void save(value)}>
      <Form.Item name="requirement" label="找号原话" rules={[{ required: true, whitespace: true, message: "请输入找号原话" }]}><Input.TextArea maxLength={500} /></Form.Item>
      <Form.Item name="purpose" label="样本用途" rules={[{ required: true }]}><Select options={[{ value: "train", label: "训练集" }, { value: "validation", label: "验证集" }, { value: "test", label: "测试集" }]} /></Form.Item>
      <Form.Item name="game" label="游戏"><Input /></Form.Item><Form.Item name="platform" label="平台"><Input /></Form.Item><Form.Item name="region" label="区服"><Input /></Form.Item>
      <Form.Item name="price_min" label="最低预算"><InputNumber min={0} /></Form.Item><Form.Item name="price_max" label="最高预算"><InputNumber min={0} /></Form.Item>
      <Form.Item name="keywords" label="需要包含（逗号分隔）"><Input /></Form.Item><Form.Item name="exclude_keywords" label="需要排除（逗号分隔）"><Input /></Form.Item>
      <Space><PermissionButton permission="option-set.manage" type="primary" htmlType="submit" disabled={batchRunning} loading={action.pending}>保存样本</PermissionButton><PermissionButton permission="option-set.manage" disabled={action.pending || batchRunning} onClick={() => setEditing(undefined)}>取消</PermissionButton></Space>
    </Form>}
    <AiFinderBatchEvaluation samples={data ?? []} disabled={action.pending || editing !== undefined || loading || !!error} onRunningChange={setBatchRunning} />
    {(data ?? []).map((sample) => <div key={sample.id}>
      <p>{sample.requirement} · {group(sample.purpose)} · {status(sample.status)}</p>
      <p>游戏：{sample.expected.game || "不限"}；平台：{sample.expected.platform || "不限"}；区服：{sample.expected.region || "不限"}；预算：{sample.expected.price_min ?? "不限"} 至 {sample.expected.price_max ?? "不限"}；需要包含：{sample.expected.keywords.join("、") || "无"}；需要排除：{sample.expected.exclude_keywords.join("、") || "无"}</p>
      <Space><PermissionButton permission="option-set.manage" disabled={action.pending || batchRunning} onClick={() => open(sample)}>编辑样本</PermissionButton>
        {sample.status !== "approved" && <PermissionButton permission="option-set.manage" disabled={action.pending || batchRunning} onClick={() => { if (action.isPending()) return; const token = session.start(); void action.run(async () => { await aiFinderApi.samples.review(sample.id, sample.version, "approved"); if (session.isCurrent(token)) await reload(); }); }}>审核通过</PermissionButton>}
        {sample.status !== "rejected" && <PermissionButton permission="option-set.manage" disabled={action.pending || batchRunning} onClick={() => { if (action.isPending()) return; const token = session.start(); void action.run(async () => { await aiFinderApi.samples.review(sample.id, sample.version, "rejected"); if (session.isCurrent(token)) await reload(); }); }}>审核拒绝</PermissionButton>}
        <Popconfirm title="删除这个话术样本？" onConfirm={() => { if (action.isPending()) return; const token = session.start(); void action.run(async () => { await aiFinderApi.samples.remove(sample); if (!session.isCurrent(token)) return; setEditing(undefined); setEvaluation(null); await reload(); }); }}><PermissionButton permission="option-set.manage" disabled={action.pending || batchRunning}>删除样本</PermissionButton></Popconfirm>
        {sample.purpose !== "train" && (sample.status === "approved" || sample.status === "legacy" || !sample.status) && <Popconfirm title="将发送样本及相关词库至 DeepSeek，最多调用 3 次并产生费用，确认测试？" okText="确认测试" onConfirm={() => { if (action.isPending()) return; const token = session.start(); setEvaluation(null); setEvaluatingId(sample.id); void action.run(async () => { try { const value = await aiFinderApi.samples.evaluate(sample.id, sample.version); if (session.isCurrent(token)) setEvaluation(value); } finally { if (session.isCurrent(token)) setEvaluatingId(null); } }); }}><PermissionButton permission="option-set.manage" disabled={batchRunning || (action.pending && evaluatingId !== sample.id)} loading={action.pending && evaluatingId === sample.id}>测试识别</PermissionButton></Popconfirm>}</Space>
      {evaluation?.sample_id === sample.id && <Alert type={evaluation.success ? "info" : "warning"} showIcon message={evaluation.notice || `识别耗时 ${evaluation.elapsed_ms} 毫秒`} description={evaluation.success && evaluation.actual ? Object.entries({ game: "游戏", platform: "平台", region: "区服", price_min: "最低预算", price_max: "最高预算", keywords: "需要包含", exclude_keywords: "需要排除" }).map(([key, label]) => { const field = key as keyof typeof evaluation.fields; const actual = evaluation.actual?.[field]; const expected = evaluation.expected[field]; const show = (v: unknown) => Array.isArray(v) ? v.join("、") || "不限" : v ?? "不限"; return <div key={key}>{label}：{evaluation.fields[field] ? "一致" : `期望 ${show(expected)}，识别为 ${show(actual)}`}</div>; }) : "本次未完成识别"} />}
    </div>)}
  </Card>;
}
