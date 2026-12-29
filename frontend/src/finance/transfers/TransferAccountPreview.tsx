import { formatHundredths, hundredths } from "@/shared/lib/money";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { ArrowRightOutlined } from "@ant-design/icons";
import type { Pool, PoolBalance } from "@/shared/api/types/finance";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { MoneyText } from "@/shared/ui/MoneyText";
import "./TransferAccountPreview.css";

export function TransferAccountPreview({ source, target, pools, balances, amount }: {
  amount?: string;
  source?: number;
  target?: number;
  pools: Pool[];
  balances?: Record<number, PoolBalance>;
}) {
  const showBalance = useListViewColumns("FUND_POOLS").isVisible("available");
  const cents = hundredths(amount ?? "");
  const account = (direction: "转出" | "转入", id?: number) => {
    const pool = pools.find(item => item.id === id && item.status === "ACTIVE");
    const available = showBalance && pool ? balances?.[pool.id]?.available : undefined;
    const before = hundredths(available ?? "");
    const outgoing = direction === "转出";
    const after = before != null && cents != null && cents > 0n
      ? formatHundredths(outgoing ? before - cents : before + cents) : null;
    return <div className="transfer-account-preview__account" data-direction={direction === "转出" ? "out" : "in"}>
      <span className="transfer-account-preview__icon" aria-hidden>
        <FinanceMetricArt inline kind={outgoing ? "flowOut" : "flowIn"} />
      </span>
      <div className="transfer-account-preview__name">
        <span>{direction}</span>
        <strong>{pool?.name ?? (id == null ? "待选择" : "账户不可用")}</strong>
        {pool && cents != null && cents > 0n && <MoneyText tone={outgoing ? "expense" : "income"}
          value={formatHundredths(outgoing ? -cents : cents)} yuan />}
      </div>
      {showBalance && pool && <div className="transfer-account-preview__balance">
        <span>当前可用 <MoneyText value={available} yuan emptyText="—" /></span>
        {after != null && <strong>预计可用 <MoneyText value={after} yuan /></strong>}
        {outgoing && after?.startsWith("-") && <span className="transfer-account-preview__warning">转出账户可用余额不足</span>}
      </div>}
    </div>;
  };
  return <section className="transfer-account-preview" aria-label="划转预览" aria-live="polite">
    {account("转出", source)}
    <span className="transfer-account-preview__direction"><ArrowRightOutlined aria-hidden /></span>
    {account("转入", target)}
  </section>;
}
