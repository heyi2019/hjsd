import { TeamSwitcher } from "@/shared/ui/TeamSwitcher";
import { captureApiSession } from "../shared/api/client";
import { lazyPage } from "../shared/reload/moduleRecovery";
import { useSession } from "../shared/state/session";
import { DayScheduleContext, useSystemDaySchedule } from "../shared/state/daySchedule";
import { useDayImage } from "../shared/hooks/useDayImage";
import { LoginPage } from "../settings/auth/LoginPage";
import { ChangePasswordPage } from "../settings/auth/ChangePasswordPage";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useDayPeriod } from "../shared/hooks/useDayPeriod";
import { Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { matchPath, Navigate, useLocation } from "react-router-dom";

const InvitationDialog = lazyPage(() => import("../settings/users/GuestInvitation").then(module => ({ default: module.InvitationDialog })));
const CollectorAuthorizePage = lazyPage(() => import("../settings/auth/CollectorAuthorizePage").then(module => ({ default: module.CollectorAuthorizePage })));
const loadSignedInShell = () => import("./SignedInShell").then(module => ({ default: module.SignedInShell }));
const SignedInShell = lazyPage(loadSignedInShell);

export function AppShell() {
  const { teamScope, authenticated, mustChangePassword, dataOwnerKey, permissionsReady, sessionError, can } = useSession();
  const { pathname, search } = useLocation();
  const mobile = useH5Viewport();
  const choosingTeam = teamScope && teamScope.teams.length > 1 && !teamScope.selected;
  const signedIn = !choosingTeam && authenticated && !mustChangePassword && permissionsReady !== false;
  const collector = pathname === "/collector/authorize";
  // 权限读取期间仅并行下载界面代码，页面挂载及数据请求仍等待权限通过。
  useEffect(() => {
    if (authenticated && !mustChangePassword && !collector && permissionsReady === false && !sessionError) {
      void loadSignedInShell().catch(() => undefined);
    }
  }, [authenticated, mustChangePassword, collector, permissionsReady, sessionError]);
  const firstPage = useRef(true);
  // 直达页面时并行加载目标模块和列表配置。带筛选条件时不预取默认库存数据。
  useEffect(() => {
    if (!signedIn || !firstPage.current) return;
    firstPage.current = false;
    const current = captureApiSession();
    const prepareList = (scope: string) => {
      void import("../shared/lib/listColumns").then(module => {
        if (current()) return module.readListDefaults(scope);
      }).catch(() => undefined);
    };
    const [page, tab] = pathname.split("/").filter(Boolean);
    if (page === "settings") {
      void import("../settings/SettingsPage").catch(() => undefined);
    } else if (page === "customers" && !tab && can("customer.read")) {
      void import("../customers/CustomersPage").catch(() => undefined);
      prepareList("CUSTOMER");
    } else if (page === "business" && tab === "ledger" && can("order.read")) {
      void import("../business/OrdersPage").catch(() => undefined);
      void import("../business/orders/ledger/OrdersLedgerPanel").catch(() => undefined);
      prepareList("LEDGER");
    } else if (page === "business" && tab === "collections" && can("installment.read")) {
      void import("../business/OrdersPage").catch(() => undefined);
      void import("../business/installments/InstallmentsPanel").catch(() => undefined);
      prepareList("INSTALLMENT");
    }
    if (search || !/^\/business(?:\/inventory)?\/?$/.test(pathname) || !can("inventory.read")) return;
    void import("../business/OrdersPage").catch(() => undefined);
    void import("../business/inventory/InventoryPanel").catch(() => undefined);
    void import("../shared/prefetch/businessData").then(module => {
      if (current()) return module.prefetchBusinessData(current);
    }).catch(() => undefined);
  }, [signedIn, pathname, search, can, dataOwnerKey]);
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
  if (permissionsReady === false) return <div className="page-loading" role="status">
    {sessionError ? <>{sessionError}<button type="button" onClick={() => window.location.reload()}>重新加载</button></> : "正在读取权限…"}
  </div>;
  if (choosingTeam) return <TeamSwitcher initial />;
  if (pathname === "/guest-invitation") return <Suspense fallback={<div role="status">正在打开…</div>}>
    <InvitationDialog close={() => window.location.replace("#/workbench")} />
  </Suspense>;
  if (matchPath("/customers/wechat", pathname)) return <Navigate to={"/workbench/acquisition" + search} replace />;
  return <DayScheduleContext.Provider value={schedule}>
    <Suspense fallback={<div className="page-loading" role="status">正在打开…</div>}>
      {collector ? <CollectorAuthorizePage /> : <SignedInShell mobile={mobile} />}
    </Suspense>
  </DayScheduleContext.Provider>;
}
