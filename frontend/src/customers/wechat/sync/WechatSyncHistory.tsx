import { SyncOutlined } from "@ant-design/icons";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import { formatWechatTime } from "../wechat-time";
import { CompactPanelHeading } from "@/shared/ui/CompactPanelHeading";
import { ListPageSteps } from "@/shared/ui/lists/ListPagination";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ErrorBanner, DataTable, HelpHint, PermissionButton, PermissionGate, StatusTag } from "@/shared/ui";
import { Space, Typography } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import { indexEmployeeNames } from "@/shared/lib/operatorDisplay";
import { normalizeError } from "../../../shared/api/client";
import { wechatApi, type WechatSyncTask } from "../../../shared/api/wechat.api";
import { useLatestRequest } from "../../../shared/hooks/useLatestRequest";

const PAGE_SIZE = 10;
const countHelp = "提交数量包含重复同步；时间范围以本机实际读取为准。";
const STATUS: Record<string, string> = { RUNNING: "处理中", PENDING: "待同步", COMPLETE: "已完成", PARTIAL: "部分未完成", FAILED: "失败" };
const ERRORS: Record<string, string> = { ATTACHMENT_INCOMPLETE: "附件未完成", READ_FAILED: "读取失败", UPLOAD_FAILED: "上传失败", SYNC_FAILED: "同步失败" };
const time = (seconds: number | null) => seconds === null ? "无消息" : formatWechatTime(new Date(seconds * 1000));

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
    try {
      // PC 多取一条判断下一页，偏移量始终按实际展示的任务数计算。
      const result = await wechatApi.syncTaskList({ limit: mobile ? PAGE_SIZE : PAGE_SIZE + 1, offset: page * PAGE_SIZE });
      if (!request.isCurrent(token)) return;
      if (!mobile && page > 0 && !result.items.length) {
        setPage(0);
        return;
      }
      setTasks(result.items);
    } catch (err) { if (request.isCurrent(token)) { setTasks(null); setError(normalizeError(err).message); } }
    finally { if (request.isCurrent(token)) setLoading(false); }
  }, [mobile, page, request]);
  useEffect(() => { if (open) void load(); else request.invalidate(); }, [open, load, request]);
  const employeeNames = useMemo(() => open ? indexEmployeeNames(employees) : null, [open, employees]);
  const rows = (tasks ?? []).slice(0, PAGE_SIZE).flatMap((task) => {
    const owner = employeeNames?.get(task.owner_id) ?? `员工 #${task.owner_id}`;
    return (task.items.length ? task.items : [null]).map((item) => ({
      key: `${task.id}-${item?.id ?? "empty"}`, task, owner, item,
    }));
  });
  const controls = <Space wrap><PermissionButton permission="wechat.read" onClick={() => setOpen((value) => !value)}>{open ? "收起同步历史" : "查看同步历史"}</PermissionButton>
      {open && <PermissionButton permission="wechat.read" loading={loading} onClick={() => void load()}>刷新同步历史</PermissionButton>}</Space>;
  return <section className="ui-stack wechat-task-history" aria-label="同步历史">
    {mobile ? controls : <div className="wechat-directory-title">
      <CompactPanelHeading><HelpHint label="同步历史" text="同步历史">{countHelp}</HelpHint></CompactPanelHeading>{controls}
    </div>}
    {open && <>
      {mobile && <Typography.Text type="secondary">{countHelp}</Typography.Text>}
      {error && <ErrorBanner error={{ message: error }} retryPermission="wechat.read" retryText="重试" onRetry={!mobile ? () => void load() : undefined} />}
      {!error && <DataTable<(typeof rows)[number]>
        rows={rows} rowKey="key" loading={loading} emptyText="暂无同步任务。"
        h5Summary={["chat", "status", "count", "task", "messages"]} h5ExpandRight
        pagination={false}
        scroll={{ x: "max-content" }}
        expandable={{
          expandedRowRender: ({ task, item, owner }) => mobile ? <div className="wechat-sync-history__detail">
            <div>任务 {task.id} · {STATUS[task.status] ?? task.status} · 发起于 {task.created_at.replace("T", " ")}</div>
            {item && <div>同步范围：{item.requested_since} 至 {formatWechatTime(new Date(item.requested_until))}</div>}
            <div>账号：{task.account}</div>
            <div>设备：{task.device_id}</div>
          </div> : <ExpandedDetailSection title="同步任务" icon={<SyncOutlined />}
            identifier={{ label: "任务编号", value: String(task.id) }}
            count={item ? `${item.submitted_count} 条已提交` : undefined}
            fields={[
              { key: "owner", label: "员工", value: owner },
              { key: "status", label: "任务状态", value: STATUS[task.status] ?? task.status },
              { key: "start", label: "发起时间", span: 2, value: task.created_at.replace("T", " ") },
              { key: "account", label: "微信账号", span: 2, value: <CopyableValue inline label="微信账号" value={task.account} /> },
              { key: "device", label: "设备", span: 2, value: <CopyableValue inline label="设备" value={task.device_id} /> },
              ...(item ? [{ key: "range", label: "同步范围", span: "full" as const,
                value: `${item.requested_since} 至 ${formatWechatTime(new Date(item.requested_until))}` }] : []),
            ]}
          />,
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
      <PermissionGate permission="wechat.read">
        <ListPageSteps current={page + 1} hasNext={Boolean(tasks && (mobile ? tasks.length >= PAGE_SIZE : tasks.length > PAGE_SIZE))}
          disabled={loading} onChange={next => setPage(next - 1)} />
      </PermissionGate>
    </>}
  </section>;
}
