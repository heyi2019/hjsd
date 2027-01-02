import { HelpHint } from "@/shared/ui/HelpHint";
import { useState } from "react";
import { Alert, Checkbox } from "antd";
import { useSession, type Permission } from "@/shared/state/session";
import type { ColumnsType } from "antd/es/table";
import { normalizeError } from "@/shared/api/client";
import type { StudioImportPreview } from "@/shared/api/studioImport.api";
import type { PayrollImportPreview } from "@/shared/api/payrollImport.api";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { downloadBlob } from "@/shared/api/download";
import { useImportSession } from "./useImportSession";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { DataTable, MoneyText, PermissionButton } from "@/shared/ui";
import { ImportActions, ImportFile, ImportSteps } from "./ImportControls";
import { emptyFilter, ImportIssues, matchesPosition } from "./ImportIssues";
import { amountSummary } from "./importSummary";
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
type ExcelRow = { row: number; amount: string; direction?: string; kind?: string };

export function ExcelImportPanel<Row extends ExcelRow>(props: Props<Row>) {
  const { dataOwnerKey } = useSession();
  return <ExcelWorkspace key={dataOwnerKey} {...props} />;
}

function ExcelWorkspace<Row extends ExcelRow>({ title, subject, description, templateHelp, permission, resultLabel, api, columns }: Props<Row>) {
  const [filter, setFilter] = useState(emptyFilter);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview<Row> | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState("");
  const request = useImportSession();
  const { pending } = request;
  const previous = preview?.duplicate;
  const ready = !!preview?.rows.length && !preview.errors.length && count === null && (!previous || confirmed);
  async function run(action: "download" | "preview" | "execute") {
    if (action === "execute" && !ready) return;
    const token = request.start(action);
    if (token === null) return;
    setError("");
    try {
      if (action === "download") {
        const blob = await api.template();
        if (request.isCurrent(token)) downloadBlob(blob, `${subject}导入模板.xlsx`);
      } else if (file && action === "preview") {
        setPreview(null); setConfirmed(false); setFilter(emptyFilter);
        const result = await api.preview(file);
        if (request.isCurrent(token)) setPreview(result);
      } else if (file && ready) {
        const result = await api.execute(file, request.key(), previous?.confirmation);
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
      request.finish(token);
    }
  }
  const downloadButton = <PermissionButton permission={permission} loading={pending === "download"} disabled={!!pending} onClick={() => void run("download")}>下载{subject}模板</PermissionButton>;
  return <ListCard title={title} className="order-import-panel settings-record-card">
    <div className="ui-stack">
      <ImportSteps file={file} ready={ready} done={count !== null} />
      <p>{description}</p>
      <div className="import-source">
        {templateHelp ? <HelpHint label={subject + "模板"} text={downloadButton}>{templateHelp}</HelpHint> : downloadButton}
        <ImportFile subject={subject} file={file} disabled={pending === "execute" || pending === "download"} change={next => {
          request.invalidate();
          setFile(next); setPreview(null); setConfirmed(false); setCount(null); setError(""); setFilter(emptyFilter);
        }} />
      </div>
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
        <div className="import-summary">
          <strong>{preview.errors.length ? "有效行试算" : "本批核对"} · {preview.rows.length} 笔 · 错误 {preview.errors.length} 条</strong>
          <div>{amountSummary(preview.rows, permission === "payroll.manage")}</div>
          {count === null && <div>{permission === "payroll.manage" ? "追加历史工资明细，发放时才生成流水。" : "确认后整批登记工作室运营流水。"}</div>}
        </div>
        <ImportIssues filter={filter} change={setFilter} issues={preview.errors} />
        {preview.errors.length > 0 && <DataTable rowKey="row" rows={preview.errors.filter(item => matchesPosition(filter, item.row))}
          h5Summary={["row", "message"]} pageSize={20} emptyText="该行没有错误" columns={[{ title: "文件行号", dataIndex: "row" }, { title: "错误", dataIndex: "message" }]} />}
        {!filter.errorsOnly && <DataTable rowKey="row" rows={preview.rows.filter(row => matchesPosition(filter, row.row))}
          h5Summary={permission === "payroll.manage" ? ["row", "recognized_on", "employee", "project", "amount"] : ["row", "direction", "category", "amount"]}
          pageSize={20} scroll={{ x: 700 }} columns={columns} />}
      </>}
      <ImportActions permission={permission} previewing={pending === "preview"} executing={pending === "execute"}
        canCheck={!!file && !pending && count === null} ready={ready && !pending}
        check={() => void run("preview")} execute={() => void run("execute")} />
    </div>
  </ListCard>;
}
