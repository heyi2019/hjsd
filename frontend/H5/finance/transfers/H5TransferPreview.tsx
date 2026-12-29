import { ArrowRightOutlined } from "@ant-design/icons";
import type { Pool, PoolBalance } from "@/shared/api/types/finance";
import { useListViewColumns } from "@/shared/lib/lists/listColumns";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { MoneyText } from "@/shared/ui/MoneyText";
import "./H5TransferPreview.css";

export function H5TransferPreview({ source, target, pools, balances }: {
  source?: number;
  target?: number;
  pools: Pool[];
  balances: Record<number, PoolBalance>;
}) {
  const { isVisible } = useListViewColumns("FUND_POOLS");
  const account = (label: "转出" | "转入", id?: number) => {
    const pool = pools.find(item => item.id === id && item.status === "ACTIVE");
    return <div>
      <span className="h5-transfer-preview__label">
        <FinanceMetricArt inline kind={label === "转出" ? "flowOut" : "flowIn"} />{label}
      </span>
      <strong>{pool?.name ?? (id == null ? "待选择" : "账户不可用")}</strong>
      {pool && isVisible("available") && <span>当前可用<MoneyText value={balances[pool.id]?.available} yuan emptyText="—" /></span>}
    </div>;
  };
  return <section className="h5-transfer-preview" aria-label="划转预览" aria-live="polite">
    {account("转出", source)}
    <ArrowRightOutlined aria-hidden />
    {account("转入", target)}
  </section>;
}
