import type { ColumnType, ColumnsType } from "antd/es/table";
import { isValidElement, useState, type ReactNode } from "react";
import { columnKey } from "@/shared/lib/lists/listColumns";
import "./H5TableRecord.css";
import "./H5RecordSummary.css";
import { H5DisclosureButton } from "./H5Disclosure";

export function fieldsOf<T>(columns: ColumnsType<T>): ColumnType<T>[] {
  return columns.flatMap((column) => {
    if (column.hidden) return [];
    return "children" in column ? fieldsOf(column.children) : [column];
  });
}

export function visibleFieldKeys<T>(columns: ColumnsType<T>) {
  return new Set(fieldsOf(columns).map(columnKey));
}

export function isActionColumn<T>(column: ColumnType<T>, label?: ReactNode): boolean {
  return columnKey(column) === "actions" || column.title === "操作" || label === "操作";
}

function fieldValue<T>(column: ColumnType<T>, row: T, index: number, isAction: boolean): ReactNode {
  const path = column.dataIndex ?? (column.render ? undefined : columnKey(column));
  let value: unknown = !column.render && !path ? undefined : row;
  for (const key of Array.isArray(path) ? path : path == null || path === "" ? [] : [path]) {
    value = value == null ? undefined : (value as Record<string, unknown>)[String(key)];
  }
  const rendered = column.render ? column.render(value, row, index) : value;
  if ((rendered == null || rendered === "") && isAction) return null;
  if (rendered == null || rendered === "") return "—";
  if (typeof rendered === "object" && "children" in rendered && !isValidElement(rendered)) {
    return rendered.children as ReactNode;
  }
  return rendered as ReactNode;
}

export function RecordFields<T>({ fields, row, index, className, omitEmpty }: {
  fields: ColumnType<T>[];
  row: T;
  index: number;
  className?: string;
  omitEmpty?: boolean;
}) {
  return <dl className={className ? `h5-record__fields ${className}` : "h5-record__fields"}>{fields.map((column, position) => {
    const label = typeof column.title === "function" ? column.title({}) : column.title;
    const key = columnKey(column) || (typeof label === "string" ? label : position);
    const isAction = isActionColumn(column, label);
    const value = fieldValue(column, row, index, isAction);
    if (isAction && value == null) return null;
    if (omitEmpty && (value === "-" || value === "—")) return null;
    return <div key={key} data-field-key={columnKey(column)} className={isAction ? "h5-record__actions" : undefined}>
      {!isAction && <dt>{label}</dt>}<dd>{value}</dd>
    </div>;
  })}</dl>;
}

function H5TableRecord<T>({ primary, actions, details, renderDetails, defaultOpen, row, index }: {
  primary: ColumnType<T>[]; actions: ColumnType<T>[]; details: ColumnType<T>[]; row: T; index: number;
  renderDetails?: (row: T) => ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  const toggle = (details.length > 0 || renderDetails) && <H5DisclosureButton
    className="h5-record__toggle" expanded={open} onClick={() => setOpen(!open)}
    label={renderDetails ? undefined : (open ? "收起字段" : "更多字段")} />;
  return <div className={`h5-record${actions.length ? " h5-record--secondary-actions" : ""}`} onClick={(event) => {
    // 行点击可能展开合约或分润明细。卡片内控件只执行自身的操作。
    if (event.target instanceof Element && event.target.closest("button, a, input, label, select, [role=button], [role=switch]")) event.stopPropagation();
  }}>
    <RecordFields className="h5-record__summary" fields={primary} row={row} index={index} />
    {actions.length > 0 ? <div className="h5-record__controls"><RecordFields fields={actions} row={row} index={index} />{toggle}</div> : toggle}
    {open && details.length > 0 && <RecordFields fields={details} row={row} index={index} />}
    {open && renderDetails?.(row)}
  </div>;
}

export function summaryFields<T>(fields: ColumnType<T>[], summary: readonly string[]) {
  const primary: ColumnType<T>[] = [];
  for (const key of summary) {
    const field = fields.find((column) => columnKey(column) === key || column.dataIndex === key || column.title === key);
    if (field && !primary.includes(field)) primary.push(field);
  }
  return primary;
}

/** 从配置过滤后的列生成手机摘要，复用该列现有的金额、权限按钮及自定义字段渲染。 */
export function h5RecordColumns<T>(columns: ColumnsType<T>, summary: readonly string[], renderDetails?: (row: T) => ReactNode, defaultOpen?: (row: T) => boolean): ColumnsType<T> {
  const fields = fieldsOf(columns);
  const primary = summaryFields(fields, summary);
  if (!primary.length && fields.length) primary.push(fields[0]);
  const actions: ColumnType<T>[] = [];
  const details: ColumnType<T>[] = [];
  for (const field of fields) {
    if (!primary.includes(field)) (isActionColumn(field) ? actions : details).push(field);
  }
  return [{
    key: "h5-record", title: "记录",
    render: (_, row, index) => <H5TableRecord primary={primary} actions={actions} details={details} renderDetails={renderDetails} defaultOpen={defaultOpen?.(row)} row={row} index={index} />,
  }];
}
