import type { Installment } from "@/shared/api/types/installments";
import { hundredths } from "@/shared/lib/money";

export function ContractProgress({ contract, emptyText = "—" }: {
  contract: Pick<Installment, "total_receivable" | "paid_amount">;
  emptyText?: string | null;
}) {
  const total = hundredths(contract.total_receivable ?? "");
  const paid = hundredths(contract.paid_amount ?? "");
  if (total === null || total <= 0n || paid === null || paid < 0n) return emptyText;

  // 坏账也会减少剩余应收，回款进度只看实际已收。未收足时四舍五入最多显示 99%。
  const percent = paid >= total ? 100 : Math.min(99, Number((paid * 100n + total / 2n) / total));
  return <span className="contract-progress"><progress max={100} value={percent} aria-label="回款进度" />{percent}%</span>;
}
