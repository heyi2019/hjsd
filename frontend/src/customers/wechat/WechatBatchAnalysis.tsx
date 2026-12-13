import { HelpHint, PermissionButton } from "@/shared/ui";
import { Alert, Space, Typography } from "antd";
import { useEffect, useLayoutEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type WechatBatch } from "../../shared/api/wechat.api";
import { useIdempotencyDraft } from "../../shared/hooks/useIdempotencyDraft";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";

export function WechatBatchAnalysis({ conversationIds, enabled, onComplete, view = "all", onStarted }: { view?: "selection" | "tasks" | "all"; onStarted?: () => void; conversationIds: number[]; enabled: boolean; onComplete?: () => void }) {
  const [tasks, setTasks] = useState<WechatBatch[]>([]); const [error, setError] = useState("");
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const session = useLatestRequest(); const action = useAsyncAction();
  const pageAction = useAsyncAction();
  const draft = useIdempotencyDraft();
  const selection = [...conversationIds].sort((a, b) => a - b).join(",");
  useLayoutEffect(() => { draft.reset(); }, [selection]);
  useEffect(() => {
    const token = session.start();
    void wechatApi.batchList().then((data) => { if (session.isCurrent(token)) { setTasks(data.items); setNextBeforeId(data.next_before_id ?? null); } }).catch((err: unknown) => { if (session.isCurrent(token)) setError(normalizeError(err).message); });
  }, [session]);
  const loadMore = async () => {
    if (nextBeforeId === null) return;
    const token = session.current();
    await pageAction.run(async () => {
      const data = await wechatApi.batchList({ before_id: nextBeforeId });
      if (session.isCurrent(token)) {
        setTasks((current) => { const existing = new Set(current.map((task) => task.id)); return [...current, ...data.items.filter((task) => !existing.has(task.id))]; });
        setNextBeforeId(data.next_before_id ?? null);
      }
    });
  };
  const update = (task: WechatBatch) => setTasks((items) => [task, ...items.filter((old) => old.id !== task.id)]);
  const notifyTerminal = (task: WechatBatch) => { if (task.status === "COMPLETE" || task.status === "PARTIAL") onComplete?.(); };
  const process = async (initial: WechatBatch, retry: boolean, token: number) => {
    let task = initial;
    while (session.isCurrent(token) && (task.status === "RUNNING" || (retry && task.status === "PARTIAL" && task.items.some((item) => item.status === "FAILED")))) {
      const previous = JSON.stringify(task);
      try {
        task = await wechatApi.batchProcess(task.id, retry);
        if (!session.isCurrent(token)) return;
        update(task);
      }
      catch (err) { if (session.isCurrent(token)) { try { const latest = await wechatApi.batchGet(task.id); if (session.isCurrent(token)) { update(latest); notifyTerminal(latest); } } catch { /* 原始错误仍需展示 */ } } throw err; }
      if (JSON.stringify(task) === previous) throw new Error("任务未取得进展，请刷新后重试");
    }
    if (session.isCurrent(token)) notifyTerminal(task);
  };
  const start = async () => {
    const token = session.current();
    await action.run(async () => { const task = await wechatApi.batchCreate([...conversationIds].sort((a, b) => a - b), draft.get().key); draft.reset(); if (!session.isCurrent(token)) return; update(task); onStarted?.(); await process(task, false, token); });
  };
  const resume = async (task: WechatBatch) => { const token = session.current(); await action.run(() => process(task, task.status === "PARTIAL", token)); };
  return <section className="ui-stack" aria-label="批量分析任务">
    {view === "tasks" ? <strong>批量分析任务</strong> : <Space wrap>{view === "all" && <Typography.Text>已选 {conversationIds.length} 个会话</Typography.Text>}<PermissionButton permission="wechat.manage" disabled={!conversationIds.length || conversationIds.length > 1000} loading={action.pending} onClick={() => void start()}>批量分析所选会话</PermissionButton><HelpHint label="批量分析">将所选会话内容发送 DeepSeek，可能产生费用；任务可中断后继续。关闭自动分析时仍可手动发起或继续批量分析。</HelpHint></Space>}
    {!enabled && <Typography.Text type="secondary">自动分析已关闭</Typography.Text>}
    {error && <Alert type="error" showIcon message={error} />}{action.error && <Alert type="error" showIcon message={action.error.message} />}{pageAction.error && <Alert type="error" showIcon message={pageAction.error.message} />}
    {view !== "selection" && <>
    {view === "tasks" && !tasks.length && !error && <Typography.Text type="secondary">暂无批量分析任务</Typography.Text>}
    {tasks.map((task) => <div key={task.id}><Typography.Text strong>任务 {task.id}：{task.status === "COMPLETE" ? "已完成" : task.status === "PARTIAL" ? (task.items.some((item) => item.status === "STALE") ? "部分未完成" : "部分失败") : "处理中"}</Typography.Text>
      {task.items.map((item) => <div key={item.conversation_id}>会话 {item.conversation_id}：已处理 {item.processed} / {item.total}（{item.status === "COMPLETE" ? "完成" : item.status === "SKIPPED" ? "无变化，未调用模型" : item.status === "STALE" ? "内容已变化，请重新发起" : item.status === "FAILED" ? "失败" : item.status === "SYNTHESIZING" ? "综合分析中" : "待处理"}）</div>)}
      {(task.status !== "COMPLETE" && (task.status !== "PARTIAL" || task.items.some((item) => item.status === "FAILED"))) && <PermissionButton permission="wechat.manage" loading={action.pending} onClick={() => void resume(task)}>{task.status === "PARTIAL" ? "重试失败项" : "继续处理"}</PermissionButton>}
    </div>)}
    {nextBeforeId !== null && <PermissionButton permission="wechat.read" loading={pageAction.pending} onClick={() => void loadMore()}>加载更早任务</PermissionButton>}
    </>}
  </section>;
}
