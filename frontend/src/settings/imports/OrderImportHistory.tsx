import { useState } from "react";
import { Alert, Input, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { operatorDisplayName } from "@/shared/lib/operatorDisplay";
import { ConfirmButton, DataTable, ErrorBanner } from "@/shared/ui";
import { StringDateField } from "@/shared/ui/DateField";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import type { ImportHistory } from "@/shared/api/orderImport.api";
import type { useOrderImport } from "./useOrderImport";

export function OrderImportHistory({ state, mobile, arrange }: {
  state: ReturnType<typeof useOrderImport>; mobile: boolean;
  arrange: ReturnType<typeof useListViewColumns>["arrange"];
}) {
  const { history, historyTotal, historyPage, historyPageSize, changeHistoryPage, historyError,
    historyUnavailable, historyLoading, refreshHistory, revertingId, executing, revert, filters, setFilters } = state;
  const [draft, setDraft] = useState(filters);
  const invalid = Boolean(draft.from_date && draft.to_date && draft.from_date > draft.to_date);
  function query() {
    if (!invalid) setFilters(Object.fromEntries(Object.entries(draft).flatMap(([key, value]) =>
      value?.trim() ? [[key, value.trim()]] : [])));
  }
  const columns: ColumnsType<ImportHistory> = [
    { title: "导入时间", dataIndex: "imported_at", render: (value: string) => formatDateTimeMinute(value) },
    { title: "文件", dataIndex: "file_name" },
    { title: "操作人", key: "actor", dataIndex: "actor_display_name", render: operatorDisplayName },
    { title: "处理结果", key: "result", render: (_, row) => `新建 ${row.created} · 更新 ${row.updated} · 跳过 ${row.skipped}` },
    { title: "状态", key: "status", render: (_, row) => row.status === "reverted" ? "已撤回" : "已导入" },
    { title: "操作", key: "actions", render: (_, row) => row.reversible ? <ConfirmButton
      permission="order.import.revert"
      title="确认撤回本次导入？"
      description={<>
        <div>{row.file_name} · {formatDateTimeMinute(row.imported_at)}</div>
        <div>原批次新建 {row.created} 单、更新 {row.updated} 单、新增库存 {row.inventories_created ?? 0} 条，跳过 {row.skipped} 单。</div>
        <div>撤回将恢复原有记录并移除本批新增数据。后续发生变更的记录不能直接撤回。</div>
      </>}
      okText="确认撤回"
      disabled={executing || revertingId !== null || historyLoading}
      onConfirm={() => revert(row.id)}
    >撤回</ConfirmButton> : <Typography.Text type="secondary">{row.status === "reverted" ? "—" : row.reason || "不可撤回"}</Typography.Text> },
  ];
  return <>
    <div className="import-history-filters">
      <Input aria-label="导入文件名" placeholder="文件名" allowClear maxLength={255} value={draft.file_name ?? ""}
        onChange={e => setDraft({ ...draft, file_name: e.target.value })} onPressEnter={query} />
      <Input aria-label="导入操作人" placeholder="姓名或账号全称" allowClear maxLength={128} value={draft.actor ?? ""}
        onChange={e => setDraft({ ...draft, actor: e.target.value })} onPressEnter={query} />
      <label>开始日期<StringDateField value={draft.from_date} onChange={value => setDraft({ ...draft, from_date: value })} /></label>
      <label>结束日期<StringDateField value={draft.to_date} onChange={value => setDraft({ ...draft, to_date: value })} /></label>
      <LocalActionButton onView={query} disabled={invalid}>查询</LocalActionButton>
      <LocalActionButton onResetFilter={() => { setDraft({}); setFilters({}); }}>重置</LocalActionButton>
    </div>
    {invalid && <Alert type="warning" message="开始日期不能晚于结束日期" />}
    <ErrorBanner error={historyError ? { message: historyError } : null} onRetry={historyUnavailable ? () => void refreshHistory() : undefined} retrying={historyLoading} />
    <DataTable<ImportHistory> loadFailed={historyUnavailable} className="settings-summary-records" h5Summary={["file_name", "imported_at", "status"]}
      size="small" rowKey={(row) => String(row.id)} rows={history} retainResult={state.retainHistory} loading={historyLoading}
      controlledPaging page={historyPage} pageSize={historyPageSize} total={historyTotal} onPageChange={changeHistoryPage}
      emptyText={historyUnavailable ? "导入记录不可用，请重新加载" : Object.keys(filters).length ? "没有匹配的导入记录" : "暂无导入记录"} scroll={mobile ? { x: 820 } : undefined} columns={arrange(columns)} />
  </>;
}
