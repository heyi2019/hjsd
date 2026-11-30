/** 组件测试渲染助手：与 main.tsx 的 Provider 组合保持一致（ConfigProvider → Theme → Glass → Session）。
 *  测试里不需要加载 CSS：jsdom 只验证 DOM 结构与交互，样式由 ui_guards + 浏览器实测把关。 */
import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { render } from "@testing-library/react";
import type { RenderOptions, RenderResult } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { GlassProvider } from "@/shared/state/glass";
import { SessionProvider } from "@/shared/state/session";
import { ThemeProvider } from "@/shared/state/theme";
import { BusinessPeriodProvider } from "@/shared/state/businessPeriod";
import { DEV_USER_KEY } from "@/shared/api/client";

export function AllProviders({ children, syncDevUser = false }: { children: ReactNode; syncDevUser?: boolean }) {
  return (
    // 关闭 antd 中文按钮自动插空格（"建 单"），否则所有按按钮文案定位的断言都要写正则。
    // 注：antd 5.29 起 autoInsertSpaceInButton 已废弃，改走 button.autoInsertSpace。
    <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }}>
      <ThemeProvider>
        <GlassProvider>
          <SessionProvider syncDevUser={syncDevUser}>{children}</SessionProvider>
        </GlassProvider>
      </ThemeProvider>
    </ConfigProvider>
  );
}

/**
 * 轻量页面渲染器：保留 antd 与权限上下文，跳过主题/玻璃状态层。
 * 大多数页面测试不读取这两个状态，避免每个用例重复启动 matchMedia、
 * localStorage 读写和 documentElement 样式同步。
 */
export function LightProviders({ children, syncDevUser = false }: { children: ReactNode; syncDevUser?: boolean }) {
  return (
    <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }}>
      <SessionProvider syncDevUser={syncDevUser}>{children}</SessionProvider>
    </ConfigProvider>
  );
}

/** 以指定 dev 角色渲染组件；user 会先写入 localStorage，SessionProvider 据此解析权限。 */
export function renderApp(
  ui: ReactElement,
  options: { user?: string; syncDevUser?: boolean } & Omit<RenderOptions, "wrapper"> = {},
): RenderResult {
  const { user, syncDevUser = false, ...rest } = options;
  if (user !== undefined) localStorage.setItem(DEV_USER_KEY, user);
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <AllProviders syncDevUser={syncDevUser}>{children}</AllProviders>
  );
  return render(ui, { wrapper: Wrapper, ...rest });
}

export function renderLight(
  ui: ReactElement,
  options: { user?: string; syncDevUser?: boolean } & Omit<RenderOptions, "wrapper"> = {},
): RenderResult {
  const { user, syncDevUser = false, ...rest } = options;
  if (user !== undefined) localStorage.setItem(DEV_USER_KEY, user);
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <LightProviders syncDevUser={syncDevUser}>{children}</LightProviders>
  );
  return render(ui, { wrapper: Wrapper, ...rest });
}

/** 页面测试使用与应用外壳相同的共享业务周期。 */
export function renderLightWithPeriod(
  ui: ReactElement,
  options: { user?: string; syncDevUser?: boolean } & Omit<RenderOptions, "wrapper"> = {},
): RenderResult {
  const { user, syncDevUser = false, ...rest } = options;
  if (user !== undefined) localStorage.setItem(DEV_USER_KEY, user);
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <LightProviders syncDevUser={syncDevUser}><BusinessPeriodProvider>{children}</BusinessPeriodProvider></LightProviders>
  );
  return render(ui, { wrapper: Wrapper, ...rest });
}
