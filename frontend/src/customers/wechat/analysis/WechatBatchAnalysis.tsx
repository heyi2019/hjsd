import { ListPagination } from "@/shared/ui/lists/ListPagination";
import { CompactPanelHeading } from "@/shared/ui/CompactPanelHeading";
import { DataTable, ErrorBanner, HelpHint, PermissionButton, PermissionGate } from "@/shared/ui";
import { Alert, Skeleton, Space, Spin, Typography } from "antd";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { normalizeError } from "../../../shared/api/client";
import { wechatApi, type WechatBatch } from "../../../shared/api/wechat.api";
import { useIdempotencyDraft } from "../../../shared/hooks/useIdempotencyDraft";
import { useAsyncAction } from "../../../shared/hooks/useAsyncAction";
import { useLatestRequest } from "../../../shared/hooks/useLatestRequest";

const ITEM_STATUS: Record<string, string> = {
  COMPLETE: "完成", SKIPPED: "无变化，未调用模型", STALE: "内容已变化，请重新发起",
  FAILED: "失败", SYNTHESIZING: "综合分析中", PENDING: "待处理", RUNNING: "处理中",
};

function batchStatus(task: WechatBatch) {
  if (task.status === "COMPLETE") return "已完成";
  if (task.status !== "PARTIAL") return "处理中";
  return task.items.some((item) => item.status === "STALE") ? "部分未完成" : "部分失败";
}

function validateHistory(data: Awaited<ReturnType<typeof wechatApi.batchList>>) {
  if (!Array.isArray(data?.items) || data.items.some(task => !Array.isArray(task?.items))) {
    throw new Error("任务记录数据不完整，请重新加载");
  }
}

export function WechatBatchAnalysis({ conversationIds, selectionPending = false, enabled, onComplete, view = "all", onStarted }: { view?: "selection" | "tasks" | "all"; onStarted?: () => void; conversationIds: number[]; selectionPending?: boolean; enabled: boolean; onComplete?: () => void }) {
  const [tasks, setTasks] = useState<WechatBatch[]>([]); const [error, setError] = useState("");
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [detailPage, setDetailPage] = useState(1);
  const showHistory = view !== "selection";
  // 首次进入任务记录时，接口返回前不能先闪出“暂无任务”。
  const historyLoading = showHistory && !historyLoaded && !error;
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const session = useLatestRequest(); const action = useAsyncAction();
  const pageAction = useAsyncAction();
  const draft = useIdempotencyDraft();
  const sortedIds = useMemo(() => [...conversationIds].sort((a, b) => a - b), [conversationIds]);
  const selection = sortedIds.join(",");
  useLayoutEffect(() => { draft.reset(); }, [selection]);
  useEffect(() => {
    if (!showHistory || historyLoaded) return;
    let active = true;
    setError("");
    void wechatApi.batchList().then(data => {
      if (!active) return;
      validateHistory(data);
      setTasks(current => {
        const ids = new Set(current.map(task => task.id));
        return [...current, ...data.items.filter(task => !ids.has(task.id))];
      });
      setNextBeforeId(data.next_before_id ?? null);
      setHistoryLoaded(true);
    }).catch((err: unknown) => {
      if (active) setError(normalizeError(err).message);
    });
    return () => { active = false; };
  }, [showHistory, historyLoaded, attempt]);
  const loadMore = async () => {
    if (nextBeforeId === null) return;
    const token = session.current();
    await pageAction.run(async () => {
      const data = await wechatApi.batchList({ before_id: nextBeforeId });
      if (session.isCurrent(token)) {
        validateHistory(data);
        setTasks((current) => { const existing = new Set(current.map((task) => task.id)); return [...current, ...data.items.filter((task) => !existing.has(task.id))]; });
        setNextBeforeId(data.next_before_id ?? null);
      }
    });
  };
  const update = (task: WechatBatch) => setTasks((items) => [task, ...items.filter((old) => old.id !== task.id)]);
  const notifyTerminal = (task: WechatBatch) => { if (task.status === "COMPLETE" || task.status === "PARTIAL") onComplete?.(); };
  const process = async (initial: WechatBatch, retry: boolean, token: number) => {
    let task = initial;
    const indexes = new Map(task.items.map((item, i) => [item.conversation_id, i]));
    const shouldContinue = () => task.status === "RUNNING"
      || (retry && task.status === "PARTIAL" && task.items.some(item => item.status === "FAILED"));

    while (session.isCurrent(token) && shouldContinue()) {
      const previous = task;
      try {
        const response = await wechatApi.batchProcess(task.id, retry);
        if (!session.isCurrent(token)) return;
        if (response?.id === task.id && "items" in response && Array.isArray(response.items)) {
          // 旧版接口仍可能返回完整任务。
          task = response;
        } else if (response?.id === task.id && "item" in response) {
          const item = response.item;
          const index = item && indexes.get(item.conversation_id);
          if (item && index !== undefined && index !== null) {
            const items = [...task.items];
            items[index] = item;
            task = { ...task, status: response.status, items };
            const unchanged = previous.status === task.status && JSON.stringify(previous.items[index]) === JSON.stringify(item);
            if (!unchanged && shouldContinue() && task.status === "RUNNING") {
              update(task);
              continue;
            }
            // 终态、继续重试部分失败项、或进度未变时，用完整快照确认。
          }
          task = await wechatApi.batchGet(previous.id);
          if (!session.isCurrent(token)) return;
        } else {
          task = await wechatApi.batchGet(previous.id);
          if (!session.isCurrent(token)) return;
        }
        if (task?.id !== previous.id || !Array.isArray(task.items)) throw new Error("任务状态不完整，请刷新后重试");
      } catch (err) {
        if (session.isCurrent(token)) {
          try {
            const latest = await wechatApi.batchGet(previous.id);
            if (session.isCurrent(token) && latest?.id === previous.id && Array.isArray(latest.items)) {
              update(latest);
              notifyTerminal(latest);
            }
          } catch { /* 原始错误仍需展示 */ }
        }
        throw err;
      }
      update(task);
      indexes.clear();
      task.items.forEach((item, i) => indexes.set(item.conversation_id, i));
      if (JSON.stringify(task) === JSON.stringify(previous)) throw new Error("任务未取得进展，请刷新后重试");
    }
    if (session.isCurrent(token)) notifyTerminal(task);
  };
  const start = async () => {
    if (selectionPending) return;
    const token = session.current();
    await action.run(async () => { const task = await wechatApi.batchCreate(sortedIds, draft.get().key); draft.reset(); if (!session.isCurrent(token)) return; update(task); onStarted?.(); await process(task, false, token); });
  };
  const resume = async (task: WechatBatch) => { const token = session.current(); await action.run(() => process(task, task.status === "PARTIAL", token)); };
  const pageSize = 50;
  const total = showHistory ? tasks.reduce((sum, task) => sum + Math.max(1, task.items.length), 0) : 0;
  const currentPage = Math.min(detailPage, Math.max(1, Math.ceil(total / pageSize)));
  let offset = (currentPage - 1) * pageSize;
  const rows: { key: string; task: WechatBatch; item: WechatBatch["items"][number] | null; rowSpan: number }[] = [];
  if (showHistory) for (const task of tasks) {
    const count = Math.max(1, task.items.length);
    if (offset >= count) {
      offset -= count;
      continue;
    }
    const length = Math.min(count - offset, pageSize - rows.length);
    for (let i = 0; i < length; i++) {
      const item = task.items[offset + i] ?? null;
      rows.push({ key: `${task.id}-${item?.conversation_id ?? "empty"}`, task, item, rowSpan: i === 0 ? length : 0 });
    }
    offset = 0;
    if (rows.length === pageSize) break;
  }
  const taskCell = ({ rowSpan }: (typeof rows)[number]) => ({ rowSpan });
  return <section className="ui-stack wechat-task-history" aria-label="批量分析任务">
    {view === "tasks" ? <CompactPanelHeading>批量分析任务</CompactPanelHeading> : <Space wrap>{view === "all" && <Typography.Text>已选 {conversationIds.length} 个会话</Typography.Text>}<PermissionGate permission="wechat.manage"><HelpHint label="批量分析" text={<PermissionButton permission="wechat.manage" disabled={selectionPending || !conversationIds.length || conversationIds.length > 1000} loading={action.pending} onClick={() => void start()}>批量分析所选会话</PermissionButton>}>将所选会话内容发送 DeepSeek，可能产生费用；任务可中断后继续。关闭自动分析时仍可手动发起或继续批量分析。</HelpHint></PermissionGate></Space>}
    {!enabled && <Typography.Text type="secondary">自动分析已关闭</Typography.Text>}
    {showHistory && error && <ErrorBanner error={{ message: error }} onRetry={() => {
      setError("");
      setAttempt(value => value + 1);
    }} />}
    {action.error && <Alert type="error" showIcon message={action.error.message} />}{pageAction.error && <Alert type="error" showIcon message={pageAction.error.message} />}
    {view !== "selection" && <>
    {historyLoading && (rows.length > 0
      ? <Spin size="small" aria-label="正在刷新任务" />
      : <div role="status" aria-label="正在加载任务…"><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>)}
    {view === "tasks" && !historyLoading && !tasks.length && !error && <Typography.Text type="secondary">暂无批量分析任务</Typography.Text>}
    {rows.length > 0 && <DataTable<(typeof rows)[number]>
      rows={rows} rowKey="key"
      pagination={false} scroll={{ x: "max-content" }}
      columns={[
        { key: "task", title: "任务状态", onCell: taskCell, render: (_, { task, rowSpan }) => rowSpan ? (
          <Typography.Text strong type={task.status === "COMPLETE" ? "success" : task.status === "PARTIAL" ? "warning" : undefined}>
            任务 {task.id}：{batchStatus(task)}
          </Typography.Text>
        ) : null },
        { key: "chat", title: "会话", render: (_, { item }) => item ? `会话 ${item.conversation_id}` : "暂无会话" },
        { key: "progress", title: "处理进度", render: (_, { item }) => item ? `已处理 ${item.processed} / ${item.total}` : "—" },
        { key: "result", title: "分析结果", render: (_, { item }) => item ? (
          <Typography.Text type={item.status === "FAILED" ? "danger" : item.status === "STALE" ? "warning" : undefined}>
            {ITEM_STATUS[item.status] ?? item.status}
          </Typography.Text>
        ) : "—" },
        { key: "action", title: "操作", onCell: taskCell, render: (_, { task, rowSpan }) => {
          if (!rowSpan || task.status === "COMPLETE" || (task.status === "PARTIAL" && !task.items.some((item) => item.status === "FAILED"))) return null;
          return <PermissionButton permission="wechat.manage" loading={action.pending} onClick={() => void resume(task)}>
            {task.status === "PARTIAL" ? "重试失败项" : "继续处理"}
          </PermissionButton>;
        } },
      ]}
    />}
    {total > pageSize && <ListPagination aria-label="任务详情分页" current={currentPage} pageSize={pageSize} total={total} onChange={setDetailPage} showSizeChanger={false} />}
    {nextBeforeId !== null && <PermissionButton permission="wechat.read" loading={pageAction.pending} onClick={() => void loadMore()}>加载更早任务</PermissionButton>}
    </>}
  </section>;
}
