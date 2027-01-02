import { CustomerListReadiness } from "../customers/profiles/customerListReadiness";
import { useNavigationHandler } from "@/shared/hooks/useNavigationHandler";
import { PageLoading } from "@/shared/ui/PageLoading";
import { ErrorBoundary } from "@/shared/ui/ErrorBoundary";
import { beginOverviewPress, prepareOverviewEntry } from "../finance/overview/overviewEntry";
import { showOrderPress } from "@h5/business/shared/order_detail/orderPressFeedback";
import { prepareAllocation } from "../business/profit_allocation/allocationLoad";
import { canViewOrderAllocation } from "../shared/lib/inventory/inventoryPermissions";
import { prefetchEntry } from "./pagePrefetch";
import { TeamSwitcher } from "@/shared/ui/TeamSwitcher";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { h5ParentState, readH5Parent } from "@h5/shared/ui/h5NavigationState";
import { isH5CustomerDetail } from "@h5/customers/shared/useH5CustomerNavigation";
import { SidebarBrand, TopbarBrand } from "@/shared/ui/TopbarBrand";
import { OverlayTitle } from "@/shared/ui/modals/OverlayTitle";
import { BellOutlined, DoubleLeftOutlined, DoubleRightOutlined, UserOutlined } from "@ant-design/icons";
import { Space } from "antd";
import { startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { matchPath, useLocation, useNavigate } from "react-router-dom";
import { navigation, visibleNavigation } from "./navigation";
import { useTheme } from "../shared/state/theme";
import { ListConfigNotice } from "../shared/ui/lists/ListConfigNotice";
import { startPageLoadTiming } from "../shared/lib/pageLoadTiming";
import { INVENTORY_DETAIL_PATH, ORDER_LEDGER_DETAIL_PATH, type BusinessCenterEntryTab } from "../business/businessCenter";
import { H5PageHeader, H5TopbarContext } from "@h5/shared/ui/H5Navigation";
import { H5NavIcon } from "@h5/shared/ui/H5NavIcon";
import { LogoutButton } from "../settings/auth/LogoutButton";
import projectVersion from "../../../VERSION?raw";
import pcVersion from "../../VERSION?raw";
import { useCenterReturn } from "./useCenterReturn";
import { PageSlot, PAGES } from "./PageFrame";
import { prefetchAllPages, prefetchOnIntent, rememberMobileCenter, scheduleNavigationPreviews } from "./pagePrefetch";
import { useNavigationScrollEdges } from "./useNavigationScrollEdges";
import { useAppRoute } from "./useAppRoute";
import { VersionUpdateNotice } from "./version_update/VersionUpdateNotice";
import { themeOptions } from "./themeOptions";

import { AiAcquisitionPage, ArtworkPage, WeiboPublisherPage } from "../workbench/quick-access/shortcutPages";
const UserCenterPage = lazyPage(() => import("../settings/auth/UserCenterPage").then(({ UserCenterPage }) => ({ default: UserCenterPage })));

import { lazyPage } from "../shared/reload/moduleRecovery";
import { useSession } from "../shared/state/session";

function workbenchTool(pathname: string) {
  if (matchPath("/workbench/acquisition", pathname)) return { title: "AI获客分析", Page: AiAcquisitionPage };
  if (matchPath("/workbench/weibo", pathname)) {
    return { title: "微博铺货", Page: WeiboPublisherPage };
  }
  const artwork = matchPath("/workbench/artwork/*", pathname);
  if (artwork) return { title: "AI 创作", Page: ArtworkPage };
  return null;
}

export function SignedInShell({ mobile }: { mobile: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const {
    active, businessTab, businessMine, initialLedgerFilters, initialAllocationOrderId,
    initialAllocationNotificationId, initialInventoryAgeGtDays, initialInventoryKeyword, initialInstallmentStatus,
    initialReportTab, initialReportFrom, initialReportTo, initialReportAll,
    initialFundsTab, initialCashflowKeyword,
    focusCustomerId, focusCounterpartyId, customerOrderFilter,
  } = useAppRoute(location.pathname, location.search);
  const tool = active === "workbench" ? workbenchTool(location.pathname) : null;
  const toolTitle = tool?.title;
  const { displayName, username, dataOwnerKey, can } = useSession();
  const ledgerDetail = mobile && Boolean(matchPath(INVENTORY_DETAIL_PATH, location.pathname) || matchPath(ORDER_LEDGER_DETAIL_PATH, location.pathname));
  const customerDetail = mobile && isH5CustomerDetail(location.pathname, can);
  const hideH5Nav = mobile && (Boolean(toolTitle) || active === "operations" || active === "settings"
    || customerDetail
    || (active === "me" && !matchPath("/me", location.pathname))
    || ledgerDetail);
  const fromWorkbench = readH5Parent(location.state) === "/workbench";
  const [topbarSlot, setTopbarSlot] = useState<HTMLDivElement | null>(null);
  const showCenterTitle = mobile && !hideH5Nav && ["business", "customers", "funds"].includes(active);
  const showCenterHeader = showCenterTitle || (mobile && (active === "operations" || !!matchPath("/settings", location.pathname)));
  const [userCenterOpen, setUserCenterOpen] = useState<boolean>();
  const { mode, setMode } = useTheme();
  const item = navigation.find((entry) => entry.key === active);
  const timingRootRef = useRef<HTMLElement>(null);
  const pendingCenter = useRef<string>();
  useLayoutEffect(() => { pendingCenter.current = undefined; }, [location.key, dataOwnerKey]);
  const returnToCenter = useCenterReturn(dataOwnerKey, active, location, can);
  const initialTiming = useRef(true);
  useLayoutEffect(() => {
    const first = initialTiming.current;
    initialTiming.current = false;
    const root = timingRootRef.current;
    if (!root) return;
    return startPageLoadTiming(item?.label ?? "页面", root, first ? 0 : performance.now());
  }, [active, location.pathname, location.search, item?.label]);
  const startTabTiming = (target: EventTarget | null, keyboardNavigation = false) => {
    const tab = target instanceof Element ? target.closest('[role="tab"]') : null;
    const root = timingRootRef.current;
    if (!tab || !root || (!keyboardNavigation && tab.getAttribute("aria-selected") === "true")) return;
    const label = keyboardNavigation ? "页签" : tab.textContent?.trim();
    startPageLoadTiming(`${item?.label ?? "页面"} / ${label || "页签"}`, root);
  };
  const fundsPress = useRef<ReturnType<typeof beginOverviewPress> | undefined>(undefined);
  useLayoutEffect(() => { fundsPress.current = undefined; }, [location.key, dataOwnerKey]);
  const navigateTo = useNavigationHandler((key: string, tab?: BusinessCenterEntryTab) => {
    // 非主导航入口仍按显式目标或默认首页打开。
    if (key === "business" && !tab) {
      navigate("/business/inventory");
      return;
    }
    const h5PartyDetail = mobile && /^customers\/(?:profiles|counterparties)\/\d+$/.test(key);
    navigate(`/${key}${tab ? `/${tab}` : ""}`, h5PartyDetail ? { state: h5ParentState(location.pathname, location.search) } : undefined);
    // HashRouter 已同步更新地址，趁资金页尚未挂载就读取余额。
    if (key === "funds" && active !== "funds" && can("finance.overview.read")) prepareOverviewEntry(fundsPress.current);
  });
  const returnToWorkbench = useCallback(() => navigate(-1), [navigate]);
  const navigateToWorkbenchPath = useNavigationHandler((path: string) => {
    const [pathname, search] = path.split("?");
    const id = Number(new URLSearchParams(search).get("allocation_order_id"));
    const state = h5ParentState("/workbench");
    if (pathname === "/business/ledger" && Number.isSafeInteger(id) && id > 0 && canViewOrderAllocation(can)) {
      prefetchEntry(pathname, search, can, mobile);
      navigate(path, { state: { ...state, allocationKey: prepareAllocation(id) } });
      return;
    }
    navigate(path, { state });
  });
  const clearCustomerOrderFilter = useNavigationHandler(() => navigate("/customers", { replace: true }));
  // keep-alive：访问过的页面持续挂载，仅非激活态隐藏（display:none），避免切导航重挂载丢状态。
  const [visited, setVisited] = useState<Set<string>>(() => new Set([active]));
  // 路由变化时在本层补齐已访问集合，避免提交后再让所有页面渲染一次。
  if (!visited.has(active)) setVisited(new Set(visited).add(active));
  const [collapsed, setCollapsed] = useState(false);
  const navRef = useNavigationScrollEdges(!mobile);
  const navItems = visibleNavigation(mobile, can);
  const warmPages = navItems.map(entry => entry.key).join(",");
  const [workbenchReady, setWorkbenchReady] = useState(false);
  // 返回工作台也等本次汇总刷新，避免拿上次的就绪标志并发启动其他中心的读取。
  useEffect(() => {
    if (active !== "workbench") setWorkbenchReady(false);
  }, [active]);
  const onWorkbenchReady = useCallback(() => setWorkbenchReady(true), []);
  const browsingMobileSettings = mobile && active === "settings";
  const fundsOverview = active === "funds" && (new URLSearchParams(location.search).get("tab") ?? "overview") === "overview";
  const waitForWorkbench = active === "workbench" && !tool && !workbenchReady;
  useEffect(() => {
    // 资金总览已有页签预热队列，避免同时下载其他中心挤占明细请求。
    if (!waitForWorkbench && !browsingMobileSettings && !customerDetail && !fundsOverview) return prefetchAllPages(warmPages.split(","), can, mobile);
  }, [warmPages, can, dataOwnerKey, mobile, waitForWorkbench, browsingMobileSettings, customerDetail, fundsOverview]);
  const [customerReady, setCustomerReady] = useState(false);
  const waitForCustomers = active === "customers" && can("customer.read") && !customerReady;
  const ledgerVisited = useRef(false);
  // 空闲时只挂载未激活的页面壳，不能将预备页当成已访问页面。
  const [prepared, setPrepared] = useState<string[]>([]);
  useEffect(() => {
    if (businessTab === "ledger") ledgerVisited.current = true;
    // 刚进工作台便离开时，其消息请求会被取消。后续中心仍能独立准备下一页。
    if (!visited.has("workbench") || !visited.has(active) || waitForWorkbench || waitForCustomers || hideH5Nav || location.search
      || !/^\/(workbench|business(?:\/inventory|\/ledger)?|customers|funds|me)\/?$/.test(location.pathname)) return;
    const entries = warmPages.split(",").filter(key => !visited.has(key));
    if (businessTab === "inventory" && !ledgerVisited.current) entries.push("ledger");
    return scheduleNavigationPreviews(entries, can, active === "workbench", mobile, keys => {
      startTransition(() => setPrepared(keys));
    });
  }, [mobile, waitForWorkbench, waitForCustomers, hideH5Nav, active, businessTab, location.pathname, location.search, visited, warmPages, can, dataOwnerKey]);
  return (
    <div className="app-shell" data-collapsed={!mobile && collapsed}>
      {/* WCAG 2.4.1 Bypass Blocks：键盘 Tab 首站跳过侧栏导航直达主内容。
          HashRouter 下不能用 href="#main-content"（会被当成路由路径），
          故用语义化 <a> 保留链接语义，点击 preventDefault 后由 JS 聚焦主区。
          焦点样式见 a11y.css 的 .skip-link（默认移出视口，:focus-visible 时滑入）。 */}
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        跳到主内容
      </a>
      <aside className="sidebar glass" hidden={hideH5Nav}>
        <SidebarBrand />
        <nav className="nav-list" aria-label="主导航" ref={navRef}>
          {navItems.map(entry => {
            const { key, label } = entry;
            const isCurrent = active === key;
            const prepare = () => {
              if (!isCurrent) prefetchOnIntent(key, can, visited.has(key));
            };
            return (
              <button
                key={key}
                type="button"
                data-nav-key={key}
                className={isCurrent ? "nav-item nav-item--active" : "nav-item"}
                onClick={() => {
                  // 路由提交前连点只写一次历史。切往不同目标（包括立即切回）仍要响应。
                  if (pendingCenter.current === key) return;
                  const home = key === "business" ? "/business/inventory" : "/" + key;
                  if (!pendingCenter.current && isCurrent && location.pathname === home && !location.search) return;
                  pendingCenter.current = key;
                  if (mobile && !isCurrent) rememberMobileCenter(key);
                  const destination = returnToCenter(key);
                  if (destination) navigate(destination);
                  else navigateTo(key);
                }}
                onPointerDown={event => {
                  fundsPress.current = undefined;
                  if (!event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                  const touch = event.pointerType === "touch";
                  if (!isCurrent && key === "funds" && can("finance.overview.read")) {
                    fundsPress.current = beginOverviewPress(mobile);
                    // 空闲队列负责准备页面。触摸可能被取消，已访问集合只随路由更新。
                  }
                  if (touch) prepare();
                }}
                onPointerCancel={() => { fundsPress.current = undefined; }}
                onPointerLeave={event => {
                  if (event.pointerType === "mouse" && event.buttons) fundsPress.current = undefined;
                }}
                onMouseEnter={prepare}
                onFocus={prepare}
                aria-label={label}
                title={label}
                aria-current={isCurrent ? "page" : undefined}
              >
                <span className="nav-item__icon">
                  {"icon" in entry ? entry.icon : <H5NavIcon name={entry.key} selected={isCurrent} />}
                </span>
                <span className="nav-item__label">{label}</span>
              </button>
            );
          })}
        </nav>
        <div className="sidebar-foot"><span>V{pcVersion.trim()} @宜游轩技术团队</span>
          {!mobile && <button type="button" aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={() => setCollapsed(value => !value)}>{collapsed ? <DoubleRightOutlined /> : <DoubleLeftOutlined />}</button>}
        </div>
      </aside>
      <div className="main" data-profile-home={(mobile && active === "me" && !!matchPath("/me", location.pathname)) || undefined}
        data-workbench-hero={mobile && active === "workbench" && !toolTitle ? true : undefined}>
        {mobile && !showCenterTitle && <h1 className="ui-visually-hidden">
          {toolTitle || item?.label || (active === "me" ? "我的" : "工作台")}
        </h1>}
        <header className="topbar view-head" data-center-header={showCenterHeader || undefined}
          data-settings-child={(browsingMobileSettings && !showCenterHeader) || undefined}
          data-detail-header={ledgerDetail ? "ledger" : customerDetail && !matchPath("/customers/leads/*", location.pathname) ? "party" : undefined}>
          {showCenterTitle && <div className="topbar__page"><h1 className="ui-page-header__title">{item?.label}</h1></div>}
          {hideH5Nav && <div className="topbar__page" ref={setTopbarSlot} />}
          <div className="topbar__title">
            <TopbarBrand />
            {!mobile && <h1 className="topbar__page-title">{toolTitle || item?.label || "工作台"}</h1>}
          </div>
          <Space size="small" className="topbar-actions">
            <div className="theme-switch" role="radiogroup" aria-label="主题切换">
              <div className="theme-switch-options">
                {themeOptions.map(({ value, label, shortLabel, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    className={mode === value ? "is-active" : ""}
                    role="radio"
                    aria-checked={mode === value}
                    title={label}
                    onClick={() => setMode(value)}
                  >
                    {!mobile && <Icon aria-hidden />}<span className="theme-label">{shortLabel}</span>
                  </button>
                ))}
              </div>
            </div>
            {!mobile && <TeamSwitcher />}
            {!mobile && can("notification.read") && (active === "workbench" && !toolTitle ?
              <button className="topbar-action inbox-link" type="button" aria-label="查看我的消息"
                onClick={() => document.getElementById("workbench-inbox")?.focus()}><BellOutlined /></button>
              : <span className="topbar-action inbox-link" aria-hidden="true"><BellOutlined /></span>)}
            {/* 用户中心入口：DEV 与生产态都可从顶栏进入（改密码、看角色权限）。
                以 Modal 弹出挂载 UserCenterPage，不占用侧栏 nav 计数与一级路由。
                用 .topbar-action 紧凑幽灵按钮（36px，11-12 令牌回退后与分段控件/选择器/.nav-item 同高），
                不再复用 .nav-item 的透明底+15px 标签观感（改用它是为观感，非高度）。 */}
            {can("account.self") && <button type="button" className="topbar-action" data-user-center-open={!!userCenterOpen} onClick={() => setUserCenterOpen(true)}>
              {!mobile && <span className="profile-avatar" aria-hidden>{(displayName?.trim() || username).slice(0, 2)}</span>}<span className="profile-label">用户中心</span>
            </button>}
            {/* 顶栏只展示登录人姓名（display_name，缺失时回退 username）：角色权限仍可在用户中心查看，
                顶栏不再重复展示。纯文本状态，无 chevron/无 hover，和操作按钮区分。 */}
            <span className="topbar-role">
              <span className="topbar-role-name">{displayName?.trim() || username}</span>
            </span>
            <LogoutButton className="topbar-action topbar-action--logout" />
          </Space>
        </header>
        {username && can("release.read") && <VersionUpdateNotice key={JSON.stringify([dataOwnerKey, mobile])} platform={mobile ? "h5" : "pc"}
          currentVersion={projectVersion} onRefresh={() => window.location.reload()} />}
        <main
          ref={timingRootRef}
          id="main-content"
          tabIndex={-1}
          className={`page-content${mobile ? "" : " page-content--desktop"}`}
          onPointerDownCapture={mobile ? showOrderPress : undefined}
          onClickCapture={(event) => startTabTiming(event.target)}
          onKeyDownCapture={(event) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) startTabTiming(event.target, true);
          }}
        >
          {!mobile && <ListConfigNotice />}
          {/* 路由化 + keep-alive：
              1) 落点由 URL 决定（深链/刷新/前进后退可用），见 navigateTo。
              2) 访问过的页面持续挂载，仅非激活态 display:none，避免切导航重挂载丢状态（原 key={active} 的副作用）。
              3) PageSlot 激活时从隐藏态切换为 page-enter，原位显示内容。 */}
          {[...visited, active, ...prepared].filter((k, i, a) => a.indexOf(k) === i).map((key) => {
            const isActive = key === active;
            const PageComponent = PAGES[key];
            if (!PageComponent) return null;
            const topbar = isActive && hideH5Nav ? topbarSlot : null;
            const page = isActive && tool ? (
              <div className="page-slot page-enter">
                <tool.Page />
              </div>
            ) : (
              <PageSlot
                slotKey={key}
                isActive={isActive}
                PageComponent={PageComponent}
                onNavigate={navigateTo}
                onWorkbenchNavigate={navigateToWorkbenchPath}
                onWorkbenchReady={key === "workbench" ? onWorkbenchReady : undefined}
                initialTab={key === "business" ? businessTab : undefined}
                initialMine={key === "business" && active === "business" ? businessMine : undefined}
                initialLedgerFilters={key === "business" && active === "business" ? initialLedgerFilters : undefined}
                onAllocationExit={key === "business" && isActive && mobile && fromWorkbench && initialAllocationOrderId ? returnToWorkbench : undefined}
                initialAllocationOrderId={key === "business" && active === "business" ? initialAllocationOrderId : undefined}
                initialAllocationNotificationId={key === "business" && active === "business" ? initialAllocationNotificationId : undefined}
                initialInventoryAgeGtDays={key === "business" && active === "business" ? initialInventoryAgeGtDays : undefined}
                initialInventoryKeyword={key === "business" && active === "business" ? initialInventoryKeyword : undefined}
                initialInstallmentStatus={key === "business" && active === "business" ? initialInstallmentStatus : undefined}
                initialReportTab={key === "operations" && active === "operations" ? initialReportTab : undefined}
                initialReportFrom={key === "operations" && active === "operations" ? initialReportFrom : undefined}
                initialReportTo={key === "operations" && active === "operations" ? initialReportTo : undefined}
                initialReportAll={key === "operations" && active === "operations" && initialReportAll}
                initialFundsTab={key === "funds" && active === "funds" ? initialFundsTab : undefined}
                initialCashflowKeyword={key === "funds" && active === "funds" ? initialCashflowKeyword : undefined}
                focusCustomerId={key === "customers" ? focusCustomerId : undefined}
                customerOrderFilter={key === "customers" ? customerOrderFilter : undefined}
                clearCustomerOrderFilter={clearCustomerOrderFilter}
                focusCounterpartyId={key === "customers" ? focusCounterpartyId : undefined}
              />
            );
            return (
              <H5TopbarContext.Provider key={key} value={topbar}>
                {topbar && key === "operations" && <H5PageHeader title="经营中心"
                  parent={fromWorkbench ? "/workbench" : "/me"} parentLabel={fromWorkbench ? "工作台" : "我的"} />}
                <Suspense fallback={isActive ? <PageLoading area="page" /> : null}>
                  {key === "customers" ? <CustomerListReadiness.Provider value={setCustomerReady}>{page}</CustomerListReadiness.Provider> : page}
                </Suspense>
              </H5TopbarContext.Provider>
            );
          })}
        </main>
      </div>
      {userCenterOpen !== undefined && <FeatureModal presentation="detail"
        open={can("account.self") && userCenterOpen}
        title={<OverlayTitle icon={<UserOutlined />}>用户中心</OverlayTitle>}
        footer={null}
        destroyOnHidden
        onCancel={() => setUserCenterOpen(false)}
        width={mobile ? undefined : 620}
        centered={!mobile}
        wrapClassName={mobile ? undefined : "desktop-user-center"}
        className="user-center-modal"
      >
        <ErrorBoundary name="user-center"><Suspense fallback={<PageLoading />}><UserCenterPage /></Suspense></ErrorBoundary>
      </FeatureModal>}
    </div>
  );
}
