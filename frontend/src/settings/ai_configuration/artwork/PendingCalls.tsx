import { PermissionButton } from "@/shared/ui";
import { useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Alert, Input } from "antd";
import { artworkSettings as request } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { modelField } from "./modelField";

interface PendingJob {
  id: number; revision: number; error: string; calls: { id: number; model: string; status: string; created: string }[];
}

export function PendingCalls() {
  const mobile = useH5Viewport();
  const [rows, setRows] = useState<PendingJob[]>();
  const [reasons, setReasons] = useState<Record<number, string>>({});
  const action = useAsyncAction();
  const session = useRequestSession("reconcile");
  function check(row?: PendingJob) {
    void action.run(async () => {
      const token = session.start();
      if (row) {
        await request("jobs/" + row.id + "/reconcile", { expected_revision: row.revision, reason: reasons[row.id] });
        if (!session.isCurrent(token)) return;
      }
      const list = await request<PendingJob[]>("calls/pending");
      if (session.isCurrent(token)) setRows(list);
    });
  }
  return <div className="ui-stack ai-model-pending">
    <PermissionButton permission="artwork.configure" loading={action.pending} onClick={() => check()}>核对中断的模型调用</PermissionButton>
    {action.error && <Alert type="error" message={action.error.message} />}
    {rows?.length === 0 && <span>暂无待核对记录</span>}
    {rows?.map(row => <div key={row.id} className="ui-stack">
      <strong>任务 #{row.id} · {row.error}</strong>
      {row.calls.map(call => <div key={call.id}>{call.model} · {call.created} · {call.status}</div>)}
      {modelField(mobile, "核对依据", <Input placeholder="请核实服务商账单和执行结果，填写核对依据" value={reasons[row.id] ?? ""}
        onChange={event => setReasons({ ...reasons, [row.id]: event.target.value })} />)}
      <PermissionButton permission="artwork.configure" loading={action.pending} disabled={(reasons[row.id]?.trim().length ?? 0) < 2}
        onClick={() => check(row)}>确认未执行，允许手动重试</PermissionButton>
    </div>)}
  </div>;
}
