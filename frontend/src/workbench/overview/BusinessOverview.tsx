import type { ComponentProps } from "react";
import { StatRow } from "../../shared/ui";

type StatItem = ComponentProps<typeof StatRow>["items"][number];

export function BusinessOverview({
  mobile = false,
  showEarnings = true,
  orderCount,
  inventoryCount,
  inventoryOverdueCount,
  installmentCount,
  overdueInstallmentCount,
  loading,
  allPeriods = false,
  personalOrders,
  personalCustomers,
  onPersonalOrdersClick,
  onPersonalCustomersClick,
  personalEarnings,
  personalEarningsPending,
  onPersonalEarningsClick,
  onInventoryClick,
  onOrdersClick,
  onInstallmentsClick,
  onOverdueInstallmentsClick,
  onInventoryOverdueClick,
}: {
  mobile?: boolean;
  showEarnings?: boolean;
  orderCount: number | null;
  inventoryCount: number | null;
  inventoryOverdueCount: number | null;
  installmentCount: number | null;
  overdueInstallmentCount: number | null;
  loading: boolean;
  allPeriods?: boolean;
  personalOrders: number | null;
  personalCustomers: number | null;
  onPersonalOrdersClick?: () => void;
  onPersonalCustomersClick?: () => void;
  personalEarnings: string | null;
  personalEarningsPending: boolean;
  onPersonalEarningsClick?: () => void;
  onInventoryClick?: () => void;
  onOrdersClick?: () => void;
  onInstallmentsClick?: () => void;
  onOverdueInstallmentsClick?: () => void;
  onInventoryOverdueClick?: () => void;
}) {
  const amount = (value: number | null) => loading ? null : value;
  const whenAvailable = (value: number | null, onClick?: () => void) => loading || value === null ? undefined : onClick;
  const orderStat: StatItem = { label: allPeriods ? "我的订单" : "我的当期订单", kind: "count", amount: loading || personalOrders === null ? null : String(personalOrders), hint: mobile ? undefined : "入库 / 售出操作人", onClick: loading || personalOrders === null ? undefined : onPersonalOrdersClick, testId: "workbench-personal-orders" };
  const earningsStat: StatItem = { label: allPeriods ? "我的收益" : "我的当期收益", amount: loading ? null : personalEarningsPending ? "待处理" : personalEarnings, kind: personalEarningsPending ? "count" : "money", hint: personalEarningsPending ? "部分订单分润未配置或待调整" : mobile ? undefined : allPeriods ? "全部 · 本人分润基数" : "当期 · 本人分润基数", hintPersistent: personalEarningsPending, onClick: loading || (personalEarnings === null && !personalEarningsPending) ? undefined : onPersonalEarningsClick, testId: "workbench-personal-earnings" };
  const customerStat: StatItem = { label: allPeriods ? "我的客户数" : "我的当期客户数", kind: "count", amount: loading || personalCustomers === null ? null : String(personalCustomers), onClick: loading || personalCustomers === null ? undefined : onPersonalCustomersClick, testId: "workbench-personal-customers" };
  const items: StatItem[] = [
    orderStat,
    earningsStat,
    { label: "在库账号", kind: "count", amount: amount(inventoryCount), onClick: whenAvailable(inventoryCount, onInventoryClick), testId: "workbench-inventory" },
    { label: "订单总量", kind: "count", amount: amount(orderCount), onClick: loading || orderCount === null ? undefined : onOrdersClick, testId: "workbench-orders" },
    customerStat,
    { label: "分期合约", kind: "count", amount: amount(installmentCount), onClick: whenAvailable(installmentCount, onInstallmentsClick), testId: "workbench-installments" },
    { label: "逾期合约", kind: "count", amount: amount(overdueInstallmentCount), hint: "已标记逾期的合约", tone: "warn", onClick: whenAvailable(overdueInstallmentCount, onOverdueInstallmentsClick), testId: "workbench-overdue-installments" },
    { label: "在库超期账号", kind: "count", amount: amount(inventoryOverdueCount), hint: "未售超过 30 天", tone: "warn", onClick: whenAvailable(inventoryOverdueCount, onInventoryOverdueClick), testId: "workbench-inventory-overdue" },
  ];
  const primary = [orderStat, showEarnings ? earningsStat : customerStat];
  return (
    <section aria-label="我的业务总览" aria-busy={loading} className="ui-stack">
      <StatRow className="ui-stat-row--overview" items={mobile ? primary : items.filter((item) => showEarnings || item !== earningsStat)} />
      {mobile && <details className="workbench-disclosure">
        <summary>查看业务总览</summary>
        <StatRow className="ui-stat-row--overview" items={items.filter((item) => !primary.includes(item) && (showEarnings || item !== earningsStat))} />
      </details>}
    </section>
  );
}
