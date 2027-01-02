import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import "./WorkbenchPage.css";
import { useWorkbenchInbox } from "./notifications/useWorkbenchInbox";
import { PendingTasks } from "./overview/PendingTasks";
/** 工作台：优先动作 + 当前登录用户的轻量关注卡片。
 * 经营中心保留全局经营总览与人员筛选，工作台只展示当前用户自己的订单/收益。 */
import { Alert, Card } from "antd";
import { LocalActionButton } from "@/shared/ui/LocalActionButton";
import { ReloadOutlined, SignalFilled } from "@ant-design/icons";
import { useDayPeriod, useDeviceDay } from "../shared/hooks/useDayPeriod";
import { startTransition, useContext, useEffect, useMemo, useState } from "react";
import { DayScheduleContext } from "../shared/state/daySchedule";
import { money } from "../shared/lib/format";
import { normalizeError } from "../shared/api/client";
import { notificationsApi } from "../shared/api/notifications.api";
import { useRequestSession } from "../shared/hooks/useLatestRequest";
import { ErrorBanner } from "../shared/ui/ErrorBanner";
import { PageHeader } from "../shared/ui/PageHeader";
import { appMessage } from "../shared/ui/appFeedback";
import type { BusinessCenterEntryTab } from "../business/businessCenter";
import { WorkbenchLayoutEditor } from "./preferences/WorkbenchLayoutEditor";
import { useWorkbenchLayout } from "./preferences/useWorkbenchLayout";
import { orderedMetrics } from "./preferences/workbenchLayout";
import { QuickAccess } from "./quick-access/QuickAccess";
import { BusinessOverview } from "./overview/BusinessOverview";
import { Notifications } from "./notifications/Notifications";
import { TodoNotifications } from "./notifications/TodoNotifications";
import "@h5/workbench/H5Workbench.css";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useWorkbenchSummary } from "./overview/useWorkbenchSummary";
import { useBusinessPeriod } from "../shared/state/businessPeriod";
import { currentReportPeriod, samePeriod } from "../shared/lib/reportPeriod";
import { canViewOrderAllocation } from "@/shared/lib/inventory/inventoryPermissions";
import { useSession } from "../shared/state/session";
import { H5PeriodFilterBar } from "@h5/shared/ui/H5PeriodFilterBar";
import { BusinessPeriodPicker } from "../shared/ui/BusinessPeriodPicker";

const calendarDate = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "long" });

export function WorkbenchPage({ onNavigate, onWorkbenchNavigate, onWorkbenchReady, active = true }: {
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  onWorkbenchNavigate?: (path: string) => void;
  onWorkbenchReady?: () => void;
  active?: boolean;
}) {
  const { displayName, username, dataOwnerKey, can, permissionsReady, permissions, teamIds, ownerScope, role } = useSession();
  const mobile = useH5Viewport();
  const { layoutKey, layout, saveLayout } = useWorkbenchLayout(dataOwnerKey, mobile);
  const inbox = useWorkbenchInbox(active, mobile, !!onWorkbenchNavigate);
  const pendingSession = useRequestSession(`${dataOwnerKey}:${active}`);
  const schedule = useContext(DayScheduleContext);
  const { greeting, night } = useDayPeriod(active, schedule);
  const now = useDeviceDay(active && mobile);
  const periodState = useBusinessPeriod();
  const currentPeriod = currentReportPeriod(undefined, periodState.startDay);
  const { summary: loadedSummary, error, loading, loadSummary, preview } = useWorkbenchSummary(
    active && !periodState.error,
    periodState.period,
    periodState.ready,
    currentPeriod,
    mobile && permissionsReady && periodState.ready && !periodState.error
      ? JSON.stringify([dataOwnerKey, username, role, ownerScope, teamIds, [...permissions].sort(), periodState.period])
      : undefined,
  );
  const matchesPeriod = loadedSummary !== null && samePeriod(loadedSummary.period, periodState.period);
  const summary = periodState.ready && matchesPeriod ? loadedSummary : null;
  const summaryLoading = loading || !periodState.ready || (loadedSummary !== null && !matchesPeriod);
  const [inboxReady, setInboxReady] = useState(false);
  // 汇总和消息各自展示。两项完成且浏览器有机会绘制工作台后，才启动其他中心的预热。
  const canWarm = active && (!can("notification.read") || inboxReady)
    && (!summaryLoading || Boolean(periodState.error));
  useEffect(() => {
    if (!canWarm || !onWorkbenchReady) return;
    // 先留出首轮点击的时间，避免多个后台页面挂载挤占消息弹窗的第一帧。
    const timer = window.setTimeout(() => startTransition(onWorkbenchReady), 250);
    return () => window.clearTimeout(timer);
  }, [canWarm, onWorkbenchReady]);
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
    if (!canViewOrderAllocation(can)) {
      appMessage.warning("当前角色没有查看订单分润的权限");
      return;
    }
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
  // 汇总、消息与分时背景独立返回。周期和快捷入口未变化时复用控件，避免重复构建日期面板和图标。
  const picker = useMemo(() => <BusinessPeriodPicker state={periodState} />, [periodState]);
  const warmShortcuts = canWarm && summary !== null;
  const shortcuts = useMemo(() => (
    <QuickAccess warmupEnabled={warmShortcuts} layout={layout} hidden={layout.hidden} mobile={mobile}
      onNavigate={onNavigate} onWorkbenchNavigate={onWorkbenchNavigate} onCreated={() => void loadSummary()} />
  ), [warmShortcuts, layout, mobile, onNavigate, onWorkbenchNavigate, loadSummary]);
  const notificationProps = {
    mobile, warmAllocation: canWarm, onPartyNavigate: onWorkbenchNavigate,
    onPendingProfitNotificationsClick: openPendingProfitAllocation,
    cancelPendingProfitNavigation: pendingSession.invalidate,
  };
  const renderMessages = () => can("notification.read") && (
    <Notifications
      key={layoutKey + ".messages"} preferenceKey={layoutKey + ".messages"} {...inbox.props(false)} {...notificationProps}
      onInboxReady={inboxReady ? undefined : () => startTransition(() => setInboxReady(true))}
      active={active}
    />
  );
  const todo = can("notification.read") ? (open: boolean) => <TodoNotifications {...inbox.props(true)} {...notificationProps} active={active && open} /> : undefined;
  return (
    <section data-night={night} className={mobile ? "ui-stack workbench-page h5-workbench" : "ui-stack workbench-page"}>
      <PageHeader description={[mobile ? `${calendarDate.format(now)} ${weekday.format(now)}` : "",
        inbox.total == null ? "" : inbox.total === 0 ? "当前待办已全部处理" :
          `有 ${inbox.total} 项待办${inbox.counts?.contract ? `，其中 ${inbox.counts.contract} 项需及时跟进` : ""}`
      ].filter(Boolean).join(" · ") || undefined}
        title={`${greeting}，${displayName?.trim() || username}`} actions={
        <WorkbenchLayoutEditor key={layoutKey} mobile={mobile} layout={layout} onSave={saveLayout} />
      } />
      {shortcuts}

      <div className="workbench-summary">
        {mobile && renderMessages()}
        {/* 消息详情只限制后台预热，不能阻塞独立的当期汇总。 */}
        <RetainedPanel active={active} viewOnly>
        <Card className="glass workbench-overview ui-list-card--summary ui-card-heading-gap-14" extra={!mobile && picker}
          title={<h3 className="ui-card-heading">{mobile && <SignalFilled aria-hidden />}我的业务总览
            <LocalActionButton type="text" size="small" aria-label="刷新业务总览"
              icon={<ReloadOutlined spin={summaryLoading} />} disabled={summaryLoading || !!periodState.error}
              onView={() => void loadSummary()} />
            {mobile && summaryLoading && <span className="workbench-summary-status muted" role="status">
              {preview?.some(value => value != null) ? "上次统计，正在更新…" : "更新中…"}
            </span>}
          </h3>}>
        {mobile && <H5PeriodFilterBar periodControl={picker} />}
        <ErrorBanner error={periodState.error ? { message: periodState.error } : null} onRetry={periodState.retry} />
        <ErrorBanner error={error} onRetry={() => void loadSummary()} />
        {costAlert && <Alert type="warning" showIcon
          message={`当前库存成本 ${money(costAlert.cost)} 元，已超过上限 ${money(costAlert.limit)} 元`} />}
        <BusinessOverview
          preferenceKey={layoutKey + ".overview"} layout={layout}
          mobile={mobile}
          showEarnings={can("report.read")}
          orderCount={summary?.orders?.total_count ?? null}
          inventoryCount={summary?.inventory?.account_count ?? null}
          installmentCount={summary?.installments?.total_count ?? null}
          loading={summaryLoading}
          preview={active && summaryLoading && !error ? preview : undefined}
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
        />
        </Card>
        </RetainedPanel>
        {mobile && <PendingTasks key={layoutKey + ".todo"} preferenceKey={layoutKey + ".todo"} total={inbox.total} todo={todo} mobile inventory={inventoryDue} contracts={contractsDue}
          metricOrder={orderedMetrics(layout, true, can("report.read")).filter(({ id }) => id.includes("overdue") && !layout.hidden.includes(id)).map(({ id }) => id)}
          onInventory={openInventoryDue} onContracts={openContractsDue} />}
        {!mobile && <div className="workbench-inbox" id="workbench-inbox" tabIndex={-1}>
          {renderMessages()}
          <PendingTasks key={layoutKey + ".todo"} preferenceKey={layoutKey + ".todo"} total={inbox.total} todo={todo} inventory={inventoryDue} contracts={contractsDue}
            onInventory={openInventoryDue} onContracts={openContractsDue} />
        </div>}
      </div>
    </section>
  );
}
