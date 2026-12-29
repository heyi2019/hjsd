import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";
import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";

/** 分项与期间变化的顺序均由 OverviewTab 定义。 */
export function CompositionIcon({ index }: { index: number }) {
  return [
    <IndicatorArt inline kind="available" />,
    <InventoryMetricArt inline kind="cost" />,
    <FinanceMetricArt inline kind="held" />,
    <IndicatorArt inline kind="installmentFunds" />,
  ][index];
}

export function MovementIcon({ index }: { index: number }) {
  return <span aria-hidden className="funds-movement-art">
    {[
      <IndicatorArt inline kind="opening" />,
      <FinanceMetricArt inline kind="flowIn" />,
      <FinanceMetricArt inline kind="flowOut" />,
      <IndicatorArt inline kind="netFlow" />,
    ][index]}
  </span>;
}
