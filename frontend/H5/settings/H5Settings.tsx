import { useSession } from "@/shared/state/session";
import { Navigate, Route, Routes } from "react-router-dom";
import { H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { TeamsPanel } from "@/settings/users/TeamsPanel";
import { UsersPanel } from "@/settings/users/UsersPanel";
import { H5ConfigCenterPanel } from "./config_center/H5ConfigCenterPanel";
import { H5Menu, H5NavLink } from "@h5/shared/ui/H5Menu";
import "./H5Settings.css";

interface TabItem {
  key: string;
  label: string;
  preload?: () => void;
  render: () => React.ReactElement;
}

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
  const organizationPages = pages.filter(page => page.key === "users"
    ? ["user.manage", "user.update", "user.reset-password", "user.status"].some(code => can(code))
    : can("team.create") || can("team.status"));
  const organization = items.find((item) => item.key === "organization");
  return (
    <section className="ui-stack h5-drilldown-page h5-settings">
      <Routes>
        <Route path="/settings" element={<>
          <H5PageHeader title="设置" parent="/me" parentLabel="我的" />
          <SettingsMenu items={items} />
        </>} />
        <Route path="/settings/config-center/*" element={<H5ConfigCenterPanel />} />
        {items.filter((item) => item.key !== "config-center" && item !== organization).map((item) => (
          <Route key={item.key} path={`/settings/${item.key}`} element={<>
            <H5PageHeader title={item.label} parent="/settings" parentLabel="设置" />
            {item.render()}
          </>} />
        ))}
        {organization && <>
          <Route path={organizationPath} element={<>
            <H5PageHeader title={organization.label} parent="/settings" parentLabel="设置" />
            <H5Menu label={organization.label}>
              {organizationPages.map(({ key, label }) => (
                <H5NavLink key={key} code={key} to={`${organizationPath}/${key}`}>{label}</H5NavLink>
              ))}
            </H5Menu>
          </>} />
          {organizationPages.map(({ key, label, Panel }) => (
            <Route key={key} path={`${organizationPath}/${key}`} element={<>
              <H5PageHeader title={label} parent={organizationPath} parentLabel={organization.label} />
              <Panel />
            </>} />
          ))}
        </>}
        <Route path="*" element={<Navigate to="/settings" replace />} />
      </Routes>
    </section>
  );
}
