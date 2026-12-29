import { Alert, Space } from "antd";
import { useEffect, useState } from "react";
import {
  weiboWorkbenchApi, commandActionText, commandStatusText,
  type WeiboCommand,
} from "@/shared/api/weiboWorkbench.api";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { StatusTag } from "@/shared/ui/StatusTag";
import "./CommandStatus.css";

const statusColor: Record<string, string> = {
  QUEUED: "default", RUNNING: "processing", SUCCEEDED: "success",
  FAILED: "error", CANCELLED: "warning",
};

export type ReviewFilter = { task: number; label: string; goods: string[] };
type Props = {
  recheckId?: number;
  onRecheck: (command: WeiboCommand) => void;
  onFilter: (filter: ReviewFilter) => void;
  refreshKey: number;
  onComplete: () => void;
};

export function CommandStatus({ recheckId, onRecheck, onFilter, refreshKey, onComplete }: Props) {
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [commands, setCommands] = useState<WeiboCommand[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    async function refresh() {
      try {
        const list = await weiboWorkbenchApi.commands(undefined, "summary");
        if (disposed) return;
        setCommands(list.slice(0, 5));
        const current = list.find(item => item.id === recheckId && item.action === "recheck");
        if (current) onRecheck(current);
        setError(null);
        if (list.some(item => ["QUEUED", "RUNNING"].includes(item.status))) {
          timer = window.setTimeout(refresh, 2000);
        } else if (refreshKey) onComplete();
      } catch (err) {
        if (disposed) return;
        setError(err instanceof Error ? err.message : "状态读取失败");
        if (recheckId) timer = window.setTimeout(refresh, 5000);
      } finally {
        if (!disposed) setLoading(false);
      }
    }
    void refresh();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [retry, refreshKey, onComplete, recheckId, onRecheck]);

  return <ListPanelCard title="最近任务" notices={error ? <Alert type="error" showIcon message={error}
    action={<PermissionButton permission="weibo.use" size="small" onClick={() => {
      setError(null);
      setLoading(true);
      setRetry(value => value + 1);
    }}>重新读取任务</PermissionButton>} /> : undefined}>
    <div className="weibo-command-status">
      <DataTable
        loading={loading} rows={commands} scroll={{ x: "100%" }} rowKey="id" ariaLabel="铺货任务" emptyText={error ? "未能获取任务" : "暂无任务"}
        columns={[
          { title: "任务", dataIndex: "action", render: (v: string) => commandActionText[v] ?? v },
          { title: "状态", dataIndex: "status", render: (v: string, row: WeiboCommand) =>
            row.action === "sendSms" && v === "SUCCEEDED" ? <StatusTag status={v} label="已请求" color="default" /> :
            <StatusTag status={v} label={commandStatusText[v] ?? v} color={statusColor[v]} /> },
          { title: "说明", dataIndex: "error", render: (_: unknown, row: WeiboCommand) => {
            const groups = row.result?.reviewGroups;
            return <>
              <span className="weibo-command-status__message">{row.error || (row.result?.message as string) || (row.progress?.message as string) || (row.status === "SUCCEEDED" ? "已完成" : "—")}</span>
              {["collect", "recheck"].includes(row.action) && row.status === "SUCCEEDED" && Array.isArray(groups) &&
                <div><Space wrap size="small">
                  {groups.map(group => <PermissionButton permission="weibo.use" type="link" size="small" key={group.label}
                    onClick={() => onFilter({ task: row.id, label: group.label, goods: group.goods })}>
                    {group.label}（{group.goods.length}）
                  </PermissionButton>)}
                </Space></div>}
            </>;
          } },
        ]}
      />
    </div>
  </ListPanelCard>;
}
