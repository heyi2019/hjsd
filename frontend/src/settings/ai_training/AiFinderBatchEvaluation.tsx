import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useTrainingPagination } from "./useTrainingPagination";
import { useMountedRef } from "@/shared/hooks/useMountedRef";
import { Alert, Checkbox, Input, Progress, Space } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { downloadBlob } from "../../shared/api/download";
import { aiFinderApi, type AiFinderEvaluation, type AiFinderSample } from "../../shared/api/aiFinder.api";
import { ConfirmButton, HelpHint, PermissionButton, Select } from "../../shared/ui";

type Outcome = { version: number; result?: AiFinderEvaluation; error?: string; stale?: boolean };
const fields = { game: "游戏", platform: "平台", region: "区服", price_min: "最低预算", price_max: "最高预算", keywords: "需要包含", exclude_keywords: "需要排除" } as const;
const csvCell = (value: unknown) => {
  const content = value == null ? "" : Array.isArray(value) ? value.join("、") : String(value);
  const safe = /^[\s\u0000-\u001f]*[=+\-@\t\r]/.test(content) ? `'${content}` : content;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function AiFinderBatchEvaluation({ samples, disabled, onRunningChange }: { samples: AiFinderSample[]; disabled: boolean; onRunningChange: (running: boolean) => void }) {
  const [group, setGroup] = useState<"validation" | "test">("test");
  const [selected, setSelected] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState("");
  const [progress, setProgress] = useState({ completed: 0, total: 0, stopped: false });
  const busy = useRef(false);
  const stopped = useRef(false);
  const mounted = useMountedRef();
  useEffect(() => () => { stopped.current = true; }, []);
  const eligible = useMemo(() => samples.filter((sample) => (sample.purpose === group || (group === "test" && sample.purpose === "eval")) && (sample.status === "approved" || sample.status === "legacy" || !sample.status)), [samples, group]);
  const mobile = useH5Viewport();
  const [keyword, setKeyword] = useState("");
  const [differences, setDifferences] = useState(false);
  const filtered = eligible.filter(sample => {
    const item = outcomes[sample.id];
    return sample.requirement.includes(keyword.trim()) && (!differences ||
      (item?.version === sample.version && item.result?.status === "success" && !item.result.whole_match));
  });
  const { rows, pager, setPage } = useTrainingPagination(filtered, "批量评测", disabled);
  const available = useMemo(() => eligible.filter((sample) => !(outcomes[sample.id]?.version === sample.version && outcomes[sample.id]?.result?.status === "success")), [eligible, outcomes]);
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const chosen = useMemo(() => available.filter((sample) => selectedIds.has(sample.id)), [available, selectedIds]);
  const start = async () => {
    if (busy.current || disabled || !chosen.length) return;
    busy.current = true; stopped.current = false;
    setRunning(true); onRunningChange(true); setProgress({ completed: 0, total: chosen.length, stopped: false });
    let completed = 0;
    for (const sample of chosen) {
      if (stopped.current) break;
      setCurrent(sample.requirement);
      let outcome: Outcome;
      try {
        outcome = { version: sample.version, result: await aiFinderApi.samples.evaluate(sample.id, sample.version) };
      } catch (error) {
        const normalized = normalizeError(error);
        outcome = { version: sample.version, error: normalized.message, stale: normalized.code === "VERSION_CONFLICT" };
      }
      completed += 1;
      if (!mounted.current) break;
      setOutcomes((previous) => ({ ...previous, [sample.id]: outcome }));
      setSelected((previous) => outcome.result?.status === "success" ? previous.filter((id) => id !== sample.id) : previous);
      setProgress({ completed, total: chosen.length, stopped: false });
    }
    busy.current = false;
    if (mounted.current) { setRunning(false); setCurrent(""); onRunningChange(false); setProgress({ completed, total: chosen.length, stopped: stopped.current }); }
  };
  const { completed, success, stale, failed, timed, elapsed } = useMemo(() => {
    const completed = eligible.flatMap((sample) => outcomes[sample.id]?.version === sample.version ? [outcomes[sample.id]] : []);
    const success = completed.flatMap((item) => item.result?.status === "success" ? [item.result] : []);
    const stale = completed.filter((item) => item.stale || item.result?.status === "stale").length;
    const failed = completed.filter((item) => (!!item.error && !item.stale) || item.result?.status === "model_failed").length;
    const timed = completed.flatMap((item) => item.result && (item.result.status === "success" || item.result.status === "model_failed") ? [item.result.elapsed_ms] : []);
    const elapsed = timed.reduce((sum, value) => sum + value, 0);
    return { completed, success, stale, failed, timed, elapsed };
  }, [eligible, outcomes]);
  const fraction = (hits: number, total: number) => `${hits}/${total}（${total ? Math.round(hits * 100 / total) : 0}%）`;
  const signatures = new Set(success.map((item) => item.model_signature || "未知"));
  const exportReport = () => {
    const encode = (row: unknown[]) => row.map(csvCell).join(",");
    const rows = [encode(["导出时间", "样本分组", "样本编号", "样本版本", "样本原话", "评测状态", "提示", "耗时毫秒", "全句一致", "模型及词库指纹", ...Object.values(fields).flatMap((label) => [`${label}期望`, `${label}识别`, `${label}一致`])])];
    const exportedAt = new Date().toISOString();
    for (const sample of eligible) {
      const outcome = outcomes[sample.id];
      if (!outcome || outcome.version !== sample.version) continue;
      const result = outcome.result;
      rows.push(encode([exportedAt, group === "test" ? "测试集" : "验证集", sample.id, sample.version, sample.requirement,
        outcome.stale ? "已失效" : result?.status === "success" ? "识别完成" : result?.status === "stale" ? "已失效" : "识别失败",
        outcome.error || result?.notice || "", result?.elapsed_ms, result?.whole_match == null ? "" : result.whole_match ? "是" : "否", result?.model_signature,
        ...Object.keys(fields).flatMap((field) => { const key = field as keyof typeof fields; return [result?.expected[key] ?? sample.expected[key], result?.actual?.[key], result?.fields[key] == null ? "" : result.fields[key] ? "是" : "否"]; })]));
    }
    const csv = "\ufeff" + rows.join("\r\n") + "\r\n";
    downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `AI找号评测_${group === "test" ? "测试集" : "验证集"}.csv`);
  };
  return <section aria-label="批量评测">
    <h4><HelpHint label="批量评测" text="批量评测">按组手动选择已启用或历史沿用的样本，逐条将样本和相关词库发送给所选找号模型；每条最多调用 3 次，会产生费用并可能耗时。评测不引用训练样本；结果仅保留在当前页面。</HelpHint></h4>
    <Space wrap>
      <span>评测分组</span><Select className="ui-toolbar-select" aria-label="评测分组" value={group} disabled={running} options={[{ value: "validation", label: "验证集" }, { value: "test", label: "测试集" }]} onChange={(value: "validation" | "test") => { setGroup(value); setProgress({ completed: 0, total: 0, stopped: false }); setSelected([]); setKeyword(""); setDifferences(false); setPage(1); }} />
      <PermissionButton permission="option-set.ai" disabled={running || !available.length || disabled} onClick={() => setSelected(available.map((sample) => sample.id))}>选择本组未完成</PermissionButton>
      <PermissionButton permission="option-set.ai" disabled={running || !completed.length} onClick={exportReport}>导出本组报告</PermissionButton>
      <ConfirmButton permission="option-set.ai" disabled={running || !completed.length} danger title="清空本组评测结果"
        description="清空当前页面的结果后，可重新选择样本并付费评测。" okText="确认清空"
        onConfirm={async () => { const ids = new Set(samples.filter((sample) => sample.purpose === group || (group === "test" && sample.purpose === "eval")).map((sample) => sample.id)); setOutcomes((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => !ids.has(id)))); setSelected([]); setProgress({ completed: 0, total: 0, stopped: false }); }}>清空本组结果</ConfirmButton>
      <ConfirmButton permission="option-set.ai" type="primary" disabled={running || !chosen.length || disabled}
        title={`将逐条发送 ${chosen.length} 条样本及相关词库至所选找号模型，每条最多调用 3 次，会产生费用。已发送的请求无法取消。`} okText="确认开始评测" onConfirm={start}>开始批量评测</ConfirmButton>
      {running && <PermissionButton permission="option-set.ai" onClick={() => { stopped.current = true; }}>停止后续评测</PermissionButton>}
    </Space>
    {progress.total > 0 && <Progress aria-label="本轮评测进度" percent={Math.round(100 * progress.completed / progress.total)} />}
    {progress.total > 0 && <p>已完成 {progress.completed}/{progress.total}。{progress.stopped && "已停止，未开始的样本未发送。"}</p>}
    {running && <p>正在评测：{current}。停止后当前请求仍会完成。</p>}
    {signatures.size > 1 && <Alert type="warning" showIcon message="模型或词库配置已变化，不同配置的结果不能合并比较。" />}
    {completed.length > 0 && <p>有效识别 {success.length} 条，失败 {failed} 条，已失效 {stale} 条；累计耗时 {elapsed} 毫秒，平均耗时 {timed.length ? Math.round(elapsed / timed.length) : "无"} 毫秒（{timed.length} 条有耗时记录）。</p>}
    {success.length > 0 && signatures.size === 1 && <p>全句一致 {fraction(success.filter((value) => value.whole_match).length, success.length)}；<HelpHint label="字段一致率" text="字段一致率">以成功样本为分母，双方均不限也计为一致（空值也是期望不限）。</HelpHint>：{Object.entries(fields).map(([field, label]) => `${label}一致 ${fraction(success.filter((value) => value.fields[field as keyof typeof fields]).length, success.length)}`).join("，")}</p>}
    {!mobile && <p>本组共 {eligible.length} 条，<HelpHint label="选样" text={`已选 ${chosen.length} 条`}>翻页保留勾选。</HelpHint>。切换分组清空勾选。</p>}
    <Space wrap>
      <Input allowClear aria-label="搜索评测话术" placeholder="搜索评测话术" value={keyword} disabled={running}
        onChange={event => { setKeyword(event.target.value); setPage(1); }} />
      <Checkbox checked={differences} disabled={running} onChange={event => { setDifferences(event.target.checked); setPage(1); }}>只看全句不一致</Checkbox>
      <span>显示 {filtered.length} / {eligible.length} 条{mobile && " · 已选 " + chosen.length + " 条"}</span>
    </Space>
    {(keyword.trim() || differences) && <p>筛选仅改变显示范围，批量选择和导出仍按整组执行。</p>}
    {(mobile ? filtered : rows).map((sample) => {
      const outcome = outcomes[sample.id]?.version === sample.version ? outcomes[sample.id] : undefined;
      const result = outcome?.result;
      const done = result?.status === "success";
      return <div key={sample.id}>
        <Checkbox aria-label={`选择评测 ${sample.requirement}`} disabled={running || disabled || done} checked={selectedIds.has(sample.id)} onChange={(event) => setSelected((previous) => event.target.checked ? [...previous, sample.id] : previous.filter((id) => id !== sample.id))}>{sample.requirement}</Checkbox>
        {outcome && <span> · {outcome.error || (result?.status === "stale" ? "样本或配置已变化，请刷新后重试" : result?.status === "model_failed" || !result?.success ? result?.notice || "识别失败" : `识别完成，用时 ${result.elapsed_ms} 毫秒，全句${result.whole_match ? "一致" : "不一致"}`)}</span>}
        {result?.success && result.actual && <div>{Object.entries(fields).map(([field, label]) => {
          const key = field as keyof typeof fields;
          const show = (value: unknown) => Array.isArray(value) ? value.join("、") || "不限" : value ?? "不限";
          return <div key={field}>{label}：{result.fields[key] ? "一致" : `期望 ${show(result.expected[key])}，识别为 ${show(result.actual?.[key])}`}</div>;
        })}</div>}
      </div>;
    })}
    {!mobile && pager}
  </section>;
}
