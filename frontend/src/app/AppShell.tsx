import { PageLoading, PageLoadingProvider } from "@/shared/ui/PageLoading";
import { prepareDictionaryEntry } from "../settings/business_dictionary/businessDictionaryEntry";
import { preparePayrollEntry } from "../finance/payroll/payrollEntry";
import { prepareAccountCheckEntry } from "../finance/reconciliation/accountCheckEntry";
import { prepareOverviewEntry } from "../finance/overview/overviewEntry";
import { isWorkbenchOpen } from "../workbench/preferences/useWorkbenchDisclosure";
import { prepareInboxEntry } from "../workbench/notifications/inboxEntry";
import { prepareSummaryEntry, summaryHeadStart } from "../workbench/overview/summaryEntry";
import { captureApiSession, captureReadScope } from "../shared/api/client";
import { brandingEntry, scheduleEntry } from "../shared/state/settingsEntryRead";
import { BusinessPeriodProvider, useBusinessPeriod } from "../shared/state/businessPeriod";
import { getOptionSetsCache, loadOptionSets } from "../shared/lib/options/optionSetsStore";
import { pageLoaders } from "./pageLoaders";
import { prefetchEntry, prefetchPeriodEntry, warmEntryModules } from "./pagePrefetch";
import { lazyPage } from "../shared/reload/moduleRecovery";
import { useSession } from "../shared/state/session";
import { DayScheduleContext, useSystemDaySchedule } from "../shared/state/daySchedule";
import { useDayImage } from "../shared/hooks/useDayImage";
import { LoginPage } from "../settings/auth/LoginPage";
import { ChangePasswordPage } from "../settings/auth/ChangePasswordPage";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useDayPeriod } from "../shared/hooks/useDayPeriod";
import { ErrorBoundary } from "@/shared/ui/ErrorBoundary";
import { Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { matchPath, Navigate, useLocation } from "react-router-dom";

const InvitationDialog = lazyPage(() => import("../settings/users/teams/GuestInvitation").then(module => ({ default: module.InvitationDialog })));
const CollectorAuthorizePage = lazyPage(() => import("../settings/auth/CollectorAuthorizePage").then(module => ({ default: module.CollectorAuthorizePage })));
const loadSignedInShell = () => import("./SignedInShell").then(module => ({ default: module.SignedInShell }));
const SignedInShell = lazyPage(loadSignedInShell);

export function warmWorkbenchModules() {
  void loadSignedInShell().catch(() => undefined);
  void pageLoaders.workbench().catch(() => undefined);
}

// 初次加载共享词典请求；已有内存快照时仍单独读取最新当期。
function initialOptions() {
  return getOptionSetsCache() ? undefined : loadOptionSets();
}

// 仅在外壳代码仍在加载时抢先取数。若页面先挂载，由页面自己读取。
function PeriodEntry() {
  const { pathname, search } = useLocation();
  const { can } = useSession();
  const { ready, period } = useBusinessPeriod();
  useEffect(() => {
    if (!ready || !period) return;
    const valid = captureReadScope();
    let active = true;
    void prefetchPeriodEntry(pathname, search, can, period, () => active && valid()).catch(() => undefined);
    return () => { active = false; };
  }, [ready, period, pathname, search, can]);
  return null;
}

export function AppShell() {
  return <PageLoadingProvider><AppContent /></PageLoadingProvider>;
}

function AppContent() {
  const { authenticated, mustChangePassword, dataOwnerKey, permissionsReady, sessionError, can } = useSession();
  const { pathname, search, key } = useLocation();
  // 离开直达页即丢弃未接手的读取，浏览器后退也不能复用旧的编辑基线。
  useLayoutEffect(() => () => {
    brandingEntry.clear();
    scheduleEntry.clear();
  }, [key]);
  const mobile = useH5Viewport();
  const signedIn = authenticated && !mustChangePassword && permissionsReady !== false;
  const collector = pathname === "/collector/authorize";
  // 权限读取期间仅并行下载界面代码，页面挂载及数据请求仍等待权限通过。
  useLayoutEffect(() => {
    if (authenticated && !mustChangePassword && !collector && permissionsReady === false && !sessionError) {
      const warmShell = () => { void loadSignedInShell().catch(() => undefined); };
      if (!warmEntryModules(pathname, mobile)) return warmShell();
      // 让会话请求先进入浏览器队列，避免外壳的并行分包占满连接。
      const frame = requestAnimationFrame(warmShell);
      return () => cancelAnimationFrame(frame);
    }
  }, [authenticated, mustChangePassword, collector, permissionsReady, sessionError, pathname, mobile]);
  const firstEntry = useRef(true);
  useLayoutEffect(() => {
    if (!signedIn || !firstEntry.current) return;
    firstEntry.current = false;
    if (!mobile && pathname === "/settings" && !search) return prepareDictionaryEntry();
    if (pathname === "/funds" && search === "?tab=payroll" && can("payroll.read")) return preparePayrollEntry();
    if (pathname === "/funds" && search === "?tab=reconciliations" && can("reconciliation.read")) return prepareAccountCheckEntry();
    if (pathname === "/funds" && !search && can("finance.overview.read")) {
      return prepareOverviewEntry();
    }
    if (pathname === "/workbench") {
      // 复用入口已有的汇总请求，消息最多让行 300ms，慢汇总不会阻塞消息。
      const clearSummary = !search ? prepareSummaryEntry() : undefined;
      const clearInbox = can("notification.read") ? prepareInboxEntry(!isWorkbenchOpen("workbench.layout.v1." + (mobile ? "mobile." : "desktop.") + dataOwnerKey + ".messages"), captureApiSession()) : undefined;
      return () => { clearSummary?.(); clearInbox?.(); };
    }
  }, [signedIn, key, dataOwnerKey, mobile, pathname, search, can]);
  const firstPage = useRef(true);
  const visitedCustomers = useRef(false);
  // 直达页面时并行加载目标模块和列表配置。带筛选条件时不预取默认库存数据。
  useLayoutEffect(() => {
    if (!signedIn) return;
    // 从其他中心第一次打开客户档案也并行取数。回访及带筛选入口由页面保留的状态决定查询。
    const firstCustomer = !visitedCustomers.current && pathname === "/customers" && !search;
    if (/^\/customers(?:\/|$)/.test(pathname)) visitedCustomers.current = true;
    if (!firstPage.current && !firstCustomer) return;
    firstPage.current = false;
    prefetchEntry(pathname, search, can, mobile);
  }, [signedIn, pathname, search, can, dataOwnerKey, mobile]);
  const schedule = useSystemDaySchedule(signedIn ? dataOwnerKey : null, summaryHeadStart);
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
  // H5 的布局标记只在手机和窄窗启用。登录页的场景在页面自身读取和渲染。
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
  if (permissionsReady === false) return sessionError ? <div className="page-loading page-loading--screen page-loading__content" role="status">
    {sessionError}<button type="button" onClick={() => window.location.reload()}>重新加载</button>
  </div> : <PageLoading area="screen" message="正在读取权限…" />;
  if (pathname === "/guest-invitation") return <ErrorBoundary name="invitation"><Suspense fallback={<PageLoading area="screen" />}>
    <InvitationDialog close={() => window.location.replace("#/workbench")} />
  </Suspense></ErrorBoundary>;
  if (matchPath("/customers/wechat", pathname)) return <Navigate to={"/workbench/acquisition" + search} replace />;
  const content = (
    <ErrorBoundary name="app"><Suspense fallback={<>{!collector && <PeriodEntry />}<PageLoading area="screen" /></>}>
      {collector ? <CollectorAuthorizePage /> : <SignedInShell mobile={mobile} />}
    </Suspense></ErrorBoundary>
  );
  // 权限就绪后并行加载词典和页面代码，授权页不读取业务配置。
  return <DayScheduleContext.Provider value={schedule}>
    {collector ? content : <BusinessPeriodProvider key={dataOwnerKey} initialOptions={initialOptions}>
      {content}
    </BusinessPeriodProvider>}
  </DayScheduleContext.Provider>;
}
