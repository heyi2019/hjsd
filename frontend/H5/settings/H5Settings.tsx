import { useIdlePreload } from "@/shared/hooks/useIdlePreload";
import { PageLoading } from "@/shared/ui/PageLoading";
import { useSession } from "@/shared/state/session";
import { Navigate, Route, Routes, useMatch } from "react-router-dom";
import { H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { Suspense } from "react";
import { preloadablePage } from "@/shared/reload/moduleRecovery";
import { canPreloadH5Menu, H5Menu, H5NavLink } from "@h5/shared/ui/H5Menu";
import "./H5Settings.css";

const H5ConfigCenterPanel = preloadablePage(() => import("./config_center/H5ConfigCenterPanel").then(module => ({ default: module.H5ConfigCenterPanel })));
export const preloadH5ConfigCenter = H5ConfigCenterPanel.preload;

function SettingsContent({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<PageLoading />}>{children}</Suspense>;
}

interface TabItem {
  key: string;
  label: string;
  preload?: () => Promise<void>;
  render: () => React.ReactElement;
}

const UsersPanel = preloadablePage(() => import("@/settings/users/members/UsersPanel").then(module => ({ default: module.UsersPanel })));
const TeamsPanel = preloadablePage(() => import("@/settings/users/teams/TeamsPanel").then(module => ({ default: module.TeamsPanel })));

const organizationPath = "/settings/organization";
const pages = [
  { key: "users", label: "用户管理", Panel: UsersPanel },
  { key: "teams", label: "团队管理", Panel: TeamsPanel },
];

function menuGroup(key: string) {
  if (["organization", "roles", "audit"].includes(key)) return "组织与安全";
  if (["appearance", "version-history"].includes(key)) return "系统";
  return "业务与工具";
}

function SettingsMenu({ items }: { items: TabItem[] }) {
  // 仅在设置菜单停留时串行预热有权限的页面代码，不提前读取设置数据。
  useIdlePreload(canPreloadH5Menu(), items.map(item => item.preload));
  const groups: Record<string, TabItem[]> = {};
  for (const item of items) {
    (groups[menuGroup(item.key)] ??= []).push(item);
  }
  return <div className="h5-settings-home">
    <H5Menu label="设置项目">
      {Object.entries(groups).map(([title, links]) => (
        <section key={title}>
          <h3>{title}</h3>
          <div className="h5-settings-home__links">
            {links.map(({ key, label, preload }) => (
              <H5NavLink key={key} code={key} preload={preload} to={`/settings/${key}`}>{label}</H5NavLink>
            ))}
          </div>
        </section>
      ))}
    </H5Menu>
  </div>;
}

export function H5Settings({ items }: { items: TabItem[] }) {
  const { can } = useSession();
  if (useMatch("/settings")) return (
    <section className="ui-stack h5-drilldown-page h5-settings">
      <H5PageHeader title="设置" parent="/me" parentLabel="我的" />
      <SettingsMenu items={items} />
    </section>
  );
  const organizationPages = pages.filter(page => page.key === "users"
    ? ["user.manage", "user.update", "user.reset-password", "user.status"].some(code => can(code))
    : can("team.create") || can("team.status"));
  const organization = items.find((item) => item.key === "organization");
  return (
    <section className="ui-stack h5-drilldown-page h5-settings">
      <Routes>
        <Route path="/settings/config-center/*" element={<SettingsContent><H5ConfigCenterPanel /></SettingsContent>} />
        {items.filter((item) => item.key !== "config-center" && item !== organization).map((item) => (
          <Route key={item.key} path={`/settings/${item.key}`} element={<>
            <H5PageHeader title={item.label} parent="/settings" parentLabel="设置" />
            <SettingsContent>{item.render()}</SettingsContent>
          </>} />
        ))}
        {organization && <>
          <Route path={organizationPath} element={<>
            <H5PageHeader title={organization.label} parent="/settings" parentLabel="设置" />
            <H5Menu label={organization.label}>
              {organizationPages.map(({ key, label, Panel }) => (
                <H5NavLink key={key} code={key} preload={Panel.preload} to={`${organizationPath}/${key}`}>{label}</H5NavLink>
              ))}
            </H5Menu>
          </>} />
          {organizationPages.map(({ key, label, Panel }) => (
            <Route key={key} path={`${organizationPath}/${key}`} element={<>
              <H5PageHeader title={label} parent={organizationPath} parentLabel={organization.label} />
              <SettingsContent><Panel /></SettingsContent>
            </>} />
          ))}
        </>}
        <Route path="*" element={<Navigate to="/settings" replace />} />
      </Routes>
    </section>
  );
}
