import { pageLoaders } from "./pageLoaders";
import { preparedPage } from "../shared/reload/moduleRecovery";
import { memo } from "react";
import type { ComponentType } from "react";
import { ErrorBoundary } from "../shared/ui/ErrorBoundary";
import { DataTableLoadingProvider } from "../shared/ui/lists/DataTableLoading";
import type { BusinessCenterEntryTab } from "../business/businessCenter";
import type { InitialLedgerFilters } from "../business/orders/ledger/query/useLedgerList";

export type PageProps = {
  onWorkbenchReady?: () => void;
  onWorkbenchNavigate?: (path: string) => void;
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
  workbench: preparedPage<ComponentType<PageProps>>(pageLoaders.workbench),
  business: preparedPage<ComponentType<PageProps>>(pageLoaders.business),
  customers: preparedPage<ComponentType<PageProps>>(pageLoaders.customers),
  funds: preparedPage<ComponentType<PageProps>>(pageLoaders.funds),
  operations: preparedPage<ComponentType<PageProps>>(pageLoaders.operations),
  settings: preparedPage<ComponentType<PageProps>>(pageLoaders.settings),
  me: preparedPage<ComponentType<PageProps>>(pageLoaders.me),
};

/** keep-alive 页面槽位。memo 化后，AppShell 因 userCenterOpen / 主题等
 *  无关 state 重渲染时，props 未变的隐藏页跳过整棵子树重渲染。
 *
 *  关键：传给各页面的 props 必须摊平为「原始值或稳定引用」——对象/回调若在
 *  AppShell 每次渲染新建，浅比较必然失败，memo 就形同虚设。isActive 是原始值，
 *  切页变化时 props 必变，memo 自动放行（页面内 useEffect([active]) 照常重拉数据）。
 *  这是安全失败设计：漏稳定某个 prop 至多多渲染一次，不会导致数据该刷新却不刷新。 */
export type PageSlotProps = {
  onWorkbenchReady?: () => void;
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
  onWorkbenchReady,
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
      className={`page-slot${slotKey === "business" || slotKey === "customers" || slotKey === "funds" ? " page-slot--quick-entry" : ""}${isActive ? " page-enter" : " page-slot--hidden"}`}
      aria-hidden={!isActive}
    >
      {/* 边界必须挂在 .page-slot 内部：挂在外面时降级卡会顶掉整个 slot，
          page-slot--hidden 随之消失，keep-alive 下隐藏页的错误卡就会叠到
          当前页底部（2026-11-03 实测库存/订单/分期/资金/报表/设置六处全现）。 */}
      <ErrorBoundary name={slotKey}>
        <DataTableLoadingProvider enabled={["business", "customers", "funds", "operations"].includes(slotKey)}>
          <PageComponent
            onNavigate={onNavigate}
            onWorkbenchNavigate={slotKey === "workbench" ? onWorkbenchNavigate : undefined}
            onWorkbenchReady={onWorkbenchReady}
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
        </DataTableLoadingProvider>
      </ErrorBoundary>
    </div>
  );
});
