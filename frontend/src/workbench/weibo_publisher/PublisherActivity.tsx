import { Alert, Input, Space } from "antd";
import { useEffect, useState } from "react";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { ExportButton } from "@/shared/ui/ExportButton";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { ListPanelCard } from "@/shared/ui/lists/ListPanelCard";
import { StatusTag } from "@/shared/ui/StatusTag";
import { weiboWorkbenchApi, type WeiboJob } from "@/shared/api/weiboWorkbench.api";

const statusText: Record<string, string> = {
  ready: "待发布", paused: "已暂停", unknown: "待核对", sent: "已发出",
  preview: "已预填", duplicate: "疑似重复 · 未发送",
};
const statusKind: Record<string, string> = {
  ready: "processing", paused: "warning", unknown: "warning", sent: "success",
  preview: "processing", duplicate: "error",
};

type Props = {
  section: "queue" | "records" | "settings";
  jobs: WeiboJob[];
  interval: string;
  daily: string;
  onSaveSettings: (interval: string, daily: string) => Promise<void>;
  revision: string;
  onRefresh: () => void;
  refreshPending: boolean;
  error: string | null;
};

async function waitResult(id: number, label: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 60; i++) {
    const done = (await weiboWorkbenchApi.commands(undefined, id)).find(c => c.id === id);
    if (done && ["SUCCEEDED", "FAILED"].includes(done.status)) {
      if (done.status === "FAILED") throw new Error(done.error || `${label}失败。`);
      return done.result || {};
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`${label}超时，请查看最近任务。`);
}

function exportLedger(jobs: WeiboJob[]) {
  const cell = (v: unknown) => {
    const text = String(v ?? "");
    return '"' + (/^[=+@-]/.test(text) ? "'" : "") + text.replace(/"/g, '""') + '"';
  };
  const cols = ["我方编号", "商品编号", "发布售价", "超话链接", "文案", "配图数", "状态", "创建时间", "最后更新"];
  const lines = [cols, ...jobs.map(j => [j.code, j.goods, j.price ?? "", j.payload?.url ?? "", j.payload?.copy ?? "",
    j.payload?.count ?? 0, statusText[j.status] ?? j.status, j.payload?.created ?? "", j.payload?.updated ?? ""])];
  const csv = "\uFEFF" + lines.map(row => row.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = `微博铺货台账_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  URL.revokeObjectURL(url);
}

export function PublisherActivity({ section, jobs, interval, daily, onSaveSettings, revision, onRefresh, refreshPending, error }: Props) {
  const { run, pending, error: actionError } = useAsyncAction();
  const [intervalValue, setIntervalValue] = useState(interval);
  const [dailyValue, setDailyValue] = useState(daily);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const settings = section === "settings";
  const title = settings ? "发布频率" : section === "queue" ? "待处理任务" : "已发微博";

  useEffect(() => { setIntervalValue(interval); setDailyValue(daily); setSaved(false); }, [interval, daily]);

  function save() {
    void run(async () => {
      await onSaveSettings(intervalValue, dailyValue);
      setSaved(true);
    });
  }

  async function publish(preview: boolean) {
    const cmd = await weiboWorkbenchApi.submit("publish", { preview, confirmed: !preview, revision, interval: intervalValue, daily: dailyValue });
    return waitResult(cmd.id, preview ? "预填检查" : "发布");
  }

  async function confirmPublication() {
    try {
      await publish(false);
    } finally {
      setConfirming(false);
      onRefresh();
    }
  }

  const lookup = (job: WeiboJob) => void run(async () => {
    const cmd = await weiboWorkbenchApi.submit("lookup", { id: job.id });
    return waitResult(cmd.id, "查帖");
  });

  const verify = (job: WeiboJob) => void run(async () => {
    const cmd = await weiboWorkbenchApi.submit("verifyPublication", { id: job.id });
    return waitResult(cmd.id, "核对原帖");
  });

  const rows = section === "queue"
    ? jobs.filter(job => !["sent", "unknown"].includes(job.status))
    : jobs.filter(job => ["sent", "unknown"].includes(job.status));

  const publishCount = rows.filter(job => ["ready", "paused"].includes(job.status)).length;

  return <ListPanelCard className="ui-list-card--actions" title={title}
    titleExtra={settings ? undefined : <span className="weibo-count">共 {rows.length} 条</span>}
    help={settings ? "以下频率仅用于当前账号。保存设置不会发起发布。" : undefined}
    createAction={<Space className="ui-toolbar-tools" wrap>
      {settings && saved && <span role="status">已保存</span>}
      <PermissionButton permission="weibo.use" disabled={refreshPending} onClick={onRefresh}>刷新</PermissionButton>
      {!settings && <ExportButton permission="weibo.use" aria-label="导出台账" title="导出台账" onClick={() => exportLedger(jobs)} />}
      {section === "queue" && <>
        <PermissionButton permission="weibo.publish" disabled={pending} onClick={() => void run(() => publish(true)).then(onRefresh)}>预填检查</PermissionButton>
        <PermissionButton permission="weibo.publish" type="primary" disabled={pending || refreshPending}
          onClick={() => setConfirming(true)}>确认发布</PermissionButton>
      </>}
      {settings && <PermissionButton permission="weibo.settings" type="primary" loading={pending} onClick={save}>保存发布频率</PermissionButton>}
    </Space>} notices={<>
    {error && <Alert type="error" showIcon message={error} />}
    <ErrorBanner error={actionError} />
  </>}>
    {section === "queue" && <ConfirmDialog open={confirming} title="确认公开发布微博？"
      description={`请核对微博账号、图文和超话。待发布及暂停共 ${publishCount} 条，间隔至少 ${intervalValue} 秒，每日上限 ${dailyValue} 条。`}
      okText="公开发布" onConfirm={confirmPublication} onCancel={() => setConfirming(false)} />}
    {settings ?
      <fieldset disabled={pending} className="weibo-fields weibo-fields--pair">
        <label>发布间隔（秒）<Input value={intervalValue} onChange={e => { setIntervalValue(e.target.value); setSaved(false); }} /></label>
        <label>每日发布上限（条）<Input value={dailyValue} onChange={e => { setDailyValue(e.target.value); setSaved(false); }} /></label>
      </fieldset>
    :
      <DataTable rowKey="id" rows={rows} ariaLabel={title} loading={refreshPending}
        columns={[
          { title: "我方编码", dataIndex: "code" },
          { title: "微博售价（元）", dataIndex: "price", render: (v: string | null) => v ?? "—" },
          { title: "配图数", dataIndex: "payload", render: (_: unknown, job: WeiboJob) => Number(job.payload?.count ?? 0) },
          { title: "任务状态", dataIndex: "status", render: (v: string) => <StatusTag status={statusKind[v] ?? "default"} label={statusText[v] ?? v} /> },
          { title: "操作", key: "op", render: (_: unknown, job: WeiboJob) => <Space size={4}>
            <PermissionButton permission="weibo.publish" size="small" disabled={pending} onClick={() => lookup(job)}>查帖</PermissionButton>
            {section === "records" && <PermissionButton permission="weibo.publish" size="small" disabled={pending} onClick={() => verify(job)}>核对</PermissionButton>}
          </Space> },
        ]} emptyText={"暂无" + title} />}
  </ListPanelCard>;
}
