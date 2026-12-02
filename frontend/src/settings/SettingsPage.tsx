/** 设置页入口：仅保留「配置中心」与少数非业务配置类页签。
 * 原业务配置类独立页签（业务类型 / 表单字段 / 列表字段 / 编号序列 / 资金账户 /
 * 游戏与渠道 / 中介业务配置 / 参与方来源）已聚合进「配置中心」（用户裁决 2026-10-31）。
 *
 * 第一性原理：标签 / 权限 / 只读一律取自 configCatalog.ts 单一事实源，组件挂载复用
 * panels/panelRegistry.tsx，消除与注册表重复的硬编码。仅「配置中心」是容器页签，
 * 它不是注册表项，固定置于业务字典之后。

 * 注：账期锁定（period-locks）已由 dev 彻底移除（面板与注册表项均删除），
 * 故 SETTINGS_TAB_ORDER 不含该项。 */
import { Tabs } from "antd";
import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useMobileViewport } from "../shared/hooks/useMobileViewport";
import { useSession } from "../shared/state/session";
import { MobileNavLink, MobilePageHeader } from "../shared/ui/MobileNavigation";
import { SETTINGS_ITEMS, SETTINGS_TAB_ORDER } from "./configCatalog";
import { PANEL_REGISTRY } from "./panels/panelRegistry";
import { ConfigCenterPanel, MobileConfigCenterPanel } from "./panels/ConfigCenterPanel";
import { TeamsPanel } from "./users/TeamsPanel";
import { UsersPanel } from "./users/UsersPanel";

interface TabItem {
  key: string;
  label: string;
  render: () => React.ReactElement;
}

/** 设置页左侧页签顺序（不含容器类「配置中心」）；标签 / 权限 / 只读取自 configCatalog。 */
export function SettingsPage({ active = true }: { active?: boolean } = {}) {
  const { can } = useSession();
  const mobile = useMobileViewport();
  const [compact, setCompact] = useState(false);
  const [activeTab, setActiveTab] = useState("business-dictionary");

  useEffect(() => {
    const media = window.matchMedia?.("(max-width: 960px)");
    if (!media) return undefined;
    const sync = () => setCompact(media.matches);
    sync();
    media.addEventListener?.("change", sync);
    return () => media.removeEventListener?.("change", sync);
  }, []);

  const renderTab = (key: string): React.ReactElement => {
    return PANEL_REGISTRY[key]?.(() => {}) ?? null;
  };

  const standaloneTabs: TabItem[] = SETTINGS_TAB_ORDER
    .map((key) => SETTINGS_ITEMS.find((i) => i.key === key))
    .filter(
      (item): item is NonNullable<typeof item> =>
        !!item && (!item.permission || can(item.permission)),
    )
    .map((item) => ({ key: item.key, label: item.label, render: () => renderTab(item.key) }));

  // 「配置中心」为容器页签，置于「业务字典」之后。
  const items: TabItem[] = [
    ...standaloneTabs.filter((t) => t.key === "business-dictionary"),
    { key: "config-center", label: "配置中心", render: () => <ConfigCenterPanel /> },
    ...standaloneTabs.filter((t) => t.key !== "business-dictionary"),
  ];

  if (mobile) return active ? <MobileSettings items={items} /> : null;

  return (
    <section className="ui-stack">
      <Tabs
        className="settings-tabs"
        tabPosition={compact ? "top" : "left"}
        activeKey={activeTab}
        onChange={setActiveTab}
        items={items.map(({ render, ...item }) => ({
          ...item,
          // 隐藏 Tab 不挂载，避免打开设置页时提前请求所有管理数据。
          children: activeTab === item.key ? render() : null,
        }))}
      />
    </section>
  );
}

function MobileSettings({ items }: { items: TabItem[] }) {
  const organization = items.find((item) => item.key === "organization");
  return (
    <section className="ui-stack mobile-drilldown-page">
      <Routes>
        <Route path="/settings" element={<>
          <MobilePageHeader title="设置" parent="/me" parentLabel="我的" />
          <nav className="mobile-page-menu" aria-label="设置项目">
            {items.map((item) => <MobileNavLink key={item.key} to={`/settings/${item.key}`}>{item.label}</MobileNavLink>)}
          </nav>
        </>} />
        <Route path="/settings/config-center/*" element={<MobileConfigCenterPanel />} />
        {items.filter((item) => item.key !== "config-center" && item !== organization).map((item) => (
          <Route key={item.key} path={`/settings/${item.key}`} element={<>
            <MobilePageHeader title={item.label} parent="/settings" parentLabel="设置" />
            {item.render()}
          </>} />
        ))}
        {organization && <>
          <Route path="/settings/organization" element={<>
            <MobilePageHeader title={organization.label} parent="/settings" parentLabel="设置" />
            <nav className="mobile-page-menu" aria-label={organization.label}>
              <MobileNavLink to="/settings/organization/users">用户管理</MobileNavLink>
              <MobileNavLink to="/settings/organization/teams">团队管理</MobileNavLink>
            </nav>
          </>} />
          <Route path="/settings/organization/users" element={<>
            <MobilePageHeader title="用户管理" parent="/settings/organization" parentLabel={organization.label} />
            <UsersPanel />
          </>} />
          <Route path="/settings/organization/teams" element={<>
            <MobilePageHeader title="团队管理" parent="/settings/organization" parentLabel={organization.label} />
            <TeamsPanel />
          </>} />
        </>}
        <Route path="*" element={<Navigate to="/settings" replace />} />
      </Routes>
    </section>
  );
}
