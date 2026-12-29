import { useMemo, useState } from "react";
import { Alert, Space, Typography } from "antd";
import { DataTable } from "@/shared/ui";
import { ListPagination } from "@/shared/ui/lists/ListPagination";
import type { EditableDetail, EditableEvent, ImportRow, ImportPreview } from "@/shared/api/orderImport.api";
import { OrderImportFinancePreview } from "./OrderImportFinancePreview";
import { OrderImportRowEditor } from "./OrderImportRowEditor";
import { ImportIssues, matchesPosition, emptyFilter } from "./ImportIssues";
import { amountSummary, orderSummary } from "./importSummary";
import type { useOrderImport } from "./useOrderImport";

const ACTION_LABEL: Record<ImportRow["action"], string> = { create: "新建", update: "更新", inventory: "补库存", skip: "跳过", error: "有错误" };


function ImportDetailErrors({ errors }: { errors: { sheet: string; row?: number | null; message: string }[] }) {
  const [paging, setPaging] = useState({ errors, page: 1 });
  const page = paging.errors === errors ? paging.page : 1;
  const pageSize = 20;
  const offset = (page - 1) * pageSize;
  return <section className="ui-stack" aria-label="预检明细错误">
    {errors.length > pageSize && <Typography.Text strong>共 {errors.length} 条明细错误</Typography.Text>}
    {errors.slice(offset, offset + pageSize).map((item, index) =>
      <Alert key={offset + index} type="error" message={item.sheet + (item.row ? " 第 " + item.row + " 行" : "") + "：" + item.message} />
    )}
    {errors.length > pageSize && <ListPagination aria-label="预检明细错误分页" current={page} pageSize={pageSize}
      total={errors.length} showSizeChanger={false} onChange={next => setPaging({ errors, page: next })} />}
  </section>;
}

export function OrderImportPreview({ state, preview }: { state: ReturnType<typeof useOrderImport>; preview: ImportPreview }) {
  const { previousPreview, blocked, executing, previewing, applyEdit, existing } = state;
  const [selection, setSelection] = useState({ preview, value: emptyFilter });
  const filter = selection.preview === preview ? selection.value : emptyFilter;
  const orderNumbers = useMemo(
    () => new Map(preview?.rows.map(row => [String(row.row), row.order_no])),
    [preview?.rows],
  );
  const errorsFor = useMemo(() => {
    const sheets = new Map<string, Map<number, string[]>>();
    for (const { sheet, row, message } of preview?.detail_errors ?? []) {
      if (row == null) continue;
      const rows = sheets.get(sheet) ?? new Map<number, string[]>();
      const messages = rows.get(row) ?? [];
      messages.push(message);
      rows.set(row, messages);
      sheets.set(sheet, rows);
    }
    return (sheet: string, row: number) => sheets.get(sheet)?.get(row) ?? [];
  }, [preview?.detail_errors]);
  const issues = useMemo(() => [...preview.rows.flatMap(row => row.errors.map(message => ({
    sheet: row.sheet, row: row.row, message,
  }))), ...preview.detail_errors], [preview]);
  const details = useMemo(() => preview.detail_errors.filter(item => matchesPosition(filter, item.row)), [preview, filter]);
  const mainRows = preview.rows.filter(row => matchesPosition(filter, row.row) &&
    (!filter.errorsOnly || row.action === "error" || row.errors.length));
  const show = (item: EditableDetail) => matchesPosition(filter, item.row) &&
    (!filter.errorsOnly || errorsFor(item.sheet, item.row).length > 0);
  const visible = {
    ...preview,
    editable_events: preview.editable_events?.filter(show),
    editable_details: preview.editable_details?.filter(show),
    editable_cashflows: preview.editable_cashflows?.filter(show),
    editable_rebates: preview.editable_rebates?.filter(show),
  };
  return <>
          <Alert type={blocked ? "warning" : "info"} showIcon message={previousPreview ? "当前显示上次预览，请重新预检后再导入" : blocked ? (preview.choices ? "预检发现问题，可修改预览中开放的字段后重新预检" : "预检发现问题，请修正文件后重新预检") : "预检完成，确认后执行导入"} description="预检后仍会在写入时校验业务状态；如果资料变化或明细来源不完整，整批不会写入。" />
          <div className="import-summary">
            <strong>{orderSummary(preview)}</strong>
            {!!preview.editable_cashflows?.length && <div>手工流水试算 · {amountSummary(preview.editable_cashflows)}（不含返点和主表收支）</div>}
            <div>已有订单：{existing === "skip" ? "跳过" : existing === "inventory" ? "补库存" : "更新"}。确认后按整批预检结果导入，筛选仅影响展示。</div>
          </div>
          <ImportIssues issues={issues} filter={filter} change={value => setSelection({ preview, value })} />
          {details.length > 0 && <ImportDetailErrors errors={details} />}
          <DataTable<ImportRow> h5Summary={["position", "order_no", "stock_no", "action", "issues"]}
            size="small" rowKey={(row) => `${row.sheet}-${row.row}`} rows={mainRows} emptyText="没有匹配的主表行" pageSize={20} scroll={{ x: 700 }} columns={[
            { title: "位置", key: "position", render: (_, row) => <Space wrap>
              {`${row.sheet} 第 ${row.row} 行`}
              {row.edit_index !== undefined && row.values && <OrderImportRowEditor
                index={row.edit_index} row={row} values={row.values} choices={preview.choices ?? {}}
                disabled={executing || previewing} onApply={applyEdit} />}
            </Space> },
            { title: "订单号", dataIndex: "order_no" },
            { title: "库存编号", dataIndex: "stock_no", render: (value) => value || "—" },
            { title: "处理", key: "action", render: (_, row) => <Space direction="vertical" size={2}>
              {!row.order_no && !row.errors.length ? "待预检" : ACTION_LABEL[row.action]}
              {row.values && <Typography.Text type="secondary">{Object.entries(row.values)
                .filter(([, value]) => value.trim().length > 0)
                .map(([field, value]) => `${field} ${value}`).join(" · ")}</Typography.Text>}
            </Space> },
            { title: "问题与提示", key: "issues", render: (_, row) => <Space direction="vertical" size={4}>{row.errors.map((item, i) => <Typography.Text type="danger" key={`e${i}`}>{item}</Typography.Text>)}{row.warnings.map((item, i) => <Typography.Text type="secondary" key={`w${i}`}>{item}</Typography.Text>)}</Space> },
          ]} />
          {!!visible.editable_events?.length && <>
            <Typography.Title level={4}>操作明细</Typography.Title>
            <DataTable<EditableEvent> size="small" rowKey="edit_index" rows={visible.editable_events}
              pageSize={20}
              h5Summary={["event_no", "action", "date", "edit"]} scroll={{ x: 860 }} columns={[
                { title: "事件号", dataIndex: "event_no" },
                { title: "动作", dataIndex: "action" },
                { title: "金额", dataIndex: "amount" },
                { title: "动作日期", key: "date", render: (_, row) => row.values["动作时间"] || "—" },
                { title: "操作人", key: "operator", render: (_, row) => row.values["操作人"] || "—" },
                { title: "备注", key: "note", render: (_, row) => row.values["备注"] || "—" },
                { title: "操作", key: "edit", render: (_, row) => <OrderImportRowEditor
                  index={`events:${row.edit_index}`} values={row.values} choices={preview.choices ?? {}}
                  row={{ row: row.row, errors: errorsFor(row.sheet, row.row) }}
                  disabled={executing || previewing} onApply={applyEdit} /> },
              ]} />
          </>}
          <OrderImportFinancePreview preview={visible} errorsFor={errorsFor} disabled={executing || previewing} onApply={applyEdit} />
          {!!visible.editable_details?.length && <>
            <Typography.Title level={4}>订单详情</Typography.Title>
            <DataTable<EditableDetail> size="small" rowKey="edit_index" rows={visible.editable_details}
              pageSize={20}
              h5Summary={["source", "linked", "note", "edit"]} columns={[
                { title: "详情行", key: "source", render: (_, row) => `第 ${row.row} 行` },
                { title: "关联订单", key: "linked", render: (_, row) => {
                  const line = row.values["主表行号"];
                  return line ? `主表第 ${line} 行 · ${orderNumbers.get(line) || "待核对"}` : "待关联";
                } },
                { title: "订单备注", key: "note", render: (_, row) => row.values["订单备注"] || "—" },
                { title: "操作", key: "edit", render: (_, row) => <OrderImportRowEditor
                  index={`details:${row.edit_index}`} values={row.values} choices={preview.choices ?? {}}
                  row={{ row: row.row, errors: errorsFor(row.sheet, row.row) }}
                  disabled={executing || previewing} onApply={applyEdit} /> },
              ]} />
          </>}
  </>;
}
