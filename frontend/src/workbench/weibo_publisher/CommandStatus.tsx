import { Alert, Badge, Typography } from "antd";
import { useCallback, useEffect, useState } from "react";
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

type Props = { refreshKey: number };

export function CommandStatus({ refreshKey }: Props) {
  const [worker, setWorker] = useState<{ status: string; pid: number | null } | null>(null);
  const [commands, setCommands] = useState<WeiboCommand[]>([]);
  const [error, setError] = useState<string | null>(null);

  const poll = useCallback(async () => {
    try {
      const [w, list] = await Promise.all([weiboWorkbenchApi.worker(), weiboWorkbenchApi.commands()]);
      setWorker(w);
      setCommands(list.slice(0, 5));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "状态读取失败");
    }
  }, []);

  useEffect(() => {
    void poll();
    const timer = window.setInterval(() => void poll(), 3000);
    return () => window.clearInterval(timer);
  }, [poll, refreshKey]);

  const online = worker?.status === "RUNNING";

  return <ListPanelCard title="执行器与任务" notices={error ? <Alert type="error" showIcon message={error} /> : undefined}>
    <div className="weibo-command-status">
      <div>
        <Badge status={online ? "success" : "error"} text={online ? "执行器在线" : "执行器离线"} />
        {!online && <Typography.Paragraph type="secondary" className="weibo-command-status__offline">
          执行器由 ERP 后端自动托管；若离线，请确认后端服务正在运行（重启后端会自动拉起）。
        </Typography.Paragraph>}
      </div>
      {commands.length > 0 && <DataTable
        rows={commands} rowKey="id" ariaLabel="执行器任务" emptyText="暂无任务"
        columns={[
          { title: "任务", dataIndex: "action", render: (v: string) => commandActionText[v] ?? v },
          { title: "状态", dataIndex: "status", render: (v: string) =>
            <StatusTag status={v} label={commandStatusText[v] ?? v} color={statusColor[v]} /> },
          { title: "说明", dataIndex: "error", render: (_: unknown, row: WeiboCommand) =>
            row.error || (row.progress?.message as string) || (row.status === "SUCCEEDED" ? "已完成" : "—") },
        ]}
      />}
    </div>
  </ListPanelCard>;
}
