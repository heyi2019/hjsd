import { HelpHint } from "@/shared/ui/HelpHint";
import { useRef, useState } from "react";
import { Alert, Checkbox, Space } from "antd";
import type { Permission } from "@/shared/state/session";
import type { ColumnsType } from "antd/es/table";
import { normalizeError } from "@/shared/api/client";
import type { StudioImportPreview } from "@/shared/api/studioImport.api";
import type { PayrollImportPreview } from "@/shared/api/payrollImport.api";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { downloadBlob } from "@/shared/api/download";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { DataTable, MoneyText, PermissionButton } from "@/shared/ui";
import "./OrderImportPanel.css";

type Preview<Row> = {
  rows: Row[];
  errors: { row: number; message: string }[];
  duplicate?: StudioImportPreview["duplicate"] | PayrollImportPreview["duplicate"];
};
interface Props<Row> {
  title: string; subject: string; description: string; templateHelp?: string; permission: Permission; resultLabel: string;
  api: { template: () => Promise<Blob>; preview: (file: File) => Promise<Preview<Row>>; execute: (file: File, key: string, confirmation?: string) => Promise<{ count: number }> };
  columns: ColumnsType<Row>;
}
export function ExcelImportPanel<Row extends { row: number }>({ title, subject, description, templateHelp, permission, resultLabel, api, columns }: Props<Row>) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview<Row> | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const busy = useRef(false);
  const request = useLatestRequest();
  const draft = useIdempotencyDraft();
  const previous = preview?.duplicate;
  const ready = !!preview?.rows.length && !preview.errors.length && count === null && (!previous || confirmed);
  async function run(action: "download" | "preview" | "execute") {
    if (busy.current) return;
    busy.current = true;
    const token = request.start();
    setPending(action); setError("");
    try {
      if (action === "download") {
        const blob = await api.template();
        if (request.isCurrent(token)) downloadBlob(blob, `${subject}导入模板.xlsx`);
      } else if (file && action === "preview") {
        setPreview(null); setConfirmed(false);
        const result = await api.preview(file);
        if (request.isCurrent(token)) setPreview(result);
      } else if (file && ready) {
        const result = await api.execute(file, draft.get().key, previous?.confirmation);
        if (request.isCurrent(token)) setCount(result.count);
      }
    } catch (err) {
      if (request.isCurrent(token)) {
        const failure = normalizeError(err);
        setError(failure.message);
        if (failure.code === "POSSIBLE_DUPLICATE") {
          setPreview(null); setConfirmed(false);
        }
      }
    } finally {
      busy.current = false;
      if (request.isCurrent(token)) setPending(null);
    }
  }
  const downloadButton = <PermissionButton permission={permission} loading={pending === "download"} disabled={!!pending} onClick={() => void run("download")}>下载{subject}模板</PermissionButton>;
  return <ListCard title={title} className="order-import-panel settings-record-card">
    <div className="ui-stack">
      <p>{description}</p>
      <Space wrap className="order-import-actions">
        {templateHelp ? <HelpHint label={subject + "模板"} text={downloadButton}>{templateHelp}</HelpHint> : downloadButton}
        <label className="order-import-file ui-file-picker">
          <span className="order-import-file__button">选择文件</span>
          <span className="order-import-file__name">{file?.name ?? "尚未选择"}</span>
          <input aria-label={`选择${subject}文件`} type="file" accept=".xlsx" disabled={!!pending} onChange={e => {
            request.invalidate(); draft.reset(); setFile(e.target.files?.[0] ?? null); setPreview(null); setConfirmed(false); setCount(null); setError("");
          }} />
        </label>
        <PermissionButton permission={permission} loading={pending === "preview"} disabled={!file || !!pending || count !== null} onClick={() => void run("preview")}>预检文件</PermissionButton>
        <PermissionButton permission={permission} type="primary" loading={pending === "execute"} disabled={!!pending || !ready} onClick={() => void run("execute")}>确认导入</PermissionButton>
      </Space>
      {error && <Alert type="error" showIcon message={error} />}
      {count !== null && <Alert type="success" showIcon message={`已导入 ${count} 笔${resultLabel}`} />}
      {preview && <>
        {count === null && (previous ? <Alert type="warning" showIcon
          message={"bonus" in previous ? "相同批次已导入，再次导入会重复计算工资" : "相同批次已导入，再次导入会重复记账"} description={<>
          <p>{previous.actor} 于 {formatDateTimeMinute(previous.imported_at)} 导入 {previous.count} 笔，
            {"bonus" in previous
              ? <>奖金 <MoneyText value={previous.bonus} yuan />，扣款 <MoneyText value={previous.deduction} yuan /></>
              : <>收入 <MoneyText value={previous.income} yuan />，支出 <MoneyText value={previous.expense} yuan /></>}。</p>
          <Checkbox checked={confirmed} disabled={!!pending} onChange={e => setConfirmed(e.target.checked)}>
            已核对原记录，确认是另一批业务
          </Checkbox>
        </>} /> : <Alert type={preview.errors.length ? "warning" : "info"} message={preview.errors.length ? "预检发现错误，请修改文件后重新选择并预检" : `预检通过，共 ${preview.rows.length} 笔`} />)}
        {preview.errors.length > 0 && <DataTable rowKey="row" rows={preview.errors} pageSize={20} columns={[{ title: "文件行号", dataIndex: "row" }, { title: "错误", dataIndex: "message" }]} />}
        <DataTable rowKey="row" rows={preview.rows} pageSize={20} scroll={{ x: 700 }} columns={columns} />
      </>}
    </div>
  </ListCard>;
}
