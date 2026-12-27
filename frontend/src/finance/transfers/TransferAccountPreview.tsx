import { ArrowRightOutlined, BankOutlined, WalletOutlined } from "@ant-design/icons";
import type { Pool, PoolBalance } from "@/shared/api/types/finance";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { MoneyText } from "@/shared/ui/MoneyText";
import "./TransferAccountPreview.css";

export function TransferAccountPreview({ source, target, pools, balances }: {
  source?: number;
  target?: number;
  pools: Pool[];
  balances?: Record<number, PoolBalance>;
}) {
  const showBalance = useListViewColumns("FUND_POOLS").isVisible("available");
  const account = (direction: "转出" | "转入", id?: number) => {
    const pool = pools.find(item => item.id === id && item.status === "ACTIVE");
    return <div className="transfer-account-preview__account" data-direction={direction === "转出" ? "out" : "in"}>
      <span className="transfer-account-preview__icon" aria-hidden>
        {direction === "转出" ? <WalletOutlined /> : <BankOutlined />}
      </span>
      <div className="transfer-account-preview__name">
        <span>{direction}</span>
        <strong>{pool?.name ?? (id == null ? "待选择" : "账户不可用")}</strong>
      </div>
      {showBalance && pool && <div className="transfer-account-preview__balance">
        <span>当前可用</span>
        <strong><MoneyText value={balances?.[pool.id]?.available} yuan emptyText="—" /></strong>
      </div>}
    </div>;
  };
  return <section className="transfer-account-preview" aria-label="划转预览" aria-live="polite">
    {account("转出", source)}
    <span className="transfer-account-preview__direction"><ArrowRightOutlined aria-hidden /></span>
    {account("转入", target)}
  </section>;
}
