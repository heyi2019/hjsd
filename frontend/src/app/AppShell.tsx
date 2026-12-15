import { h5ParentState, readH5Parent } from "@h5/shared/ui/h5NavigationState";
import { brandMark, TopbarBrand } from "@/shared/ui/TopbarBrand";
import { OverlayTitle } from "@/shared/ui/OverlayTitle";
import { BellOutlined, DoubleLeftOutlined, DoubleRightOutlined, DesktopOutlined, SunOutlined, MoonOutlined, UserOutlined } from "@ant-design/icons";
import { Modal, Space } from "antd";
import { lazyPage } from "../shared/reload/moduleRecovery";
import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { matchPath, Navigate, useLocation, useNavigate } from "react-router-dom";
import { desktopNavigation, mobileNavigation, navigation } from "./navigation";
import { useSession } from "../shared/state/session";
import { useTheme } from "../shared/state/theme";
import { BusinessPeriodProvider } from "../shared/state/businessPeriod";
import { ListConfigNotice } from "../shared/ui/ListConfigNotice";
import { loadOptionSets } from "../shared/lib/optionSets";
import { startPageLoadTiming } from "../shared/lib/pageLoadTiming";
import { WorkbenchPage } from "../workbench/WorkbenchPage";
import { DayScheduleContext, useSystemDaySchedule } from "../shared/state/daySchedule";
import { useDayImage } from "../shared/hooks/useDayImage";
import { CollectorAuthorizePage } from "../settings/auth/CollectorAuthorizePage";
import { LoginPage } from "../settings/auth/LoginPage";
import { ChangePasswordPage } from "../settings/auth/ChangePasswordPage";
import { INVENTORY_DETAIL_PATH, ORDER_LEDGER_DETAIL_PATH, type BusinessCenterEntryTab } from "../business/businessCenter";
import { H5PageHeader, H5TopbarContext } from "@h5/shared/ui/H5Navigation";
import { H5NavIcon } from "@h5/shared/ui/H5NavIcon";
import { LogoutButton } from "../settings/auth/LogoutButton";
import projectVersion from "../../../VERSION?raw";
import { PageSlot, PAGES, prefetchAllPages, prefetchPage } from "./PageFrame";
import { useNavigationScrollEdges } from "./useNavigationScrollEdges";
import { useAppRoute } from "./useAppRoute";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useDayPeriod } from "../shared/hooks/useDayPeriod";
import { VersionUpdateNotice } from "./version_update/VersionUpdateNotice";

const AiAcquisitionPage = lazyPage(() => import("../customers/wechat/AiAcquisitionPage").then(module => ({ default: module.AiAcquisitionPage })));
const ArtworkPage = lazyPage(() => import("../workbench/artwork/ArtworkPage").then(module => ({ default: module.ArtworkPage })));

const UserCenterPage = lazyPage(() => import("../settings/auth/UserCenterPage").then(({ UserCenterPage }) => ({ default: UserCenterPage })));

export function AppShell() {
  const { authenticated, mustChangePassword, dataOwnerKey } = useSession();
  const { pathname, search } = useLocation();
  const mobile = useH5Viewport();
  const signedIn = authenticated && !mustChangePassword;
  const schedule = useSystemDaySchedule(signedIn ? dataOwnerKey : null);
  const { period } = useDayPeriod(signedIn || mobile, schedule);
  const image = useDayImage(period, signedIn ? schedule[period].image : undefined);
  // 当前场景属于登录后的整套界面，不受路由、工作台是否挂载或主题变化影响。
  useLayoutEffect(() => {
    if (!signedIn) return;
    const root = document.documentElement;
    root.dataset.dayPeriod = period;
    if (image?.url) root.style.setProperty("--day-scene-image", `url("${image.url}")`);
    return () => {
      delete root.dataset.dayPeriod;
      root.style.removeProperty("--day-scene-image");
    };
  }, [signedIn, period, image]);
  // H5 的布局标记仍只在手机和窄窗启用。登录前保留原有的内置品牌图。
  useLayoutEffect(() => {
    if (!mobile) return;
    document.documentElement.dataset.h5Period = period;
    return () => { delete document.documentElement.dataset.h5Period; };
  }, [mobile, period]);
  if (!pathname || pathname === "/") {
    return <Navigate to="/workbench" replace />;
  }
  if (!authenticated) return <LoginPage />;
  if (mustChangePassword) return <ChangePasswordPage />;
  if (matchPath("/customers/wechat", pathname)) return <Navigate to={"/workbench/acquisition" + search} replace />;
  if (pathname === "/collector/authorize") return <CollectorAuthorizePage />;
  return <DayScheduleContext.Provider value={schedule}><SignedInShell mobile={mobile} /></DayScheduleContext.Provider>;
}

function SignedInShell({ mobile }: { mobile: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  // 选项词典预加载：让表格展示（StatusTag / labels.ts 映射）在首屏就能读到配置文案，
  // 而不是等某个筛选器组件首次 useOptionSet 时才拉取。
  useEffect(() => {
    void loadOptionSets().catch(() => undefined);
    // 首屏稳定后空闲预加载剩余页面 chunk，任何页面点击即可秒切。
    prefetchAllPages();
  }, []);
  const {
    active, businessTab, businessMine, initialLedgerFilters, initialAllocationOrderId,
    initialAllocationNotificationId, initialInventoryAgeGtDays, initialInventoryKeyword, initialInstallmentStatus,
    initialReportTab, initialReportFrom, initialReportTo, initialReportAll,
    initialFundsTab, initialCashflowKeyword,
    focusCustomerId, focusCounterpartyId, customerOrderFilter,
  } = useAppRoute(location.pathname, location.search);
  const artworkRoute = active === "workbench" && matchPath("/workbench/artwork/*", location.pathname);
  const acquisitionRoute = active === "workbench" && matchPath("/workbench/acquisition", location.pathname);
  const toolTitle = acquisitionRoute ? "AI获客分析" : artworkRoute && (artworkRoute.params["*"]?.split("/")[0] === "describe" ? "AI描述" : "AI作图");
  // 客户详情只在编号有效时挂载，错误的直链仍显示列表和底部导航。
  const customerDetail = matchPath("/customers/profiles/:id", location.pathname)
    ?? matchPath("/customers/counterparties/:id", location.pathname)
    ?? matchPath("/customers/leads/:id", location.pathname);
  const customerDetailId = Number(customerDetail?.params.id);
  const hideH5Nav = mobile && (Boolean(toolTitle) || active === "operations" || active === "settings"
    || (Number.isSafeInteger(customerDetailId) && customerDetailId > 0)
    || (active === "me" && !matchPath("/me", location.pathname))
    || Boolean(matchPath(INVENTORY_DETAIL_PATH, location.pathname) || matchPath(ORDER_LEDGER_DETAIL_PATH, location.pathname)));
  const fromWorkbench = readH5Parent(location.state) === "/workbench";
  const [topbarSlot, setTopbarSlot] = useState<HTMLDivElement | null>(null);
  const [userCenterOpen, setUserCenterOpen] = useState(false);
  const { displayName, username, dataOwnerKey, can } = useSession();
  const { mode, setMode } = useTheme();
  const item = navigation.find((entry) => entry.key === active);
  const timingRootRef = useRef<HTMLElement>(null);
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
  const navigateTo = useCallback((key: string, tab?: BusinessCenterEntryTab) => {
    // 回到业务中心但不指定子页时，进入库存中心。
    if (key === "business" && !tab) {
      navigate("/business/inventory");
      return;
    }
    const h5PartyDetail = mobile && /^customers\/(?:profiles|counterparties)\/\d+$/.test(key);
    navigate(`/${key}${tab ? `/${tab}` : ""}`, h5PartyDetail ? { state: h5ParentState(location.pathname, location.search) } : undefined);
  }, [navigate, mobile, location.pathname, location.search]);
  const returnToWorkbench = useCallback(() => navigate(-1), [navigate]);
  const navigateToWorkbenchPath = useCallback((path: string) => navigate(path, { state: h5ParentState("/workbench") }), [navigate]);
  const clearCustomerOrderFilter = useCallback(() => navigate("/customers", { replace: true }), [navigate]);
  // keep-alive：访问过的页面持续挂载，仅非激活态隐藏（display:none），避免切导航重挂载丢状态。
  const [visited, setVisited] = useState<Set<string>>(() => new Set([active]));
  useEffect(() => {
    setVisited((prev) => (prev.has(active) ? prev : new Set(prev).add(active)));
  }, [active]);
  // 转场重放：不再靠 key 重挂载（那会丢状态），改用 reflow 技巧重放 .page-enter 弹簧入场。
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    el.classList.remove("page-enter");
    void el.offsetWidth; // 强制 reflow，使动画重新触发
    el.classList.add("page-enter");
  }, [active]);
  const [collapsed, setCollapsed] = useState(false);
  const navRef = useNavigationScrollEdges(!mobile);
  const navItems = (mobile ? mobileNavigation : desktopNavigation)
    .filter(({ requiredPermission }) => !requiredPermission || can(requiredPermission));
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
        <div className="app-brand">
          {brandMark}
          宜游轩 <span>ERP</span>
        </div>
        <nav className="nav-list" aria-label="主导航" ref={navRef}>
          {navItems.map(entry => {
            const { key, label } = entry;
            const isCurrent = active === key;
            return (
              <button
                key={key}
                type="button"
                data-nav-key={key}
                className={isCurrent ? "nav-item nav-item--active" : "nav-item"}
                onClick={() => navigateTo(key)}
                onMouseEnter={() => prefetchPage(key)}
                onFocus={() => prefetchPage(key)}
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
        <div className="sidebar-foot"><span>V{projectVersion.trim()} @宜游轩技术团队</span>
          {!mobile && <button type="button" aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={() => setCollapsed(value => !value)}>{collapsed ? <DoubleRightOutlined /> : <DoubleLeftOutlined />}</button>}
        </div>
      </aside>
      <div className="main" data-workbench-hero={mobile && active === "workbench" && !toolTitle ? true : undefined}>
        <header className="topbar view-head">
          {hideH5Nav && <div className="topbar__page" ref={setTopbarSlot} />}
          <div className="topbar__title">
            <TopbarBrand />
            {!mobile && <h1 className="topbar__page-title">{toolTitle || item?.label || "工作台"}</h1>}
          </div>
          <Space size="small" className="topbar-actions">
            <div className="theme-switch" role="radiogroup" aria-label="主题切换">
              <div className="theme-switch-options">
                <button
                  type="button"
                  className={mode === "system" ? "is-active" : ""}
                  role="radio"
                  aria-checked={mode === "system"}
                  onClick={() => setMode("system")}
                >
                  {!mobile && <DesktopOutlined aria-hidden />}<span className="theme-label">系统</span>
                </button>
                <button
                  type="button"
                  className={mode === "light" ? "is-active" : ""}
                  role="radio"
                  aria-checked={mode === "light"}
                  onClick={() => setMode("light")}
                >
                  {!mobile && <SunOutlined aria-hidden />}<span className="theme-label">浅色</span>
                </button>
                <button
                  type="button"
                  className={mode === "dark" ? "is-active" : ""}
                  role="radio"
                  aria-checked={mode === "dark"}
                  onClick={() => setMode("dark")}
                >
                  {!mobile && <MoonOutlined aria-hidden />}<span className="theme-label">深色</span>
                </button>
              </div>
            </div>
            {!mobile && active === "workbench" && !toolTitle &&
              <button className="topbar-action inbox-link" type="button" aria-label="查看我的消息"
                onClick={() => document.getElementById("workbench-inbox")?.focus()}><BellOutlined /></button>}
            {/* 用户中心入口：DEV 与生产态都可从顶栏进入（改密码、看角色权限）。
                以 Modal 弹出挂载 UserCenterPage，不占用侧栏 nav 计数与一级路由。
                用 .topbar-action 紧凑幽灵按钮（36px，11-12 令牌回退后与分段控件/选择器/.nav-item 同高），
                不再复用 .nav-item 的透明底+15px 标签观感（改用它是为观感，非高度）。 */}
            <button type="button" className="topbar-action" data-user-center-open={userCenterOpen} onClick={() => setUserCenterOpen(true)}>
              {!mobile && <span className="profile-avatar" aria-hidden>{(displayName?.trim() || username).slice(0, 2)}</span>}<span className="profile-label">用户中心</span>
            </button>
            {/* 顶栏只展示登录人姓名（display_name，缺失时回退 username）：角色权限仍可在用户中心查看，
                顶栏不再重复展示。纯文本状态，无 chevron/无 hover，和操作按钮区分。 */}
            <span className="topbar-role">
              <span className="topbar-role-name">{displayName?.trim() || username}</span>
            </span>
            <LogoutButton className="topbar-action topbar-action--logout" />
          </Space>
        </header>
        {username && <VersionUpdateNotice key={JSON.stringify([dataOwnerKey, mobile])} platform={mobile ? "h5" : "pc"}
          currentVersion={projectVersion} onRefresh={() => window.location.reload()} />}
        <BusinessPeriodProvider key={dataOwnerKey}><main
          ref={timingRootRef}
          id="main-content"
          tabIndex={-1}
          className={`page-content${mobile ? "" : " page-content--desktop"}`}
          onClickCapture={(event) => startTabTiming(event.target)}
          onKeyDownCapture={(event) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) startTabTiming(event.target, true);
          }}
        >
          {!mobile && <ListConfigNotice />}
          {/* 路由化 + keep-alive：
              1) 落点由 URL 决定（深链/刷新/前进后退可用），见 navigateTo。
              2) 访问过的页面持续挂载，仅非激活态 display:none，避免切导航重挂载丢状态（原 key={active} 的副作用）。
              3) 转场弹簧入场改由 pageRef + reflow 重放（见上方 useEffect），不再靠重挂载。 */}
          <Suspense fallback={<div className="page-loading" role="status">正在打开…</div>}>
            {[...visited, active].filter((k, i, a) => a.indexOf(k) === i).map((key) => {
              const isActive = key === active;
              const PageComponent = key === "workbench" ? WorkbenchPage : PAGES[key];
              if (!PageComponent) return null;
              const topbar = isActive && hideH5Nav ? topbarSlot : null;
              const page = isActive && toolTitle ? (
                <div ref={pageRef} className="page-slot page-enter">
                  {acquisitionRoute ? <AiAcquisitionPage /> : <ArtworkPage />}
                </div>
              ) : (
                <PageSlot
                  slotKey={key}
                  isActive={isActive}
                  hostRef={isActive ? pageRef : undefined}
                  PageComponent={PageComponent}
                  onNavigate={navigateTo}
                  onWorkbenchNavigate={navigateToWorkbenchPath}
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
                  {page}
                </H5TopbarContext.Provider>
              );
            })}
          </Suspense>
        </main></BusinessPeriodProvider>
      </div>
      <Modal
        open={userCenterOpen}
        title={<OverlayTitle icon={<UserOutlined />}>用户中心</OverlayTitle>}
        footer={null}
        destroyOnHidden
        onCancel={() => setUserCenterOpen(false)}
        width={mobile ? undefined : 620}
        centered={!mobile}
        wrapClassName={mobile ? undefined : "desktop-user-center"}
        className="user-center-modal"
      >
        <UserCenterPage />
      </Modal>
    </div>
  );
}
