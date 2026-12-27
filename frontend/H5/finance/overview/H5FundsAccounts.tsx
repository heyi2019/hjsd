import type { ComponentProps, ReactNode } from "react";
import type { Pool } from "@/shared/api/types/finance";
import { columnKey } from "@/shared/lib/lists/listColumns";
import { DataTable } from "@/shared/ui/lists/DataTable";
import { H5FinanceList } from "../shared/H5FinanceReport";
import { H5FundsWallet } from "./H5FundsWallet";
import "./H5FundsAccounts.css";

type Props = ComponentProps<typeof DataTable<Pool>> & {
  count: number | null;
  help: ReactNode;
  transfer: ReactNode;
  transferNotice: ReactNode;
};

export function H5FundsAccounts({ count, help, transfer, transferNotice, columns, ...table }: Props) {
  // 只装饰已配置为可见的账户名。其余列保留原渲染及配置顺序，由表格提供展开入口。
  const fields = columns.map(column => columnKey(column) === "pool_code" ? {
    ...column,
    render: (_value: unknown, account: Pool, index: number) => <>
      <H5FundsWallet teal={index % 2 === 1} />
      <span>{account.name}</span>
    </>,
  } : column);
  const summary = fields.map(columnKey).filter(key => ["pool_code", "status", "available"].includes(key));
  return <H5FinanceList className="h5-overview-list" title="资金账户" count={count} unit="个"
    help={help} extra={transfer}>
    {transferNotice}
    <DataTable<Pool> {...table} columns={fields} h5Summary={summary}
      rows={fields.length ? table.rows : []}
      emptyText={fields.length || table.loadFailed ? table.emptyText : "当前没有可显示的列"} />
  </H5FinanceList>;
}
