import "./WorkbenchPage.css";
import { PendingTasks } from "./overview/PendingTasks";
/** 工作台：优先动作 + 当前登录用户的轻量关注卡片。
 * 经营中心保留全局经营总览与人员筛选，工作台只展示当前用户自己的订单/收益。 */
import { Alert, Card } from "antd";
import { useEffect, useState } from "react";
import { money } from "../shared/lib/format";
import { normalizeError } from "../shared/api/client";
import { notificationsApi } from "../shared/api/notifications.api";
import { useRequestSession } from "../shared/hooks/useLatestRequest";
import { ErrorBanner, PageHeader } from "../shared/ui";
import { appMessage } from "../shared/ui/appFeedback";
import type { BusinessCenterEntryTab } from "../business/businessCenter";
import { WorkbenchLayoutEditor } from "./preferences/WorkbenchLayoutEditor";
import { useWorkbenchLayout } from "./preferences/useWorkbenchLayout";
import { QuickAccess } from "./quick-access/QuickAccess";
import { BusinessOverview } from "./overview/BusinessOverview";
import { Notifications } from "./notifications/Notifications";
import "@h5/workbench/H5Workbench.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { samePeriod, useWorkbenchSummary } from "./overview/useWorkbenchSummary";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { currentReportPeriod } from "../shared/lib/reportPeriod";
import { useSession } from "../shared/state/session";
import { BusinessPeriodPicker } from "../shared/ui/BusinessPeriodPicker";

function currentGreeting() {
  const hour = new Date().getHours();
  if (hour < 6) return "凌晨好";
  if (hour < 11) return "上午好";
  if (hour < 13) return "中午好";
  if (hour < 18) return "下午好";
  return "晚上好";
}

export function WorkbenchPage({ onNavigate, onWorkbenchNavigate, active = true }: { onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void; onWorkbenchNavigate?: (path: string) => void; active?: boolean }) {
  const { displayName, username, dataOwnerKey, can } = useSession();
  const mobile = useH5Viewport();
  const { layoutKey, layout, saveLayout } = useWorkbenchLayout(dataOwnerKey, mobile);
  const pendingSession = useRequestSession(`${dataOwnerKey}:${active}`);
  const [greeting, setGreeting] = useState(currentGreeting);
  useEffect(() => {
    if (!active) return;
    const updateGreeting = () => setGreeting(currentGreeting());
    updateGreeting();
    const timer = window.setInterval(updateGreeting, 60_000);
    window.addEventListener("focus", updateGreeting);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", updateGreeting);
    };
  }, [active]);
  const periodState = useBusinessPeriod();
  const { summary: loadedSummary, error, loading, loadSummary } = useWorkbenchSummary(
    active && !periodState.error,
    periodState.period,
    periodState.ready,
    currentReportPeriod(undefined, periodState.startDay),
  );
  const matchesPeriod = loadedSummary !== null && samePeriod(loadedSummary.period, periodState.period);
  const summary = periodState.ready && matchesPeriod ? loadedSummary : null;
  const summaryLoading = loading || !periodState.ready || (loadedSummary !== null && !matchesPeriod);
  const costAlert = can("finance.read") && !summaryLoading && !error ? summary?.inventory?.cost_alert : null;
  const period = summary?.period ?? null;
  const withPeriod = (path: string) => {
    if (!period) return path;
    const separator = path.includes("?") ? "&" : "?";
    return `${path}${separator}trade_date_from=${encodeURIComponent(period.from)}&trade_date_to=${encodeURIComponent(period.to)}`;
  };
  const openWorkbenchPath = (path: string) => onWorkbenchNavigate?.(path);
  const openPendingProfitAllocation = async (notificationId?: number) => {
    if (!onWorkbenchNavigate || !active) return;
    const token = pendingSession.start();
    try {
      const target = await notificationsApi.pendingOrder(notificationId);
      if (!pendingSession.isCurrent(token)) return;
      if (!target.order_no) {
        appMessage.warning("没有找到待配置分润的订单");
        return;
      }
      if (target.order_id === null) {
        appMessage.warning(`未找到订单 ${target.order_no}`);
        return;
      }
      const notificationQuery = notificationId === undefined ? "" : `&notification_id=${notificationId}`;
      onWorkbenchNavigate(`/business/ledger?allocation_order_id=${target.order_id}${notificationQuery}&keyword=${encodeURIComponent(target.order_no)}`);
    } catch (error) {
      if (pendingSession.isCurrent(token)) appMessage.error(normalizeError(error).message);
    }
  };
  const showInventory = !layout.hidden.includes("workbench-inventory-overdue") && summary?.inventory != null;
  const showContracts = !layout.hidden.includes("workbench-overdue-installments") && summary?.installments != null;
  const inventoryDue = showInventory && !summaryLoading && !error ? summary?.inventory?.overdue_count : null;
  const contractsDue = showContracts && !summaryLoading && !error ? summary?.installments?.overdue_count : null;
  const openInventoryDue = () => openWorkbenchPath("/business/inventory?age_gt_days=30");
  const openContractsDue = () => openWorkbenchPath("/business/collections?status=OVERDUE");
  const picker = <BusinessPeriodPicker state={periodState} showAll />;
  const messages = (
    <Notifications
      mobile={mobile}
      onPartyNavigate={onWorkbenchNavigate}
      onPendingProfitNotificationsClick={openPendingProfitAllocation}
      cancelPendingProfitNavigation={pendingSession.invalidate}
      active={active}
    />
  );
  return (
    <section data-night={["晚上好", "凌晨好"].includes(greeting)} className={mobile ? "ui-stack workbench-page h5-workbench" : "ui-stack workbench-page"}>
      <PageHeader description={!mobile && inventoryDue ? `有 ${inventoryDue} 个在库账号已超期，请及时关注。` : undefined}
        title={`${greeting}，${displayName?.trim() || username}`} actions={
        <WorkbenchLayoutEditor key={layoutKey} mobile={mobile} layout={layout} onSave={saveLayout} />
      } />
      <QuickAccess hidden={layout.hidden} mobile={mobile} onNavigate={onNavigate} onWorkbenchNavigate={onWorkbenchNavigate} onCreated={() => void loadSummary()} />

      <div className="workbench-summary">
        {mobile && messages}
        <Card className="glass" extra={!mobile && picker} title={<h3 className="ui-card-heading">我的业务总览</h3>}>
        {mobile && <div className="ui-filter-bar ui-filter-bar--spaced">{picker}</div>}
        <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
        <ErrorBanner error={error} onRetry={() => void loadSummary()} />
        {costAlert && <Alert type="warning" showIcon
          message={`当前库存成本 ${money(costAlert.cost)} 元，已超过上限 ${money(costAlert.limit)} 元`} />}
        <BusinessOverview
          layout={layout}
          mobile={mobile}
          showEarnings={can("report.read")}
          orderCount={summary?.orders?.total_count ?? null}
          inventoryCount={summary?.inventory?.account_count ?? null}
          inventoryOverdueCount={summary?.inventory?.overdue_count ?? null}
          installmentCount={summary?.installments?.total_count ?? null}
          overdueInstallmentCount={summary?.installments?.overdue_count ?? null}
          loading={summaryLoading}
          allPeriods={periodState.period === null}
          personalOrders={summary?.personal_orders ?? null}
          personalCustomers={can("customer.read") ? summary?.personal_customers ?? null : null}
          onPersonalOrdersClick={() => openWorkbenchPath(withPeriod("/business/ledger?mine=true"))}
          onPersonalCustomersClick={() => onWorkbenchNavigate ? openWorkbenchPath(withPeriod("/customers?mine_orders=true")) : undefined}
          personalEarnings={summary?.personal_earnings ?? null}
          personalEarningsPending={summary?.personal_earnings_pending === true}
          onPersonalEarningsClick={() => openWorkbenchPath(period
              ? `/operations?tab=my-earnings&from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}`
              : "/operations?tab=my-earnings&period=all")}
          onInventoryClick={() => openWorkbenchPath("/business/inventory?filters=all")}
          onOrdersClick={() => openWorkbenchPath(period ? withPeriod("/business/ledger") : "/business/ledger?filters=all")}
          onInstallmentsClick={() => openWorkbenchPath("/business/collections?filters=all")}
          onOverdueInstallmentsClick={openContractsDue}
          onInventoryOverdueClick={openInventoryDue}
        />
        </Card>
        {!mobile && <div className="workbench-inbox" id="workbench-inbox" tabIndex={-1}>
          {messages}
          <PendingTasks inventory={inventoryDue} contracts={contractsDue}
            onInventory={openInventoryDue} onContracts={openContractsDue} />
        </div>}
      </div>
    </section>
  );
}
