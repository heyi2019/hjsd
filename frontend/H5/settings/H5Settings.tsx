import { Navigate, Route, Routes } from "react-router-dom";
import { H5NavLink, H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { TeamsPanel } from "@/settings/users/TeamsPanel";
import { UsersPanel } from "@/settings/users/UsersPanel";
import { H5ConfigCenterPanel } from "./config_center/H5ConfigCenterPanel";
import { H5SettingsMenuLabel } from "./H5SettingsMenuLabel";
import "./H5Settings.css";

interface TabItem {
  key: string;
  label: string;
  render: () => React.ReactElement;
}

export function H5Settings({ items }: { items: TabItem[] }) {
  const organization = items.find((item) => item.key === "organization");
  return (
    <section className="ui-stack h5-drilldown-page h5-settings">
      <Routes>
        <Route path="/settings" element={<>
          <H5PageHeader title="设置" parent="/me" parentLabel="我的" />
          <nav className="h5-page-menu" aria-label="设置项目">
            {items.map((item) => <H5NavLink key={item.key} to={`/settings/${item.key}`}>
              <H5SettingsMenuLabel code={item.key}>{item.label}</H5SettingsMenuLabel>
            </H5NavLink>)}
          </nav>
        </>} />
        <Route path="/settings/config-center/*" element={<H5ConfigCenterPanel />} />
        {items.filter((item) => item.key !== "config-center" && item !== organization).map((item) => (
          <Route key={item.key} path={`/settings/${item.key}`} element={<>
            <H5PageHeader title={item.label} parent="/settings" parentLabel="设置" />
            {item.render()}
          </>} />
        ))}
        {organization && <>
          <Route path="/settings/organization" element={<>
            <H5PageHeader title={organization.label} parent="/settings" parentLabel="设置" />
            <nav className="h5-page-menu" aria-label={organization.label}>
              <H5NavLink to="/settings/organization/users"><H5SettingsMenuLabel code="users">用户管理</H5SettingsMenuLabel></H5NavLink>
              <H5NavLink to="/settings/organization/teams"><H5SettingsMenuLabel code="teams">团队管理</H5SettingsMenuLabel></H5NavLink>
            </nav>
          </>} />
          <Route path="/settings/organization/users" element={<>
            <H5PageHeader title="用户管理" parent="/settings/organization" parentLabel={organization.label} />
            <UsersPanel />
          </>} />
          <Route path="/settings/organization/teams" element={<>
            <H5PageHeader title="团队管理" parent="/settings/organization" parentLabel={organization.label} />
            <TeamsPanel />
          </>} />
        </>}
        <Route path="*" element={<Navigate to="/settings" replace />} />
      </Routes>
    </section>
  );
}
