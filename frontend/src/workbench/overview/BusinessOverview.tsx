import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { TeamOutlined, FileTextOutlined } from "@ant-design/icons";
import type { ComponentProps } from "react";
import { defaultLayout, orderedMetrics, type WorkbenchLayout } from "../preferences/workbenchLayout";
import { MetricArt } from "@/shared/ui/statistics/MetricArt";
import { StatRow } from "../../shared/ui";
import { money } from "../../shared/lib/format";
import receipt from "@h5/workbench/overview/OrderReceipt.svg";
import coins from "@h5/workbench/overview/EarningsCoins.svg";
import "@h5/workbench/overview/H5BusinessOverview.css";

type StatItem = ComponentProps<typeof StatRow>["items"][number];

function OverviewIcon({ kind }: { kind: "stock" | "earnings" }) {
  return <svg aria-hidden="true" className={`metric-icon metric-icon--${kind}`} viewBox="0 0 28 28"
    fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round">
    {kind === "stock"
      ? <path d="M2 7.5 14 1.8 26 7.5V21L14 26.5 2 21ZM2 7.5 14 13 26 7.5M14 13V26.5" />
      : <><ellipse cx="14" cy="6" rx="11" ry="4.3" />
        <path d="M3 6v16c0 5.8 22 5.8 22 0V6M3 11.3c0 5.8 22 5.8 22 0M3 16.6c0 5.8 22 5.8 22 0" /></>}
  </svg>;
}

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
    onClick: loading || personalOrders === null ? undefined : onPersonalOrdersClick,
    icon: mobile
      ? <img className="desktop-metric-icon h5-overview-art" data-tint="blue" src={receipt} alt=""
          data-compact={String(personalOrders ?? "").length > 6} />
      : <FileTextOutlined aria-hidden className="metric-icon" />,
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
      : <OverviewIcon kind="earnings" />,
    testId: "workbench-personal-earnings",
  };
  const customerStat: StatItem = { label: "我的客户数", kind: "count", amount: count(personalCustomers, 1), onClick: loading || personalCustomers === null ? undefined : onPersonalCustomersClick, icon: mobile ? <MetricArt illustration={["team", "purple"]} /> : <TeamOutlined aria-hidden className="metric-icon" />, testId: "workbench-personal-customers" };
  const items: StatItem[] = [
    orderStat,
    earningsStat,
    { label: "在库账号", kind: "count", amount: count(inventoryCount, 3), onClick: whenAvailable(inventoryCount, onInventoryClick), icon: mobile ? <MetricArt illustration={["box", "blue"]} /> : <OverviewIcon kind="stock" />, testId: "workbench-inventory" },
    { label: "订单总量", kind: "count", amount: count(orderCount, 2), onClick: loading || orderCount === null ? undefined : onOrdersClick, icon: mobile && <MetricArt illustration={["list", "blue"]} />, testId: "workbench-orders" },
    customerStat,
    { label: "分期合约", kind: "count", amount: count(installmentCount, 4), onClick: whenAvailable(installmentCount, onInstallmentsClick), icon: mobile && <MetricArt illustration={["calendar", "purple"]} />, testId: "workbench-installments" },
    { label: "逾期合约", kind: "count", amount: amount(overdueInstallmentCount), hint: "存在已过到期日且尚未收齐的期次", tone: overdueInstallmentCount ? "warn" : "plain", onClick: whenAvailable(overdueInstallmentCount, onOverdueInstallmentsClick), icon: mobile && <MetricArt illustration={["clock", "orange"]} />, testId: "workbench-overdue-installments" },
    { label: "在库超期账号", kind: "count", amount: amount(inventoryOverdueCount), hint: "未售超过 30 天", tone: inventoryOverdueCount ? "warn" : "plain", onClick: whenAvailable(inventoryOverdueCount, onInventoryOverdueClick), icon: mobile && <MetricArt illustration={["clock", "orange"]} />, testId: "workbench-inventory-overdue" },
  ];
  const visible = orderedMetrics(layout, mobile, showEarnings)
    .filter(item => !layout.hidden.includes(item.id))
    .flatMap(metric => items.filter(item => item.testId === metric.id));
  return (
    <section aria-label="我的业务总览" aria-busy={loading} className="ui-stack">
      {loading && preview && <span role="status" className="muted">上次统计，正在更新…</span>}
      {!visible.length ? <span className="muted">已隐藏全部指标，可在“自定义工作台”中恢复。</span> : <StatRow className="ui-stat-row--overview" items={visible.slice(0, mobile ? 2 : 4)} />}
      {!mobile && visible.length > 4 && <StatRow className="workbench-secondary" items={visible.slice(4)} />}
      {mobile && visible.length > 2 && <H5Disclosure className="workbench-disclosure" summary="查看业务总览">
        <StatRow className="ui-stat-row--overview" items={visible.slice(2)} />
      </H5Disclosure>}
    </section>
  );
}
