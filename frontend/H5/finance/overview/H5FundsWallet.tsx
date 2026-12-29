import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";

export function H5FundsWallet({ total = false }: { total?: boolean }) {
  return <IndicatorArt inline className="h5-funds-wallet" kind={total ? "totalFunds" : "account"} />;
}
