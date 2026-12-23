import { captureApiSession } from "../shared/api/client";
import { lazyPage } from "../shared/reload/moduleRecovery";
import { memo } from "react";
import type { ComponentType } from "react";
import { WorkbenchPage } from "../workbench/WorkbenchPage";
import { ErrorBoundary } from "../shared/ui/ErrorBoundary";
import { DataTableLoadingProvider } from "../shared/ui/DataTable";
import type { BusinessCenterEntryTab } from "../business/businessCenter";
import type { InitialLedgerFilters } from "../business/orders/ledger/useLedgerList";

const OrdersPage = lazyPage(() => import("../business/OrdersPage").then(({ OrdersPage }) => ({ default: OrdersPage })));
const CustomersPage = lazyPage(() => import("../customers/CustomersPage").then(({ CustomersPage }) => ({ default: CustomersPage })));
const FinancePage = lazyPage(() => import("../finance/FinancePage").then(({ FinancePage }) => ({ default: FinancePage })));
const ReportsPage = lazyPage(() => import("../operations/ReportsPage").then(({ ReportsPage }) => ({ default: ReportsPage })));
const SettingsPage = lazyPage(() => import("../settings/SettingsPage").then(({ SettingsPage }) => ({ default: SettingsPage })));
const MyPage = lazyPage(() => import("@h5/app/MyPage").then(({ MyPage }) => ({ default: MyPage })));

// 注：workbench 不入此映射——工作台是纯动作入口（无跳转需求），由下方三元单独渲染；
// 其余页面统一收 onNavigate（ReportsPage 的数据中心入口卡跳业务中心用），无跳转需求的页面忽略该 prop。
export type PageProps = {
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
  initialTab?: BusinessCenterEntryTab;
  initialMine?: boolean;
  initialLedgerFilters?: InitialLedgerFilters;
  initialAllocationOrderId?: number;
  onAllocationExit?: () => void;
  initialAllocationNotificationId?: number;
  initialInventoryAgeGtDays?: number;
  initialInventoryKeyword?: string;
  initialInstallmentStatus?: string;
  initialReportTab?: "commission" | "my-earnings";
  initialReportFrom?: string;
  initialReportTo?: string;
  initialReportAll?: boolean;
  initialFundsTab?: "cashflows" | "deposits" | "reconciliations";
  initialCashflowKeyword?: string;
  /** keep-alive 下当前页是否处于激活态：非激活仅隐藏不卸载，页面可据此在重新激活时重拉数据。 */
  active?: boolean;
  /** Customer Center deep-link focus, passed from the shell so standalone page tests need no Router context. */
  focusCustomerId?: number;
  focusCounterpartyId?: number;
  customerOrderFilter?: { from?: string; to?: string };
  onClearCustomerOrderFilter?: () => void;
};

export const PAGES: Record<string, ComponentType<PageProps>> = {
  business: OrdersPage,
  customers: CustomersPage,
  funds: FinancePage,
  operations: ReportsPage,
  settings: SettingsPage,
  me: MyPage,
};

// 页面 chunk 预加载：切页慢的主因是 lazy chunk 在首次进入时才下载。
// 导航按钮 hover / 键盘聚焦时提前触发 import()，浏览器缓存模块，
// 之后 lazy 渲染再 import 直接命中缓存，首次切页不再阻塞于 chunk 下载。
const pagePrefetchers: Record<string, () => Promise<unknown>> = {
  // business 除顶层 OrdersPage 外，内部还有 3 个二级 lazy tab（库存/台账/分期）。
  // 只 import 顶层不会预热它们——首次进入仍要等二级 import 链逐个下载（实测 +243ms）。
  // 这里连二级 tab 入口一起预热，覆盖整条 import 链。
  business: () => Promise.all([
    import("../business/OrdersPage"),
    import("../business/inventory/InventoryPanel"),
    import("../business/orders/ledger/OrdersLedgerPanel"),
    import("../business/installments/InstallmentsPanel"),
  ]),
  customers: () => import("../customers/CustomersPage"),
  funds: () => import("../finance/FinancePage"),
  operations: () => import("../operations/ReportsPage"),
  settings: () => import("../settings/SettingsPage"),
  me: () => import("@h5/app/MyPage"),
};

const prefetchedPages = new Set<string>();

/** 预加载指定页面的 lazy chunk（幂等：同一页面只触发一次）。 */
export function prefetchPage(key: string): Promise<void> | undefined {
  const prefetch = pagePrefetchers[key];
  if (!prefetch || prefetchedPages.has(key)) return;
  prefetchedPages.add(key);
  return prefetch().then(() => undefined).catch(() => {
    // 预热失败不打断当前页，允许再次聚焦时重试。
    prefetchedPages.delete(key);
  });
}

/** 鼠标或键盘停到业务入口时才预取数据。 */
export function prefetchOnIntent(key: string) {
  void prefetchPage(key);
  if (key !== "business") return;
  const current = captureApiSession();
  void import("../shared/prefetch/businessData").then(module => {
    if (current()) return module.prefetchBusinessData(current);
  }).catch(() => undefined);
}

/** 登录期间逐个预加载页面。卸载只取消排队任务，已加载页面继续与导航悬停共用。 */
export function prefetchAllPages(visible: string[]): (() => void) | undefined {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || connection?.effectiveType === "slow-2g" || connection?.effectiveType === "2g") return;

  const keys = Object.keys(pagePrefetchers).filter(key => visible.includes(key));
  let index = 0;
  let stopped = false;
  let cancelPending: (() => void) | undefined;
  function scheduleNext() {
    while (index < keys.length && prefetchedPages.has(keys[index])) index++;
    if (index >= keys.length) return;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      cancelPending = () => window.cancelIdleCallback?.(id);
    } else {
      const id = window.setTimeout(run, 250);
      cancelPending = () => window.clearTimeout(id);
    }
  }
  function run() {
    if (stopped) return;
    cancelPending = undefined;
    void Promise.resolve(prefetchPage(keys[index++])).then(() => {
      if (!stopped) scheduleNext();
    });
  }
  // 首屏优先，普通网络尽早利用空闲时间。慢速连接继续留出取数时间。
  const delay = connection?.effectiveType === "3g" ? 3000 : 600;
  const startupDelay = window.setTimeout(scheduleNext, delay);
  return () => {
    window.clearTimeout(startupDelay);
    stopped = true;
    cancelPending?.();
  };
}

/** keep-alive 页面槽位。memo 化后，AppShell 因 userCenterOpen / 主题等
 *  无关 state 重渲染时，props 未变的隐藏页跳过整棵子树重渲染。
 *
 *  关键：传给各页面的 props 必须摊平为「原始值或稳定引用」——对象/回调若在
 *  AppShell 每次渲染新建，浅比较必然失败，memo 就形同虚设。isActive 是原始值，
 *  切页变化时 props 必变，memo 自动放行（页面内 useEffect([active]) 照常重拉数据）。
 *  这是安全失败设计：漏稳定某个 prop 至多多渲染一次，不会导致数据该刷新却不刷新。 */
export type PageSlotProps = {
  slotKey: string;
  isActive: boolean;
  PageComponent: ComponentType<PageProps>;
  onNavigate: (key: string, tab?: BusinessCenterEntryTab) => void;
  onWorkbenchNavigate: (path: string) => void;
  initialTab?: BusinessCenterEntryTab;
  initialMine?: boolean;
  initialLedgerFilters?: InitialLedgerFilters;
  initialAllocationOrderId?: number;
  onAllocationExit?: () => void;
  initialAllocationNotificationId?: number;
  initialInventoryAgeGtDays?: number;
  initialInventoryKeyword?: string;
  initialInstallmentStatus?: string;
  initialReportTab?: "commission" | "my-earnings";
  initialReportFrom?: string;
  initialReportTo?: string;
  initialReportAll?: boolean;
  initialFundsTab?: "cashflows" | "deposits" | "reconciliations";
  initialCashflowKeyword?: string;
  focusCustomerId?: number;
  focusCounterpartyId?: number;
  customerOrderFilter?: { from?: string; to?: string };
  clearCustomerOrderFilter: () => void;
};

export const PageSlot = memo(function PageSlot({
  slotKey,
  isActive,
  PageComponent,
  onNavigate,
  onWorkbenchNavigate,
  initialTab,
  initialMine,
  initialLedgerFilters,
  initialAllocationOrderId,
  onAllocationExit,
  initialAllocationNotificationId,
  initialInventoryAgeGtDays,
  initialInventoryKeyword,
  initialInstallmentStatus,
  initialReportTab,
  initialReportFrom,
  initialReportTo,
  initialReportAll,
  initialFundsTab,
  initialCashflowKeyword,
  focusCustomerId,
  focusCounterpartyId,
  customerOrderFilter,
  clearCustomerOrderFilter,
}: PageSlotProps) {
  return (
    <div
      className={`page-slot${slotKey === "business" || slotKey === "customers" ? " page-slot--quick-entry" : ""}${isActive ? " page-enter" : " page-slot--hidden"}`}
      aria-hidden={!isActive}
    >
      {/* 边界必须挂在 .page-slot 内部：挂在外面时降级卡会顶掉整个 slot，
          page-slot--hidden 随之消失，keep-alive 下隐藏页的错误卡就会叠到
          当前页底部（2026-11-03 实测库存/订单/分期/资金/报表/设置六处全现）。 */}
      <ErrorBoundary name={slotKey}>
        <DataTableLoadingProvider enabled={["business", "customers", "funds", "operations"].includes(slotKey)}>
          {slotKey === "workbench" ? (
            <WorkbenchPage active={isActive} onNavigate={onNavigate} onWorkbenchNavigate={onWorkbenchNavigate} />
          ) : (
            <PageComponent
              onNavigate={onNavigate}
              initialTab={initialTab}
              initialMine={initialMine}
              initialLedgerFilters={initialLedgerFilters}
              onAllocationExit={onAllocationExit}
              initialAllocationOrderId={initialAllocationOrderId}
              initialAllocationNotificationId={initialAllocationNotificationId}
              initialInventoryAgeGtDays={initialInventoryAgeGtDays}
              initialInventoryKeyword={initialInventoryKeyword}
              initialInstallmentStatus={initialInstallmentStatus}
              initialReportTab={initialReportTab}
              initialReportFrom={initialReportFrom}
              initialReportTo={initialReportTo}
              initialReportAll={initialReportAll}
              initialFundsTab={initialFundsTab}
              initialCashflowKeyword={initialCashflowKeyword}
              active={isActive}
              focusCustomerId={focusCustomerId}
              customerOrderFilter={customerOrderFilter}
              onClearCustomerOrderFilter={slotKey === "customers" ? clearCustomerOrderFilter : undefined}
              focusCounterpartyId={focusCounterpartyId}
            />
          )}
        </DataTableLoadingProvider>
      </ErrorBoundary>
    </div>
  );
});
