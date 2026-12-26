import { BusinessSearch } from "./shared/businessSearch";
import { MemoryRouter, useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import { FieldTimeOutlined } from "@ant-design/icons";
import "@h5/business/H5Business.css";
/** 业务中心：库存中心、订单台账与分期回款。 */
import { InventoryPanel, OrdersLedgerPanel, InstallmentsPanel } from "./businessPanels";
import { preloadLabel } from "../shared/ui/preloadLabel";
import { Suspense, useState } from "react";
import { Dropdown, Tabs } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ErrorBanner, PermissionButton } from "../shared/ui";
import { appMessage } from "../shared/ui/appFeedback";
import { installmentsApi } from "../shared/api/installments.api";
import { normalizeError } from "../shared/api/client";
import type { BusinessOrderType } from "../shared/api/types/orders";
import { BUSINESS_CREATE_ITEMS } from "./orders/helpers";
import { OrderModals } from "./orders/actions/OrderModals";
import { useOrdersPageController } from "./orders/useOrdersPageController";
import type { InitialLedgerFilters } from "./orders/ledger/useLedgerList";
import type { BusinessCenterEntryTab, BusinessCenterTab } from "./businessCenter";

const loadingTab = <div className="page-loading" role="status" aria-busy="true">正在打开…</div>;

type OrdersPageProps = {
  initialTab?: BusinessCenterEntryTab;
  initialMine?: boolean;
  initialLedgerFilters?: InitialLedgerFilters;
  initialAllocationOrderId?: number;
  initialAllocationNotificationId?: number;
  onAllocationExit?: () => void;
  initialInstallmentStatus?: string;
  initialInventoryAgeGtDays?: number;
  initialInventoryKeyword?: string;
  active?: boolean;
  onNavigate?: (key: string, tab?: BusinessCenterEntryTab) => void;
};

export function OrdersPage(props: OrdersPageProps = {}) {
  const routed = useInRouterContext();
  return routed ? <RoutedOrdersPage {...props} /> :
    <MemoryRouter initialEntries={[`/business/${props.initialTab ?? "inventory"}`]}><RoutedOrdersPage {...props} /></MemoryRouter>;
}

function RoutedOrdersPage(props: OrdersPageProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const query = new URLSearchParams(location.search);
  const exactContract = location.pathname === "/business/collections" && query.get("exact_contract") === "1";
  const keyword = query.get("search") ?? query.get("keyword") ?? props.initialInventoryKeyword ?? props.initialLedgerFilters?.keyword ?? "";
  const setKeyword = (next: string) => {
    if (props.active === false || !location.pathname.startsWith("/business") || (next === keyword && !exactContract)) return;
    const params = new URLSearchParams(location.search);
    params.delete("exact_contract");
    if (next || params.has("keyword") || props.initialInventoryKeyword !== undefined || props.initialLedgerFilters?.keyword !== undefined) params.set("search", next);
    else params.delete("search");
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true, state: location.state });
  };
  return <BusinessSearch.Provider value={{ keyword, setKeyword, exactContract }}>
    <OrdersPageContent {...props} />
  </BusinessSearch.Provider>;
}

function OrdersPageContent({ initialTab, initialMine = false, initialLedgerFilters, initialAllocationOrderId, initialAllocationNotificationId,
  onAllocationExit, initialInstallmentStatus, initialInventoryAgeGtDays, initialInventoryKeyword, active = true, onNavigate }: OrdersPageProps) {
  const navigate = useNavigate();
  const mobile = useH5Viewport();
  const location = useLocation();
  const fromOverview = new URLSearchParams(location.search).get("from_overview") === "1";
  const controller = useOrdersPageController({ initialTab, initialMine, initialLedgerFilters, initialAllocationOrderId, initialAllocationNotificationId, active });
  const {
    activeTab,
    allowedTabs,
    installmentRefreshKey,
    inventoryRefreshKey,
    ledger,
    modals,
    setActiveTab,
    setCreateType,
    setInstallmentRefreshKey,
  } = controller;
  const { load, loadError, loading, summaryError, summaryLoading, loadSummary } = ledger.list;
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [markingOverdue, setMarkingOverdue] = useState(false);
  const handleTabChange = (key: BusinessCenterTab) => {
    setActiveTab(key);
    const query = new URLSearchParams(location.search);
    const keyword = query.get("search") ?? query.get("keyword");
    navigate({ pathname: `/business/${key}`, search: keyword ? new URLSearchParams({ search: keyword }).toString() : "" });
  };
  const markOverdue = async () => {
    setMarkingOverdue(true);
    try {
      const result = await installmentsApi.markOverdue();
      appMessage.success(result.marked > 0 ? `已标记 ${result.marked} 笔逾期` : "当前无新增逾期合约");
      setInstallmentRefreshKey((key) => key + 1);
    } catch (error) {
      appMessage.error(normalizeError(error).message);
    } finally {
      setMarkingOverdue(false);
    }
  };
  const overdueAction = (
    <PermissionButton permission="order.event.post" className="contract-mark-overdue" icon={<FieldTimeOutlined aria-hidden />} size="small" loading={markingOverdue} onClick={() => void markOverdue()}>
      标记逾期
    </PermissionButton>
  );
  const createOrderAction = mobile ? undefined : (
    <Dropdown
      open={createMenuOpen}
      onOpenChange={setCreateMenuOpen}
      menu={{
        items: BUSINESS_CREATE_ITEMS,
        onClick: ({ key }) => {
          setCreateMenuOpen(false);
          setCreateType(key as BusinessOrderType);
        },
      }}
      trigger={["click"]}
    >
      <ListActionButton permission="order.create">新建订单</ListActionButton>
    </Dropdown>
  );

  return (
    <section className={mobile ? "ui-stack orders-page h5-business" : "ui-stack orders-page"}>
      {activeTab === "ledger" ? <ErrorBanner error={loadError ?? summaryError} onRetry={() => void (loadError ? load() : loadSummary())} retrying={loadError ? loading : summaryLoading} /> : null}
      {!allowedTabs.length && createOrderAction}
      {!allowedTabs.length && <p role="status">暂无可查看的业务台账</p>}
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        destroyOnHidden
        onChange={(key) => handleTabChange(key as BusinessCenterTab)}
        tabBarExtraContent={activeTab === "collections" && !mobile ? overdueAction : undefined}
        items={[
          {
            key: "inventory",
            label: preloadLabel("库存中心", InventoryPanel.preload),
            children: (
              <Suspense fallback={loadingTab}>
                <InventoryPanel active={active} refreshKey={inventoryRefreshKey} initialAgeGtDays={initialInventoryAgeGtDays} initialKeyword={initialInventoryKeyword} onNavigate={onNavigate} createAction={createOrderAction} />
              </Suspense>
            ),
          },
          {
            key: "ledger",
            label: preloadLabel("订单台账", OrdersLedgerPanel.preload),
            children: (
              <Suspense fallback={loadingTab}>
                {fromOverview && location.pathname === "/business/ledger" && <PermissionButton permission="report.read" type="link"
                  onClick={() => onNavigate?.("operations")}>返回经营总览</PermissionButton>}
                <OrdersLedgerPanel {...ledger} onNavigate={onNavigate} createAction={createOrderAction} mobile={mobile} active={active} />
              </Suspense>
            ),
          },
          {
            key: "collections",
            label: preloadLabel("分期与回款", InstallmentsPanel.preload),
            children: (
              <Suspense fallback={loadingTab}>
                <InstallmentsPanel active={active} refreshKey={installmentRefreshKey} initialStatus={initialInstallmentStatus} />
              </Suspense>
            ),
          },
        ].filter(item => allowedTabs.some(key => key === item.key))}
      />
      <OrderModals onAllocationExit={modals.actionOrder?.id === initialAllocationOrderId ? onAllocationExit : undefined} controller={modals} onNavigate={onNavigate} />
    </section>
  );
}
