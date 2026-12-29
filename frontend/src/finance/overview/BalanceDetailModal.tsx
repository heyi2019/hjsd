import { useContext, useState } from "react";
import { Segmented } from "antd";
import type { DailyBalance } from "@/shared/api/pools.api";
import type { FinanceOverview } from "@/shared/api/types/finance";
import { hundredths, sumMoney } from "@/shared/lib/money";
import { DataTable, MoneyText, StatusTag } from "@/shared/ui";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { BusinessActionModal } from "@/shared/ui/modals/BusinessActionModal";
import { BalanceNavigation } from "./balanceReturn";
import "./BalanceDetailModal.css";

export function BalanceDetailModal({ overview, detail, pool, close, onAccount }: {
  overview: FinanceOverview;
  detail?: DailyBalance;
  pool?: number;
  close: () => void;
  onAccount?: (id: number) => void;
}) {
  const { restore, remember } = useContext(BalanceNavigation);
  const [keyword, setKeyword] = useState(restore?.keyword ?? "");
  const [sort, setSort] = useState(restore?.sort ?? "desc");
  const query = keyword.trim().toLowerCase();
  const metadata = new Map(overview.items.map(item => [item.pool_id, item]));
  const source = detail ? detail.accounts.filter(item => pool == null || item.pool_id === pool)
    : overview.items.map(item => ({ pool_id: item.pool_id, balance: item.available, adjustment: item.adjustment, calibrated: false }));
  const rows = source.map(item => {
    const account = metadata.get(item.pool_id);
    return { ...item, name: account?.pool_name ?? `账户 ${item.pool_id}`, code: account?.pool_code ?? "",
      disabled: account?.status === "DISABLED", primary: account?.is_default, cents: hundredths(item.balance) ?? 0n };
  }).filter(row => !query || [row.name, row.code].some(text => text.toLowerCase().includes(query)))
    .sort((a, b) => Number(a.disabled) - Number(b.disabled) ||
      (a.cents === b.cents ? 0 : (a.cents > b.cents ? 1 : -1) * (sort === "asc" ? 1 : -1)));
  const total = detail ? (pool == null ? detail.balance : source[0]?.balance) : overview.available;
  const label = detail ? "期末余额" : "可用余额";
  const dismiss = () => { remember(); close(); };
  return <BusinessActionModal open title={detail ? `${detail.day} 账户明细` : "可用余额明细"} onCancel={dismiss}
    footer={<button type="button" className="funds-detail-link" onClick={dismiss}>{detail ? "返回走势" : "返回总览"}</button>}>
    <div className="balance-detail-summary" aria-live="polite">
      <span>账户 <strong>{source.length} 个</strong></span>
      <span>{label}合计 <MoneyText value={total} yuan strong /></span>
      {query && <span>匹配 {rows.length} 个 · 小计 <MoneyText value={sumMoney(rows.map(row => row.balance))} yuan strong /></span>}
    </div>
    <div className="balance-detail-tools">
      <SearchField aria-label="搜索余额账户" value={keyword} placeholder="账户名称 / 编号" onChange={event => setKeyword(event.target.value)} />
      <Segmented aria-label="余额排序" value={sort} onChange={setSort}
        options={[{ value: "desc", label: "余额降序" }, { value: "asc", label: "余额升序" }]} />
    </div>
    <DataTable rows={rows} rowKey="pool_id" pagination={false} className="balance-detail-table"
      emptyText={query ? "没有匹配的资金账户" : "暂无可见资金账户"} columns={[
        { title: "资金账户", key: "account", render: (_, row) => <span className="balance-detail-name">{row.name}
          {row.primary && <StatusTag status="DEFAULT" color="blue" label="默认" />}
          {row.disabled && <StatusTag status="DISABLED" label="停用" />}</span> },
        { title: label, key: "balance", align: "right", render: (_, row) => {
          const amount = <span className={row.cents < 0n ? "balance-detail-negative" : undefined}><MoneyText value={row.balance} yuan strong /></span>;
          return onAccount ? <button type="button" className="funds-detail-link" aria-label={`查看${row.name}流水`}
            onClick={() => { remember({ day: detail?.day, pool, keyword, sort }); onAccount(row.pool_id); }}>{amount}</button> : amount;
        } },
        ...(detail ? [
          { title: "累计校准", key: "adjustment", align: "right" as const, dataIndex: "adjustment", render: (value: string) => <MoneyText value={value} yuan /> },
          { title: "当日校准", key: "calibrated", dataIndex: "calibrated", render: (value: boolean) => value ? "余额校准" : "—" },
        ] : []),
      ]} />
  </BusinessActionModal>;
}
