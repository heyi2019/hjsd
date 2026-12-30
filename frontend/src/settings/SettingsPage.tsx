import { PageLoading } from "@/shared/ui/PageLoading";
/** 设置页入口：仅保留「配置中心」与少数非业务配置类页签。
 * 原业务配置类独立页签（业务类型 / 表单字段 / 列表字段 / 编号序列 / 资金账户 /
 * 游戏与渠道 / 中介业务配置 / 参与方来源）已聚合进「配置中心」（用户裁决 2026-10-31）。
 *
 * 第一性原理：标签 / 权限 / 只读一律取自 configCatalog.ts 单一事实源，组件挂载复用
 * panels/panelRegistry.tsx，消除与注册表重复的硬编码。仅「配置中心」是容器页签，
 * 它不是注册表项，固定置于业务字典之后。

 * 注：账期锁定（period-locks）已由 dev 彻底移除（面板与注册表项均删除），
 * 故 SETTINGS_TAB_ORDER 不含该项。 */
import { useIdlePreload } from "../shared/hooks/useIdlePreload";
import { RetainedPanel } from "../shared/ui/RetainedPanel";
import { Tabs } from "antd";
import { Suspense, useLayoutEffect, useMemo, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { useSession } from "../shared/state/session";
import { useConfigGroups } from "./config_center/useConfigGroups";
import { SETTINGS_ITEMS, SETTINGS_TAB_ORDER } from "./configCatalog";
import { preloadLabel } from "../shared/ui/preloadLabel";
import { topOverlay } from "@/shared/ui/modals/overlayStack";
import { PANEL_REGISTRY, settingsPanelPreload } from "./panels/panelRegistry";
import { H5Settings, preloadH5ConfigCenter } from "@h5/settings/H5Settings";
import { preloadablePage } from "../shared/reload/moduleRecovery";
import { SettingsListPreviews } from "./shared/useSettingsListPreview";
import "./SettingsPage.css";

const ConfigCenterPanel = preloadablePage(() => import("./config_center/ConfigCenterPanel").then(module => ({ default: module.ConfigCenterPanel })));

/** 弹窗自行适配新尺寸。切换路由和页签会卸载表单，等最后一层弹窗关闭再切换。 */
function useSettingsLayout(active: boolean) {
  const mobile = useH5Viewport();
  const [layout, setLayout] = useState(mobile);
  useLayoutEffect(() => {
    if (layout === mobile) return;
    const observer = new MutationObserver(sync);
    function sync() {
      observer.disconnect();
      const overlay = active && topOverlay();
      if (!overlay) {
        setLayout(mobile);
        return;
      }
      // antd 关闭时可能隐藏容器，也可能直接移除 Portal。
      observer.observe(overlay, { attributes: true, attributeFilter: ["class", "style", "aria-hidden"] });
      observer.observe(document.body, { childList: true });
    }
    sync();
    return () => observer.disconnect();
  }, [active, layout, mobile]);
  return layout;
}

/** 设置页顶部页签顺序（不含容器类「配置中心」）；标签 / 权限 / 只读取自 configCatalog。 */
export function SettingsPage({ active = true }: { active?: boolean } = {}) {
  const session = useSession();
  const { can, dataOwnerKey } = session;
  const access = JSON.stringify([dataOwnerKey, session.role, session.ownerScope, session.teamIds, [...session.permissions].sort()]);
  const previews = useMemo(() => new Map(), [access]);
  const mobile = useSettingsLayout(active);
  const [activeTab, setActiveTab] = useState("business-dictionary");

  const groups = useConfigGroups();
  const canOpenOrderTypes = groups.some(group => group.items.some(item => item.key === "order-types"));
  const renderTab = (key: string): React.ReactElement => {
    return PANEL_REGISTRY[key]?.(() => {}, active) ?? null;
  };

  const standaloneTabs = SETTINGS_TAB_ORDER
    .map((key) => SETTINGS_ITEMS.find((i) => i.key === key))
    .filter(
      (item): item is NonNullable<typeof item> =>
        !!item && (!item.permission || can(item.permission)) && (!item.anyPermission || item.anyPermission.some(p => can(p))),
    )
    .map((item) => ({ key: item.key, label: item.label, preload: settingsPanelPreload(item.key), render: () => renderTab(item.key) }));

  // 「配置中心」为容器页签，置于「业务字典」之后。
  const items = [
    ...standaloneTabs.filter((t) => t.key === "business-dictionary"),
    { key: "config-center", label: "配置中心", preload: mobile ? preloadH5ConfigCenter : () => {
      if (canOpenOrderTypes) void settingsPanelPreload("order-types")?.();
      return ConfigCenterPanel.preload();
    }, render: () => <ConfigCenterPanel /> },
    ...standaloneTabs.filter((t) => t.key !== "business-dictionary"),
  ];

  useIdlePreload(active && !mobile, [
    // 优先准备已授权的独立导入入口，避免等待整个配置中心下载完成。
    standaloneTabs.find(item => item.key === "order-import")?.preload,
    ConfigCenterPanel.preload,
    canOpenOrderTypes ? settingsPanelPreload("order-types") : undefined,
    ...standaloneTabs.map(item => item.preload),
  ]);
  if (mobile && !active) return null;
  const content = mobile ? <H5Settings items={items} /> : (
    <section className="ui-stack desktop-center settings-desktop">
      <Tabs
        className="ui-center-tabs settings-tabs"
        more={{ placement: "bottomRight", trigger: ["click"] }}
        activeKey={activeTab}
        onChange={setActiveTab}
        items={items.map(({ render, preload, ...item }) => ({
          ...item,
          label: preloadLabel(item.label, preload),
          // 保留配置导航与字典阅读位置。管理表单切换后销毁，重新进入按最新权限加载。
          children: item.key === "config-center" || item.key === "business-dictionary" ?
            <RetainedPanel key={dataOwnerKey} active={active && activeTab === item.key}>
              <Suspense fallback={<PageLoading />}>
                {item.key === "config-center" ? <ConfigCenterPanel visible={activeTab === item.key} /> :
                  PANEL_REGISTRY[item.key](() => {}, active && activeTab === item.key)}
              </Suspense>
            </RetainedPanel> : activeTab === item.key ? <>
            {(["game-knowledge", "ai-configuration", "organization", "roles"].includes(item.key)) &&
              <h2 className="settings-page__section-title">{item.label}</h2>}
            <Suspense fallback={<PageLoading />}>{render()}</Suspense>
          </> : null,
        }))}
      />
    </section>
  );
  return <SettingsListPreviews.Provider key={access} value={previews}>{content}</SettingsListPreviews.Provider>;
}
