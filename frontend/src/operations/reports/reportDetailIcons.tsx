import { FinanceMetricArt } from "@/shared/ui/statistics/FinanceMetricArt";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";

export const reportDetailIcons = {
  daily: <IndicatorArt inline kind="operatingProfit" />,
  buyers: <IndicatorArt inline kind="customers" />,
  orders: <OrderMetricArt inline kind="total" />,
  loss: <FinanceMetricArt inline kind="lost" />,
  held: <FinanceMetricArt inline kind="held" />,
  cashflow: <FinanceMetricArt inline kind="ledger" />,
  cycle: <InventoryMetricArt inline kind="aging" />,
  cost: <InventoryMetricArt inline kind="cost" />,
  stock: <InventoryMetricArt inline kind="stock" />,
  overdue: <InventoryMetricArt inline kind="overdue" />,
  investment: <FinanceMetricArt inline kind="investment" />,
  withdrawal: <FinanceMetricArt inline kind="withdrawal" />,
  income: <IndicatorArt inline kind="recognizedIncome" />,
  expense: <IndicatorArt inline kind="recognizedExpense" />,
  performance: <IndicatorArt inline kind="teamResults" />,
  assigned: <IndicatorArt inline kind="assignedOrders" />,
  commission: <IndicatorArt inline kind="commission" />,
  pending: <IndicatorArt inline kind="pending" />,
  unconfigured: <IndicatorArt inline kind="unconfigured" />,
};
