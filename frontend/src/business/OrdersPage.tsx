import "./OrdersPage.css";
import { prepareInstallmentTab } from "./installments/installmentEntry";
import { useNavigationHandler } from "@/shared/hooks/useNavigationHandler";
import { readListDefaults } from "@/shared/lib/lists/listColumns";
import { PageLoading } from "@/shared/ui/PageLoading";
import { preloadLedgerDetail } from "./shared/order_detail/LedgerOrderDetail";
import { CashflowModal, InventoryRebateModal } from "./shared/ledgerForms";
import { preloadSaleDialog } from "./shared/sale/SaleEntry";
import { canSellInventory } from "@/shared/lib/inventory/inventoryPermissions";
import { useSession } from "@/shared/state/session";
import { useIdlePreload } from "../shared/hooks/useIdlePreload";
import { RetainedPanel } from "../shared/ui/RetainedPanel";
import { BusinessSearch } from "./shared/businessSearch";
import { MemoryRouter, useInRouterContext, useLocation, useNavigate } from "react-router-dom";
import { ListActionButton } from "@/shared/ui/toolbar/ListActionButton";
import "@h5/business/H5Business.css";
/** 业务中心：库存中心、订单台账与分期回款。 */
import { InventoryPanel, OrdersLedgerPanel, InstallmentsPanel } from "./businessPanels";
import { preloadLabel } from "../shared/ui/preloadLabel";
import { startTransition, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dropdown, Tabs } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { ErrorBanner, PermissionButton } from "../shared/ui";
import type { BusinessOrderType } from "../shared/api/types/orders";
import { BUSINESS_CREATE_ITEMS } from "./orders/helpers";
import { OrderModals } from "./orders/actions/OrderModals";
import { useOrdersPageController } from "./orders/useOrdersPageController";
import type { InitialLedgerFilters } from "./orders/ledger/query/useLedgerList";
import type { BusinessCenterEntryTab, BusinessCenterTab } from "./businessCenter";

// 与页签模块一起预热分页与排序配置，不读取未打开页签的业务行。
const warmTab = {
  inventory: () => Promise.all([InventoryPanel.preload(), readListDefaults("INVENTORY")]),
  ledger: () => Promise.all([OrdersLedgerPanel.preload(), readListDefaults("LEDGER")]),
  collections: () => Promise.all([InstallmentsPanel.preload(), readListDefaults("INSTALLMENT")]),
};

const loadingTab = <PageLoading />;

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
  const setKeyword = useNavigationHandler((next: string) => {
    if (props.active === false || !location.pathname.startsWith("/business") || (next === keyword && !exactContract)) return;
    const params = new URLSearchParams(location.search);
    params.delete("exact_contract");
    if (next || params.has("keyword") || props.initialInventoryKeyword !== undefined || props.initialLedgerFilters?.keyword !== undefined) params.set("search", next);
    else params.delete("search");
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true, state: location.state });
  });
  const search = useMemo(() => ({ keyword, setKeyword, exactContract }), [keyword, setKeyword, exactContract]);
  // 切离时传递一次停用状态。之后其他中心的 URL 变化不再触发隐藏列表的搜索和重绘。
  return <RetainedPanel active={props.active !== false}>
    <BusinessSearch.Provider value={search}>
      <OrdersPageContent {...props} location={location} navigate={navigate} />
    </BusinessSearch.Provider>
  </RetainedPanel>;
}

function OrdersPageContent({ location, navigate, initialTab, initialMine = false, initialLedgerFilters, initialAllocationOrderId, initialAllocationNotificationId,
  onAllocationExit, initialInstallmentStatus, initialInventoryAgeGtDays, initialInventoryKeyword, active = true, onNavigate }: OrdersPageProps & {
  location: ReturnType<typeof useLocation>; navigate: ReturnType<typeof useNavigate>;
}) {
  const mobile = useH5Viewport();
  const { can } = useSession();
  const fromOverview = new URLSearchParams(location.search).get("from_overview") === "1";
  const controller = useOrdersPageController({ initialTab, initialMine, initialLedgerFilters, initialAllocationOrderId, initialAllocationNotificationId, active });
  const {
    activeTab,
    allowedTabs,
    inventoryRefreshKey,
    ledger,
    modals,
    setActiveTab,
    setCreateType,
  } = controller;
  // 首屏列表就绪后再预热其他页签。用户主动指向页签仍立即预取。
  const warmPanels: Array<() => Promise<unknown>> = allowedTabs.filter(key => key !== activeTab).map(key => warmTab[key]);
  if (allowedTabs.includes("ledger")) warmPanels.push(preloadLedgerDetail);
  if (activeTab === "inventory" || activeTab === "ledger") {
    if (canSellInventory(can)) warmPanels.push(preloadSaleDialog);
    if (can("order.read") && can("order.event.post")) warmPanels.push(InventoryRebateModal.preload, CashflowModal.preload);
  }
  const listReady = ledger.list.orders.length > 0 || ledger.list.ledgerSummary !== null;
  useIdlePreload(active && activeTab === "ledger" && listReady && !ledger.list.loading, warmPanels);
  const { load, loadError, loading, summaryError, summaryLoading, loadSummary } = ledger.list;
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [enteredOnLedger] = useState(activeTab === "ledger");
  const visitedCollections = useRef(activeTab === "collections");
  // 浏览器历史和跨页导航也会离开分期页，不能只在点击其他页签时记录。
  useLayoutEffect(() => {
    if (active && activeTab === "collections") visitedCollections.current = true;
  }, [active, activeTab]);
  const handleTabChange = (key: BusinessCenterTab) => {
    // 让配置读取和标签切换并行，列表仍按实际分页、排序和筛选加载。
    if (key === "ledger" && allowedTabs.includes(key)) void readListDefaults("LEDGER").catch(() => undefined);
    const query = new URLSearchParams(location.search);
    const keyword = query.get("search") ?? query.get("keyword");
    const change = () => {
      setActiveTab(key);
      navigate({ pathname: `/business/${key}`, search: keyword ? new URLSearchParams({ search: keyword }).toString() : "" });
      if (key === "collections" && !mobile && !keyword && !initialInstallmentStatus
        && !visitedCollections.current && allowedTabs.includes(key)) {
        void prepareInstallmentTab().catch(() => undefined);
      }
    };
    // 库存复用已挂载的表格，订单首屏有加载骨架，两者和手机同步切换。桌面分期首次挂载保留并发渲染。
    if (mobile || key !== "collections" || visitedCollections.current) change();
    else startTransition(change);
  };
  const createOrderAction = mobile || !can("order.create") ? undefined : (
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
      <span className="orders-create-trigger">
        <ListActionButton permission="order.create" aria-haspopup="menu" aria-expanded={createMenuOpen}>新建订单</ListActionButton>
      </span>
    </Dropdown>
  );

  return (
    <section className={mobile ? "ui-stack orders-page h5-business" : "ui-stack orders-page"}
      onPointerDownCapture={event => {
        if (!active || mobile || event.button !== 0 || event.pointerType !== "mouse" || !allowedTabs.includes("ledger")) return;
        if (event.target instanceof Element && event.target.closest('[data-node-key="ledger"]')) ledger.list.prepareFirstPage();
      }}>
      {activeTab === "ledger" ? <ErrorBanner error={loadError ?? summaryError} onRetry={() => void (loadError ? load() : loadSummary())} retrying={loadError ? loading : summaryLoading} /> : null}
      {!allowedTabs.length && createOrderAction}
      {!allowedTabs.length && <p role="status">暂无可查看的业务台账</p>}
      <Tabs
        className="ui-center-tabs"
        activeKey={activeTab}
        onChange={(key) => handleTabChange(key as BusinessCenterTab)}
        items={[
          {
            key: "inventory",
            label: preloadLabel("库存中心", InventoryPanel.preload),
            children: (
              <Suspense fallback={loadingTab}>
                <InventoryPanel warmPanels={warmPanels} active={active && activeTab === "inventory"} refreshKey={inventoryRefreshKey} initialAgeGtDays={initialInventoryAgeGtDays} initialKeyword={initialInventoryKeyword} onNavigate={onNavigate} createAction={activeTab === "inventory" ? createOrderAction : undefined} />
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
                <OrdersLedgerPanel {...ledger} deferFilters={!enteredOnLedger} onNavigate={onNavigate} createAction={createOrderAction} mobile={mobile} active={active && activeTab === "ledger"} />
              </Suspense>
            ),
          },
          {
            key: "collections",
            label: preloadLabel("分期与回款", InstallmentsPanel.preload),
            children: (
              <Suspense fallback={loadingTab}>
                <InstallmentsPanel warmPanels={warmPanels} active={active && activeTab === "collections"} initialStatus={initialInstallmentStatus} />
              </Suspense>
            ),
          },
        ].filter(item => allowedTabs.some(key => key === item.key)).map(item => ({
          ...item,
          children: <RetainedPanel active={active && activeTab === item.key}>{item.children}</RetainedPanel>,
        }))}
      />
      {controller.feedback}
      <OrderModals onAllocationExit={onAllocationExit} controller={modals} onNavigate={onNavigate} />
    </section>
  );
}
