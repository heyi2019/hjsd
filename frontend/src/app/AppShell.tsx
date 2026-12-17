import { lazyPage } from "../shared/reload/moduleRecovery";
import { useSession } from "../shared/state/session";
import { DayScheduleContext, useSystemDaySchedule } from "../shared/state/daySchedule";
import { useDayImage } from "../shared/hooks/useDayImage";
import { CollectorAuthorizePage } from "../settings/auth/CollectorAuthorizePage";
import { LoginPage } from "../settings/auth/LoginPage";
import { ChangePasswordPage } from "../settings/auth/ChangePasswordPage";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useDayPeriod } from "../shared/hooks/useDayPeriod";
import { Suspense, useLayoutEffect } from "react";
import { matchPath, Navigate, useLocation } from "react-router-dom";

const SignedInShell = lazyPage(() => import("./SignedInShell").then(module => ({ default: module.SignedInShell })));

export function AppShell() {
  const { authenticated, mustChangePassword, dataOwnerKey, permissionsReady, sessionError } = useSession();
  const { pathname, search } = useLocation();
  const mobile = useH5Viewport();
  const signedIn = authenticated && !mustChangePassword && permissionsReady !== false;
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
  if (matchPath("/customers/wechat", pathname)) return <Navigate to={"/workbench/acquisition" + search} replace />;
  if (pathname === "/collector/authorize") return <CollectorAuthorizePage />;
  return <DayScheduleContext.Provider value={schedule}>
    <Suspense fallback={<div className="page-loading" role="status">正在打开…</div>}>
      <SignedInShell mobile={mobile} />
    </Suspense>
  </DayScheduleContext.Provider>;
}
