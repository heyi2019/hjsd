import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import type { ColumnType, ColumnsType } from "antd/es/table";
import { memo, type ReactNode } from "react";
import type { Cashflow } from "@/shared/api/types/finance";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { MoneyText } from "@/shared/ui/MoneyText";
import { TimeOrderControl } from "@/shared/ui/TimeOrderControl";
import { H5FinanceList } from "../shared/H5FinanceReport";
import { fieldsOf, RecordFields, summaryFields } from "../../shared/ui/H5TableRecord";
import "./H5Cashflow.css";
import { ProofIssueLink } from "@/finance/cashflow/ProofIssueLink";

export function H5CashflowList({ title, count, studio = false, descending, onChange, children }: {
  title?: string;
  studio?: boolean;
  count: number | null;
  descending: boolean;
  onChange: (descending: boolean) => void;
  children: ReactNode;
}) {
  return <H5FinanceList className="h5-cashflow-list" title={title} count={count} unit="笔"
    icon={<FinanceMetricArt inline kind={studio ? "studioCount" : "ledger"} />}
    extra={<TimeOrderControl compact label="时间" descending={descending} onChange={onChange} />}>
    {children}
  </H5FinanceList>;
}

function shortDate(date: string) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!parts) return date;
  const [, year, month, day] = parts;
  const prefix = Number(year) === new Date().getFullYear() ? "" : year + "年";
  return <time dateTime={date}>{prefix}{Number(month)}月{Number(day)}日</time>;
}

const SignedAmount = memo(function SignedAmount({ amount, direction }: { amount: string; direction?: string }) {
  if (!amount) return <MoneyText value={amount} />;
  const tone = direction === "IN" ? "income" : direction === "OUT" ? "expense" : "plain";
  const sign = tone === "income" ? "+" : tone === "expense" ? "-" : "";
  return <span className={`ui-money--${tone}`}>{sign}¥<MoneyText value={amount} tone={tone} /></span>;
});

/** 从后台已过滤的列生成两行摘要，订单号在摘要可跳转，在详情可复制。 */
export function h5CashflowLayout(columns: ColumnsType<Cashflow>) {
  const fields = fieldsOf(columns);
  const visible = new Set(fields.map(columnKey));
  const hasDirection = visible.has("direction");
  const title = visible.has("category") ? "category" : "direction";
  const summary = summaryFields(fields, [title, "amount", "pool_name", "order_no", "occurred_on", "proof_files"]);
  if (!summary.length && fields.length) summary.push(fields[0]);

  const withCopy = (field: ColumnType<Cashflow>): ColumnType<Cashflow> => {
    const key = columnKey(field);
    if (key !== "flow_no" && key !== "order_no") return field;
    const label = key === "flow_no" ? "流水号" : "关联订单号";
    return { ...field, render: (value: string | null, row: Cashflow, index) =>
      key === "flow_no" && row.source_type === "TRANSFER" && field.render ? field.render(value, row, index) :
      value ? <CopyableValue inline label={label} value={value} /> : "—" };
  };
  const details = fields.filter(field => {
    const key = columnKey(field);
    if (key === "order_no") return true;
    if (key === "direction" && visible.has("amount")) return false;
    return !summary.includes(field);
  }).map(withCopy);

  const primary = summary.map((field): ColumnType<Cashflow> => {
    switch (columnKey(field)) {
      case "amount":
        return { ...field, render: (value: string, row, index) => row.is_reclassification && field.render
          ? field.render(value, row, index) : <><SignedAmount amount={value} direction={hasDirection ? row.direction : undefined} />
            {!!row.proof_issues?.length && <ProofIssueLink number={row.flow_no} />}</> };
      case "flow_no":
        return withCopy(field);
      case "occurred_on":
        return { ...field, render: shortDate };
      default:
        return field;
    }
  });
  return {
    columns: primary,
    h5Summary: primary.map(columnKey),
    h5Details: details.length ? (row: Cashflow) =>
      <RecordFields className="h5-detail-panel" fields={details} row={row} index={0} /> : undefined,
  };
}
