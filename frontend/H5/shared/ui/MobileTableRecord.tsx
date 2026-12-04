import type { ColumnType, ColumnsType } from "antd/es/table";
import { isValidElement, useState, type ReactNode } from "react";
import { columnKey } from "@/shared/lib/listColumns";
import "./MobileTableRecord.css";

export function fieldsOf<T>(columns: ColumnsType<T>): ColumnType<T>[] {
  return columns.flatMap((column) => {
    if (column.hidden) return [];
    return "children" in column ? fieldsOf(column.children) : [column];
  });
}

function fieldValue<T>(column: ColumnType<T>, row: T, index: number): ReactNode {
  const path = column.dataIndex;
  let value: unknown = row;
  for (const key of Array.isArray(path) ? path : path == null || path === "" ? [] : [path]) {
    value = value == null ? undefined : (value as Record<string, unknown>)[String(key)];
  }
  const rendered = column.render ? column.render(value, row, index) : value;
  if ((rendered == null || rendered === "") && columnKey(column) === "actions") return null;
  if (rendered == null || rendered === "") return "—";
  if (typeof rendered === "object" && "children" in rendered && !isValidElement(rendered)) {
    return rendered.children as ReactNode;
  }
  return rendered as ReactNode;
}

export function RecordFields<T>({ fields, row, index }: { fields: ColumnType<T>[]; row: T; index: number }) {
  return <dl className="mobile-record__fields">{fields.map((column, position) => {
    const label = typeof column.title === "function" ? column.title({}) : column.title;
    const key = columnKey(column) || (typeof label === "string" ? label : position);
    const value = fieldValue(column, row, index);
    if (key === "actions" && value == null) return null;
    return <div key={key} data-field-key={columnKey(column)} className={label === "操作" ? "mobile-record__actions" : undefined}>
      <dt>{label}</dt><dd>{value}</dd>
    </div>;
  })}</dl>;
}

function MobileTableRecord<T>({ primary, secondary, row, index }: {
  primary: ColumnType<T>[]; secondary: ColumnType<T>[]; row: T; index: number;
}) {
  const [open, setOpen] = useState(false);
  return <div className="mobile-record" onClick={(event) => {
    // 行点击可能展开合约或分润明细。卡片内控件只执行自身的操作。
    if (event.target instanceof Element && event.target.closest("button, a, input, label, select, [role=button], [role=switch]")) event.stopPropagation();
  }}>
    <RecordFields fields={primary} row={row} index={index} />
    {secondary.length > 0 && <>
      <button type="button" className="mobile-record__toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "收起字段" : "更多字段"}
      </button>
      {open && <RecordFields fields={secondary} row={row} index={index} />}
    </>}
  </div>;
}

/** 从配置过滤后的列生成手机摘要，复用该列现有的金额、权限按钮及自定义字段渲染。 */
export function mobileRecordColumns<T>(columns: ColumnsType<T>, summary: readonly string[]): ColumnsType<T> {
  const fields = fieldsOf(columns);
  const primary: ColumnType<T>[] = [];
  for (const key of summary) {
    const field = fields.find((column) => columnKey(column) === key || column.dataIndex === key || column.title === key);
    if (field && !primary.includes(field)) primary.push(field);
  }
  if (!primary.length && fields.length) primary.push(fields[0]);
  const secondary = fields.filter((column) => !primary.includes(column));
  return [{
    key: "mobile-record", title: "记录",
    render: (_, row, index) => <MobileTableRecord primary={primary} secondary={secondary} row={row} index={index} />,
  }];
}
