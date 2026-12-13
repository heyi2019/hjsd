import { PermissionButton } from "@/shared/ui";
import { Alert, Space, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type WechatSyncTask } from "../../shared/api/wechat.api";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";

const PAGE_SIZE = 10;
const STATUS: Record<string, string> = { RUNNING: "处理中", PENDING: "待同步", COMPLETE: "已完成", PARTIAL: "部分未完成", FAILED: "失败" };
const ERRORS: Record<string, string> = { ATTACHMENT_INCOMPLETE: "附件未完成", READ_FAILED: "读取失败", UPLOAD_FAILED: "上传失败", SYNC_FAILED: "同步失败" };
const time = (seconds: number | null) => seconds === null ? "无消息" : new Date(seconds * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });

export function WechatSyncHistory({ employees, initiallyOpen = false }: { initiallyOpen?: boolean; employees: { id: number; display_name: string }[] }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [page, setPage] = useState(0);
  const [tasks, setTasks] = useState<WechatSyncTask[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useLatestRequest();
  const load = useCallback(async () => {
    const token = request.start(); setError(""); setLoading(true);
    try { const result = await wechatApi.syncTaskList({ limit: PAGE_SIZE, offset: page * PAGE_SIZE }); if (request.isCurrent(token)) setTasks(result.items); }
    catch (err) { if (request.isCurrent(token)) { setTasks(null); setError(normalizeError(err).message); } }
    finally { if (request.isCurrent(token)) setLoading(false); }
  }, [page, request]);
  useEffect(() => { if (open) void load(); else request.invalidate(); }, [open, load, request]);
  return <section className="ui-stack" aria-label="同步历史">
    <Space wrap><PermissionButton permission="wechat.read" onClick={() => setOpen((value) => !value)}>{open ? "收起同步历史" : "查看同步历史"}</PermissionButton>
      {open && <PermissionButton permission="wechat.read" loading={loading} onClick={() => void load()}>刷新同步历史</PermissionButton>}</Space>
    {open && <>
      <Typography.Text type="secondary">提交数量包含重复同步；时间范围以本机实际读取为准。</Typography.Text>
      {error && <Alert type="error" showIcon message={error} />}
      {tasks?.length === 0 && <Typography.Text>暂无同步任务。</Typography.Text>}
      {tasks?.map((task) => <div key={task.id}>
        <Typography.Text strong>任务 {task.id} · {STATUS[task.status] ?? task.status} · {employees.find((employee) => employee.id === task.owner_id)?.display_name ?? `员工 #${task.owner_id}`} · 账号 {task.account} · 设备 {task.device_id} · 发起于 {task.created_at.replace("T", " ")}</Typography.Text>
        {task.items.map((item) => <div key={item.id}>{item.name}（{item.kind === "GROUP" ? "群聊" : "私信"}）：{STATUS[item.status] ?? item.status}；{item.requested_since} 至 {new Date(item.requested_until).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}；已提交 {item.submitted_count} 条；{item.first_message_at === null ? (item.status === "COMPLETE" ? "未读取到消息" : "消息时间未知") : `消息时间 ${time(item.first_message_at)} 至 ${time(item.last_message_at)}`}{item.error_code ? `；${ERRORS[item.error_code] ?? item.error_code}` : ""}</div>)}
      </div>)}
      <Space><PermissionButton permission="wechat.read" disabled={loading || page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>上一页</PermissionButton>
        <Typography.Text>第 {page + 1} 页</Typography.Text><PermissionButton permission="wechat.read" disabled={loading || !tasks || tasks.length < PAGE_SIZE} onClick={() => setPage((value) => value + 1)}>下一页</PermissionButton></Space>
    </>}
  </section>;
}
