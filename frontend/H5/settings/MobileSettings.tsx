import { Navigate, Route, Routes } from "react-router-dom";
import { MobileNavLink, MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
import { TeamsPanel } from "@/settings/users/TeamsPanel";
import { UsersPanel } from "@/settings/users/UsersPanel";
import { MobileConfigCenterPanel } from "./config_center/MobileConfigCenterPanel";
import "./MobileSettings.css";

interface TabItem {
  key: string;
  label: string;
  render: () => React.ReactElement;
}

export function MobileSettings({ items }: { items: TabItem[] }) {
  const organization = items.find((item) => item.key === "organization");
  return (
    <section className="ui-stack mobile-drilldown-page mobile-settings">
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
