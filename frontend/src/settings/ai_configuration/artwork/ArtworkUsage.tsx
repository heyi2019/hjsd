import { DataTable, PermissionButton } from "@/shared/ui";
import { useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert } from "antd";
import { artworkSettings as request, type Usage } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";

export function ArtworkUsage() {
  type UsagePage = {items: Usage[]; unknown: number; totals: Record<string, string>};
  const mobile = useH5Viewport();
  const [rows, setRows] = useState<UsagePage>();
  const session = useRequestSession("usage");
  const action = useAsyncAction();
  const kind = (r: Usage) => r.kind === "TEST" ? "连接测试" : r.kind === "LEARN" ? "样图学习" : r.kind === "DESCRIBE" ? "AI描述" : "作图";
  const cost = (r: Usage) => r.usage.cost ? r.usage.source + " " + r.usage.cost + " " + r.usage.currency : "费用未知";
  return <div className="ui-stack ai-model-usage">
    <PermissionButton permission="artwork.usage.read" loading={action.pending} onClick={() => void action.run(async () => {
      const token = session.start();
      const result = await request<UsagePage>("usage");
      if (session.isCurrent(token)) setRows(result);
    })}>查看最近 50 次调用</PermissionButton>
    {action.error && <Alert type="error" message={action.error.message} />}
    {rows && <div className="ai-model-usage__summary">共 {rows.items.length} 次 · {rows.unknown} 次费用未知
      {Object.entries(rows.totals).map(([group, value]) => <span key={group}> · {group} {value}</span>)}</div>}
    {mobile ? rows?.items.map((r, i) => <div key={i}>#{r.job_id} · {kind(r)} · {r.mode === "LOCAL" ? "本地" : "云端"} · {r.model} · {r.usage.total_tokens ?? "未知"} tokens · {cost(r)}</div>)
      : rows && <DataTable ariaLabel="作图与描述调用记录" rowKey="index" rows={rows.items.map((row, index) => ({ ...row, index }))}
        loading={action.pending} pagination={false}
        emptyText="暂无作图与描述调用记录" columns={[
          { title: "任务", key: "job", render: (_, row) => "#" + row.job_id },
          { title: "用途", key: "kind", render: (_, row) => kind(row) },
          { title: "执行方式", key: "mode", render: (_, row) => row.mode === "LOCAL" ? "本地" : "云端" },
          { title: "模型", key: "model", dataIndex: "model" },
          { title: "Token", key: "tokens", align: "right", render: (_, row) => row.usage.total_tokens?.toLocaleString("zh-CN") ?? "未知" },
          { title: "费用", key: "cost", align: "right", render: (_, row) => cost(row) },
        ]} />}
  </div>;
}
