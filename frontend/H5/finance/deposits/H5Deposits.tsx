import { money } from "@/shared/lib/format";
import { compareMoney } from "@/shared/lib/money";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { MoneyText } from "@/shared/ui/MoneyText";
import { StatRow } from "@/shared/ui/statistics/StatCard";
import { H5DetailTable } from "../../shared/ui/H5Detail/H5DetailTable";
import "./H5Deposits.css";

export function H5DepositTotals({ items }: { items: { label: string; amount?: string }[] }) {
  const secondary = [undefined, "deposit", "released", "lost"] as const;
  const longest = Math.max(...items.map(item => money(item.amount).length));
  return <section className="h5-deposit-totals" aria-label="押金汇总"
    data-size={longest > 10 ? "long" : longest > 8 ? "compact" : undefined}>
    <StatRow items={items.map((item, index) => {
      const kind = secondary[index];
      return { ...item, yuan: true, icon: kind && <FinanceMetricArt inline kind={kind} /> };
    })} />
    <span className="h5-deposit-art" aria-hidden>
      <FinanceMetricArt kind="held" />
    </span>
  </section>;
}

export function H5DepositRemaining({ value }: { value: string }) {
  return <span data-zero={compareMoney(value ?? "", "0") === 0 || undefined}>
    <MoneyText value={value} yuan />
  </span>;
}

type HistoryRow = {
  key: string;
  label: string;
  date: string;
  operator: string;
  amount?: string;
  flow?: React.ReactNode;
  proof?: React.ReactNode;
  details?: string;
};

export function H5DepositHistory({ rows }: { rows: HistoryRow[] }) {
  return <H5DetailTable<HistoryRow> ariaLabel="动作明细" className="h5-deposit-history"
    rows={rows} rowKey="key" columns={[
      { title: "动作", dataIndex: "label", render: (label, item) => <>{label}<small>{item.date}</small>{item.details && <small>{item.details}</small>}</> },
      { title: "金额", dataIndex: "amount", render: (amount, item) => <>
        <MoneyText value={amount} yuan emptyText="—" />
        {item.proof}
        {item.flow && <small>{item.flow}</small>}
      </> },
      { title: "操作人", dataIndex: "operator", render: value => value || "—" },
    ]} />;
}
