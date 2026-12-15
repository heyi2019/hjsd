import { H5PageSteps } from "@h5/shared/ui/H5Pagination";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { DataTable, HelpHint, PermissionButton, PermissionGate, StatusTag } from "@/shared/ui";
import { Alert, Space, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
import { normalizeError } from "../../shared/api/client";
import { wechatApi, type WechatSyncTask } from "../../shared/api/wechat.api";
import { useLatestRequest } from "../../shared/hooks/useLatestRequest";

const PAGE_SIZE = 10;
const countHelp = "提交数量包含重复同步；时间范围以本机实际读取为准。";
const STATUS: Record<string, string> = { RUNNING: "处理中", PENDING: "待同步", COMPLETE: "已完成", PARTIAL: "部分未完成", FAILED: "失败" };
const ERRORS: Record<string, string> = { ATTACHMENT_INCOMPLETE: "附件未完成", READ_FAILED: "读取失败", UPLOAD_FAILED: "上传失败", SYNC_FAILED: "同步失败" };
const time = (seconds: number | null) => seconds === null ? "无消息" : new Date(seconds * 1000).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" });

export function WechatSyncHistory({ employees, initiallyOpen = false }: { initiallyOpen?: boolean; employees: { id: number; display_name: string }[] }) {
  const mobile = useH5Viewport();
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
  const rows = (tasks ?? []).flatMap((task) => {
    const owner = employees.find((employee) => employee.id === task.owner_id)?.display_name ?? `员工 #${task.owner_id}`;
    return (task.items.length ? task.items : [null]).map((item) => ({
      key: `${task.id}-${item?.id ?? "empty"}`, task, owner, item,
    }));
  });
  const controls = <Space wrap><PermissionButton permission="wechat.read" onClick={() => setOpen((value) => !value)}>{open ? "收起同步历史" : "查看同步历史"}</PermissionButton>
      {open && <PermissionButton permission="wechat.read" loading={loading} onClick={() => void load()}>刷新同步历史</PermissionButton>}</Space>;
  return <section className="ui-stack wechat-task-history" aria-label="同步历史">
    {mobile ? controls : <div className="wechat-directory-title">
      <strong>同步历史<HelpHint label="同步历史">{countHelp}</HelpHint></strong>{controls}
    </div>}
    {open && <>
      {mobile && <Typography.Text type="secondary">{countHelp}</Typography.Text>}
      {error && <Alert type="error" showIcon message={error} action={!mobile && <PermissionButton permission="wechat.read" onClick={() => void load()}>重试</PermissionButton>} />}
      {!error && <DataTable<(typeof rows)[number]>
        rows={rows} rowKey="key" loading={loading} emptyText="暂无同步任务。"
        h5Summary={["chat", "status", "count", "task", "messages"]} h5ExpandRight
        page={1} pageSize={Math.max(1, rows.length)} total={rows.length} pagination={false}
        onPageChange={() => {}} scroll={{ x: "max-content" }}
        expandable={{
          expandedRowRender: ({ task, item }) => <div className="wechat-sync-history__detail">
            <div>任务 {task.id} · {STATUS[task.status] ?? task.status} · 发起于 {task.created_at.replace("T", " ")}</div>
            {item && <div>同步范围：{item.requested_since} 至 {new Date(item.requested_until).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</div>}
            <div>账号：{task.account}</div>
            <div>设备：{task.device_id}</div>
          </div>,
        }}
        columns={[
          { key: "task", title: "任务", render: (_, { task, owner }) => <>
            <strong>#{task.id}</strong> <Typography.Text type="secondary">{owner}</Typography.Text>
          </> },
          { key: "chat", title: "会话", render: (_, { item }) => item ? <>
            <strong>{item.name}</strong> <Typography.Text type="secondary">{item.kind === "GROUP" ? "群聊" : "私信"}</Typography.Text>
          </> : "暂无会话" },
          { key: "status", title: "同步状态", render: (_, { task, item }) => {
            const status = item?.status ?? task.status;
            const tone = status === "COMPLETE" ? "success" : status === "FAILED" ? "danger" : status === "PARTIAL" ? "warning" : undefined;
            return <>
              {mobile ? <Typography.Text type={tone}>{STATUS[status] ?? status}</Typography.Text>
                : <StatusTag status={status} label={STATUS[status] ?? status} color={tone === "danger" ? "error" : tone ?? "processing"} />}
              {item?.error_code && <span> · {ERRORS[item.error_code] ?? item.error_code}</span>}
            </>;
          } },
          { key: "count", title: "提交数量", align: "right", render: (_, { item }) => item ? `已提交 ${item.submitted_count} 条` : "—" },
          { key: "messages", title: "消息时间范围", render: (_, { item }) => {
            if (!item) return "—";
            if (item.first_message_at === null) return item.status === "COMPLETE" ? "未读取到消息" : "消息时间未知";
            return `${time(item.first_message_at)} 至 ${time(item.last_message_at)}`;
          } },
        ]}
      />}
      {mobile ? <PermissionGate permission="wechat.read">
        <H5PageSteps current={page + 1} hasNext={Boolean(tasks && tasks.length >= PAGE_SIZE)} disabled={loading}
          onChange={next => setPage(next - 1)} />
      </PermissionGate> : <Space><PermissionButton permission="wechat.read" disabled={loading || page === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>上一页</PermissionButton>
        <Typography.Text>第 {page + 1} 页</Typography.Text><PermissionButton permission="wechat.read" disabled={loading || !tasks || tasks.length < PAGE_SIZE} onClick={() => setPage((value) => value + 1)}>下一页</PermissionButton></Space>}
    </>}
  </section>;
}
