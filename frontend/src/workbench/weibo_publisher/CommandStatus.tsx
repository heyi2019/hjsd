import { Alert } from "antd";
import { useEffect, useState } from "react";
import {
  weiboWorkbenchApi, commandActionText, commandStatusText,
  type WeiboCommand,
} from "@/shared/api/weiboWorkbench.api";
import { DataTable } from "@/shared/ui/DataTable";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import { StatusTag } from "@/shared/ui/StatusTag";
import "./CommandStatus.css";

const statusColor: Record<string, string> = {
  QUEUED: "default", RUNNING: "processing", SUCCEEDED: "success",
  FAILED: "error", CANCELLED: "warning",
};

type Props = { refreshKey: number; onComplete: () => void };

export function CommandStatus({ refreshKey, onComplete }: Props) {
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
        setError(null);
        if (list.some(item => ["QUEUED", "RUNNING"].includes(item.status))) {
          timer = window.setTimeout(refresh, 2000);
        } else if (refreshKey) onComplete();
      } catch (err) {
        if (!disposed) setError(err instanceof Error ? err.message : "状态读取失败");
      }
    }
    void refresh();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [refreshKey, onComplete]);

  return <ListPanelCard title="最近任务" notices={error ? <Alert type="error" showIcon message={error} /> : undefined}>
    <div className="weibo-command-status">
      <DataTable
        rows={commands} rowKey="id" ariaLabel="铺货任务" emptyText="暂无任务"
        columns={[
          { title: "任务", dataIndex: "action", render: (v: string) => commandActionText[v] ?? v },
          { title: "状态", dataIndex: "status", render: (v: string, row: WeiboCommand) =>
            row.action === "sendSms" && v === "SUCCEEDED" ? <StatusTag status={v} label="已请求" color="default" /> :
            <StatusTag status={v} label={commandStatusText[v] ?? v} color={statusColor[v]} /> },
          { title: "说明", dataIndex: "error", render: (_: unknown, row: WeiboCommand) =>
            row.error || (row.result?.message as string) || (row.progress?.message as string) || (row.status === "SUCCEEDED" ? "已完成" : "—") },
        ]}
      />
    </div>
  </ListPanelCard>;
}
