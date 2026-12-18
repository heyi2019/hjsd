import { Alert, Input, Space } from "antd";
import { useEffect, useState } from "react";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { ErrorBanner } from "@/shared/ui/ErrorBanner";
import { PermissionButton } from "@/shared/ui/PermissionButton";
import { DataTable } from "@/shared/ui/DataTable";
import { ListPanelCard } from "@/shared/ui/ListPanelCard";
import type { WeiboJob } from "@/shared/api/weiboWorkbench.api";

const statusText: Record<string, string> = {
  ready: "待发布", paused: "已暂停", unknown: "待核对", sent: "已发出",
  preview: "已预填", duplicate: "疑似重复 · 未发送",
};

type Props = {
  section: "queue" | "records" | "settings";
  jobs: WeiboJob[];
  interval: string;
  daily: string;
  onSaveSettings: (interval: string, daily: string) => Promise<void>;
  onRefresh: () => void;
  refreshPending: boolean;
  error: string | null;
};

export function PublisherActivity({ section, jobs, interval, daily, onSaveSettings, onRefresh, refreshPending, error }: Props) {
  const { run, pending, error: actionError } = useAsyncAction();
  const [intervalValue, setIntervalValue] = useState(interval);
  const [dailyValue, setDailyValue] = useState(daily);
  const [saved, setSaved] = useState(false);
  const settings = section === "settings";
  const title = settings ? "发布频率" : section === "queue" ? "待处理任务" : "已发微博";

  useEffect(() => { setIntervalValue(interval); setDailyValue(daily); setSaved(false); }, [interval, daily]);

  function save() {
    void run(async () => {
      await onSaveSettings(intervalValue, dailyValue);
      setSaved(true);
    });
  }

  const rows = section === "queue"
    ? jobs.filter(job => !["sent", "unknown"].includes(job.status))
    : jobs.filter(job => ["sent", "unknown"].includes(job.status));

  return <ListPanelCard title={title} sortAction={<PermissionButton permission="weibo.use" disabled={refreshPending}
    onClick={onRefresh}>刷新</PermissionButton>} notices={<>
      {error && <Alert type="error" showIcon message={error} />}
      <ErrorBanner error={actionError} />
    </>}>
    {settings ? <>
      <fieldset disabled={pending} className="weibo-product-fields">
        <label>发布间隔（秒）<Input value={intervalValue} onChange={e => { setIntervalValue(e.target.value); setSaved(false); }} /></label>
        <label>每日发布上限（条）<Input value={dailyValue} onChange={e => { setDailyValue(e.target.value); setSaved(false); }} /></label>
      </fieldset>
      <Space><PermissionButton permission="weibo.use" type="primary" loading={pending} onClick={save}>保存发布频率</PermissionButton>
        {saved && <span role="status">已保存</span>}</Space></> :
      <DataTable rowKey="id" rows={rows} ariaLabel={title} loading={refreshPending}
        columns={[
          { title: "我方编码", dataIndex: "code" },
          { title: "微博售价（元）", dataIndex: "price", render: (v: string | null) => v ?? "—" },
          { title: "配图数", dataIndex: "payload", render: (_: unknown, job: WeiboJob) => Number(job.payload?.count ?? 0) },
          { title: "任务状态", dataIndex: "status", render: (v: string) => statusText[v] ?? v },
        ]} emptyText={"暂无" + title} />}
  </ListPanelCard>;
}
