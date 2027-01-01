import { ContractMetricArt } from "@/shared/ui/statistics/ContractMetricArt";
import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";

export function overdueContractMetric(amount: number | null, onClick?: () => void) {
  return {
    label: "逾期合约", kind: "count" as const, amount, onClick,
    hint: "存在已过到期日且尚未收齐的期次",
    tone: amount ? "warn" as const : "plain" as const,
    icon: <ContractMetricArt kind="late" />,
  };
}

export function overdueInventoryMetric(amount: number | null, onClick?: () => void) {
  return {
    label: "在库超期账号", kind: "count" as const, amount, onClick,
    hint: "未售超过 30 天",
    tone: amount ? "warn" as const : "plain" as const,
    icon: <InventoryMetricArt kind="overdue" />,
  };
}
