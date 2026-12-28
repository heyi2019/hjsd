import { ControlOutlined, DownloadOutlined, HistoryOutlined, UndoOutlined, UploadOutlined } from "@ant-design/icons";
import { HelpHint } from "@/shared/ui/HelpHint";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { Alert, Space } from "antd";
import { useRef, useState } from "react";
import { downloadBlob } from "@/shared/api/download";
import { auditApi } from "@/shared/api/reports.api";
import type { AuditLogRow } from "@/shared/api/types/ops";
import type { OptionItem } from "@/shared/api/types/common";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { operatorDisplayName } from "@/shared/lib/operatorDisplay";
import { PermissionButton } from "@/shared/ui";
import { BUSINESS_REMINDER_CONFIG_CODE, buildBusinessReminderOptions, DEFAULT_BUSINESS_REMINDER_CONFIG, type BusinessReminderConfig } from "./businessReminderConfig";
import { readReminderBackup, reminderBackup } from "./reminderBackup";
import { reminderChanges } from "./reminderChanges";

function snapshot(value: unknown): OptionItem[] {
  const options = (value as { options?: unknown } | null)?.options;
  return Array.isArray(options) ? options.filter(item => typeof item?.value === "string" && typeof item.label === "string") : [];
}

function Changes({ changes }: { changes: ReturnType<typeof reminderChanges> }) {
  if (!changes.length) return <p>没有配置项变化</p>;
  return <ul>{changes.map(item => <li key={item.key}>{item.label}　{item.before} → {item.after}</li>)}</ul>;
}

export function ReminderConfigTools({ saved, apply }: {
  saved: BusinessReminderConfig;
  apply: (value: BusinessReminderConfig) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const session = useRequestSession(saved);
  const [pending, setPending] = useState<"file" | "history" | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState("");
  const [history, setHistory] = useState<AuditLogRow[] | null>(null);
  const [preview, setPreview] = useState<{ title: string; value: BusinessReminderConfig } | null>(null);
  const changes = preview ? reminderChanges(buildBusinessReminderOptions(saved), buildBusinessReminderOptions(preview.value)) : [];
  const clear = () => {
    setError("");
    setHistory(null);
    setPreview(null);
  };
  const load = async (file?: File) => {
    const token = session.start();
    clear();
    setPending(file ? "file" : "history");
    try {
      if (file) {
        if (file.size > 65536) throw new Error("配置文件不能超过 64 KB");
        const text = await file.text();
        if (!session.isCurrent(token)) return;
        setPreview({ title: "导入配置", value: { ...readReminderBackup(text), profitStartDate: saved.profitStartDate } });
      } else {
        const result = await auditApi.list({ option_set_codes: BUSINESS_REMINDER_CONFIG_CODE, limit: 20 });
        if (session.isCurrent(token)) setHistory(result.items);
      }
    } catch (err) {
      if (session.isCurrent(token)) setError(!file ? "修改历史加载失败，请重试" :
        err instanceof SyntaxError ? "文件不是有效的 JSON" : err instanceof Error ? err.message : "读取配置失败");
    } finally {
      if (session.isCurrent(token)) setPending(null);
    }
  };
  return <div className="reminder-config-tools">
    <strong><ControlOutlined aria-hidden /><HelpHint label="提醒共享配置" text="共享配置">包含消息通知、库存预警、自动化规则、界面文案和操作日志显示。导出仅包含已保存的设置，分润起算日期单独维护。</HelpHint></strong>
    <input hidden ref={input} type="file" aria-label="选择配置文件" accept=".json,application/json" onChange={event => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) void load(file);
    }} />
    <div className="reminder-tools-actions">
      <PermissionButton permission="option-set.reminders" icon={<DownloadOutlined aria-hidden />} disabled={busy} onClick={() => {
        try {
          downloadBlob(new Blob([reminderBackup(saved)], { type: "application/json" }), "业务提醒配置.json");
        } catch { setError("配置导出失败，请重试"); }
      }}>导出配置</PermissionButton>
      <PermissionButton permission="option-set.reminders" icon={<UploadOutlined aria-hidden />} disabled={busy} loading={pending === "file"} onClick={() => input.current?.click()}>导入配置</PermissionButton>
      <PermissionButton permission="option-set.reminders" icon={<UndoOutlined aria-hidden />} disabled={busy} onClick={() => {
        clear();
        setPreview({ title: "恢复默认", value: { ...DEFAULT_BUSINESS_REMINDER_CONFIG, profitStartDate: saved.profitStartDate } });
      }}>恢复默认</PermissionButton>
      <PermissionButton permission="audit.read" icon={<HistoryOutlined aria-hidden />} disabled={busy} loading={pending === "history"} onClick={() => history ? clear() : void load()}>
        {history ? "收起历史" : "修改历史"}
      </PermissionButton>
    </div>
    {error && <Alert type="error" message={error} />}
    {preview && <Alert type="info" message={preview.title + "预览 · " + changes.length + " 项变化"} description={<>
      <Changes changes={changes} />
      <Space wrap>
        <PermissionButton permission="option-set.reminders" disabled={!changes.length} onClick={() => apply(preview.value)}>载入草稿</PermissionButton>
        <PermissionButton permission="option-set.reminders" onClick={clear}>关闭预览</PermissionButton>
        <span>保存配置后才会生效</span>
      </Space>
    </>} />}
    {history && <section aria-label="修改历史">
      <strong>{history.length ? "最近修改记录（最多 20 条）" : "暂无修改记录"}</strong>
      {history.map(row => <H5Disclosure key={row.id} summary={<span>{formatDateTimeMinute(row.occurred_at)} · {operatorDisplayName(row.actor_display_name)}</span>}>
        <div className="h5-detail-panel">
          <Changes changes={reminderChanges(snapshot(row.before), snapshot(row.after))} />
        </div>
      </H5Disclosure>)}
    </section>}
  </div>;
}
