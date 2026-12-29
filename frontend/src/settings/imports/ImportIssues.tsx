import { Checkbox, Input } from "antd";
import { downloadBlob } from "@/shared/api/download";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";

export type Issue = { sheet?: string; row?: number | null; message: string };
export const emptyFilter = { errorsOnly: false, position: "" };
export type IssueFilter = typeof emptyFilter;

export function matchesPosition(filter: IssueFilter, row?: number | null) {
  return !filter.position || String(row) === filter.position;
}

function cell(value: string) {
  // Excel / WPS 打开错误报告时，用户填写的内容必须保留为文本。
  const safe = /^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export function exportIssues(issues: Issue[]) {
  const lines = issues.map(item => [item.sheet ?? "", String(item.row ?? ""), item.message].map(cell).join(","));
  downloadBlob(new Blob(["\uFEFF工作表,文件行号,错误信息\r\n", lines.join("\r\n")], { type: "text/csv;charset=utf-8" }), "导入错误明细.csv");
}

export function ImportIssues({ issues, filter, change }: {
  issues: Issue[]; filter: IssueFilter; change: (value: IssueFilter) => void;
}) {
  return <div className="import-issues">
    <Input aria-label="定位文件行号" placeholder="输入文件行号" allowClear inputMode="numeric" maxLength={8}
      value={filter.position} onChange={event => change({ ...filter, position: event.target.value.replace(/\D/g, "") })} />
    {!!issues.length && <>
      <Checkbox checked={filter.errorsOnly} onChange={event => change({ ...filter, errorsOnly: event.target.checked })}>只看错误</Checkbox>
      <LocalActionButton type="link" onView={() => exportIssues(issues)}>导出错误明细</LocalActionButton>
    </>}
  </div>;
}
