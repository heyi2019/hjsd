import { useH5PressFeedback } from "@h5/shared/hooks/useH5PressFeedback";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { App, ConfigProvider } from "antd";
import { AppFeedbackBridge } from "../shared/ui/appFeedback";
import zhCN from "antd/locale/zh_CN";
import "dayjs/locale/zh-cn";
import { GlassProvider } from "../shared/state/glass";
import { summaryHeadStart } from "../workbench/overview/summaryEntry";
import { BrandingProvider } from "../shared/state/branding";
import { ThemeProvider, useTheme } from "../shared/state/theme";
import { StyleProvider } from "@ant-design/cssinjs";
import { antdStyleTransformers, buildTheme } from "../shared/state/antdTheme";
import { useH5ModalViewport } from "@h5/shared/hooks/useH5ModalViewport";
import { useH5ModalSwipe } from "@h5/shared/hooks/useH5ModalSwipe";
import "../styles.css";
import "../system-shell.css";
import "../shared/styles/tokens.css";
import "../shared/styles/typography.css";
import "../shared/styles/a11y.css";
import "../shared/styles/hierarchy.css";
import "../shared/styles/page-layouts.css";
import "../shared/styles/navigation.css";
import "../shared/styles/day-scene.css";
import "../shared/styles/ui-components.css";
// 直接操纵反馈层必须排在 ui-components.css / antd-adapter.css 之后：
// 本文件用 :where() 零特异性 + 非 !important，靠层叠顺序取胜，
// 提前导入会被后续规则覆盖（:active 缩量被静默吃掉，零报错）。
import "../shared/styles/interactions.css";
import "../shared/ui/antd-adapter.css";
import "../shared/styles/responsive.css";
import "../settings/auth/LoginPage.css";
import "@h5/shared/ui/H5Shell.css";
import "@h5/shared/ui/H5Panels.css";
import "@h5/settings/auth/H5Login.css";

function ThemedApp({ children }: { children: React.ReactNode }) {
  const { mode, resolvedMode } = useTheme();
  useH5PressFeedback();
  useH5ModalSwipe();
  useH5ModalViewport();
  const mobile = useH5Viewport();
  return (
    <ConfigProvider
      locale={zhCN}
      theme={buildTheme(mode === "black" ? mode : resolvedMode)}
      // 全局关闭 antd 两字中文按钮自动插空格：「取消/确认/保存」等会被渲染成「取 消/确 认/保 存」。
      // 覆盖所有 Button/Popconfirm/Drawer（含 Portal 到 body 的浮层，React context 沿组件树传递）。
      // 此前靠 BusinessActionModal 等局部 ConfigProvider 各包一层兜底，遗漏了 ConfirmButton；
      // 收口到全局后，局部冗余一并移除，杜绝同类遗漏。
      button={{ autoInsertSpace: false }}
      // 按压反馈由 interactions.css 提供，避免点击后再挂载水波动画。
      wave={{ disabled: true }}
    >
      <App message={mobile ? { duration: 3.5, maxCount: 2 } : undefined}>
        <AppFeedbackBridge />
        {children}
      </App>
    </ConfigProvider>
  );
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  // 独立演示站使用内置标识，不能请求员工站的配置接口。
  const content = import.meta.env.MODE === "guest" ? children : <BrandingProvider initialWait={summaryHeadStart}>{children}</BrandingProvider>;
  return (
    <StyleProvider transformers={antdStyleTransformers}>
      <ThemeProvider><GlassProvider><ThemedApp>{content}</ThemedApp></GlassProvider></ThemeProvider>
    </StyleProvider>
  );
}
