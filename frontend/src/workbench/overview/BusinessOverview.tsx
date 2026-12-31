import { InventoryMetricArt } from "@/shared/ui/statistics/InventoryMetricArt";
import { ContractMetricArt } from "@/shared/ui/statistics/ContractMetricArt";
import { OrderMetricArt } from "@/shared/ui/statistics/OrderMetricArt";
import { IndicatorArt } from "@/shared/ui/statistics/IndicatorArt";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import type { ComponentProps } from "react";
import { defaultLayout, orderedMetrics, type WorkbenchLayout } from "../preferences/workbenchLayout";
import { StatRow } from "../../shared/ui/statistics/StatCard";
import { money } from "../../shared/lib/format";
import receipt from "@/shared/ui/statistics/OrderReceipt.svg";
import coins from "@/shared/ui/statistics/EarningsCoins.svg";
import "@h5/workbench/overview/H5BusinessOverview.css";

type StatItem = ComponentProps<typeof StatRow>["items"][number];

export function BusinessOverview({
  layout = defaultLayout,
  mobile = false,
  showEarnings = true,
  orderCount,
  inventoryCount,
  inventoryOverdueCount,
  installmentCount,
  overdueInstallmentCount,
  loading,
  preview,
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
  layout?: WorkbenchLayout;
  mobile?: boolean;
  showEarnings?: boolean;
  orderCount: number | null;
  inventoryCount: number | null;
  inventoryOverdueCount: number | null;
  installmentCount: number | null;
  overdueInstallmentCount: number | null;
  loading: boolean;
  preview?: (number | null)[];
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
  // 预览只替换数量，加载期间不允许从旧统计下钻或展示旧收益。
  const count = (live: number | null, index: number) => loading ? preview?.[index] ?? null : live;
  const amount = (value: number | null) => loading ? null : value;
  const whenAvailable = (value: number | null, onClick?: () => void) => loading || value === null ? undefined : onClick;
  const orderStat: StatItem = {
    label: "我的订单",
    kind: "count",
    amount: count(personalOrders, 0),
    hint: mobile ? undefined : "入库 / 售出操作人",
    onClick: whenAvailable(personalOrders, onPersonalOrdersClick),
    icon: mobile
      ? <img className="desktop-metric-icon h5-overview-art" data-tint="blue" src={receipt} alt=""
          data-compact={String(personalOrders ?? "").length > 6} />
      : <img src={receipt} alt="" />,
    testId: "workbench-personal-orders",
  };
  const earningsStat: StatItem = {
    label: "我的收益",
    amount: loading ? null : personalEarningsPending ? "待处理" : personalEarnings,
    kind: personalEarningsPending ? "count" : "money",
    hint: personalEarningsPending ? "部分订单分润未配置或待调整" : mobile ? undefined : "本人分润基数",
    hintPersistent: personalEarningsPending,
    onClick: loading || (personalEarnings === null && !personalEarningsPending) ? undefined : onPersonalEarningsClick,
    icon: mobile
      ? <img className="desktop-metric-icon h5-overview-art" data-tint="teal" src={coins} alt=""
          data-compact={personalEarningsPending || money(personalEarnings).length > 8} />
      : <img src={coins} alt="" />,
    testId: "workbench-personal-earnings",
  };
  const customerStat: StatItem = { label: "我的客户数", kind: "count", amount: count(personalCustomers, 1), onClick: whenAvailable(personalCustomers, onPersonalCustomersClick), icon: <IndicatorArt kind="myCustomers" />, testId: "workbench-personal-customers" };
  const items: StatItem[] = [
    orderStat,
    earningsStat,
    { label: "在库账号", kind: "count", amount: count(inventoryCount, 3), onClick: whenAvailable(inventoryCount, onInventoryClick), icon: <InventoryMetricArt kind="stock" />, testId: "workbench-inventory" },
    { label: "订单总量", kind: "count", amount: count(orderCount, 2), onClick: whenAvailable(orderCount, onOrdersClick), icon: <OrderMetricArt kind="total" />, testId: "workbench-orders" },
    customerStat,
    { label: "分期合约", kind: "count", amount: count(installmentCount, 4), onClick: whenAvailable(installmentCount, onInstallmentsClick), icon: <ContractMetricArt kind="total" />, testId: "workbench-installments" },
    { label: "逾期合约", kind: "count", amount: amount(overdueInstallmentCount), hint: "存在已过到期日且尚未收齐的期次", tone: overdueInstallmentCount ? "warn" : "plain", onClick: whenAvailable(overdueInstallmentCount, onOverdueInstallmentsClick), icon: <ContractMetricArt kind="late" />, testId: "workbench-overdue-installments" },
    { label: "在库超期账号", kind: "count", amount: amount(inventoryOverdueCount), hint: "未售超过 30 天", tone: inventoryOverdueCount ? "warn" : "plain", onClick: whenAvailable(inventoryOverdueCount, onInventoryOverdueClick), icon: <InventoryMetricArt kind="overdue" />, testId: "workbench-inventory-overdue" },
  ];
  const byId = new Map(items.map(item => [item.testId, item]));
  const visible = orderedMetrics(layout, mobile, showEarnings)
    .filter(item => !layout.hidden.includes(item.id))
    .flatMap(metric => {
      const item = byId.get(metric.id);
      return item ? [item] : [];
    })
    .map(item => mobile ? item : { ...item, labelIcon: item.icon, icon: undefined });
  return (
    <section aria-label="我的业务总览" aria-busy={loading} className="ui-stack">
      {loading && !!visible.length && preview?.some(value => value != null) && <span role="status" className="muted">上次统计，正在更新…</span>}
      {loading && !preview?.some(value => value != null) && !!visible.length &&
        <span className={mobile ? "muted" : "ui-visually-hidden"} role="status">正在更新业务指标…</span>}
      {!visible.length ? <span className="muted">已隐藏全部指标，可在“自定义工作台”中恢复。</span> : <StatRow className="ui-stat-row--overview" items={visible.slice(0, mobile ? 2 : 4)} />}
      {!mobile && visible.length > 4 && <StatRow className="workbench-secondary" items={visible.slice(4)} />}
      {mobile && visible.length > 2 && <H5Disclosure className="workbench-disclosure" summary="查看业务总览">
        <StatRow className="ui-stat-row--overview" items={visible.slice(2)} />
      </H5Disclosure>}
    </section>
  );
}
