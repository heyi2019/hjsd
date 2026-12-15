import { Navigate, Route, Routes } from "react-router-dom";
import { H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { TeamsPanel } from "@/settings/users/TeamsPanel";
import { UsersPanel } from "@/settings/users/UsersPanel";
import { H5ConfigCenterPanel } from "./config_center/H5ConfigCenterPanel";
import { H5SettingsLink } from "./H5SettingsLink";
import "./H5Settings.css";

interface TabItem {
  key: string;
  label: string;
  render: () => React.ReactElement;
}

const organizationPath = "/settings/organization";
const organizationPages = [
  { key: "users", label: "用户管理", Panel: UsersPanel },
  { key: "teams", label: "团队管理", Panel: TeamsPanel },
];

export function H5Settings({ items }: { items: TabItem[] }) {
  const organization = items.find((item) => item.key === "organization");
  return (
    <section className="ui-stack h5-drilldown-page h5-settings">
      <Routes>
        <Route path="/settings" element={<>
          <H5PageHeader title="设置" parent="/me" parentLabel="我的" />
          <nav className="h5-page-menu" aria-label="设置项目">
            {items.map((item) => <H5SettingsLink key={item.key} code={item.key} to={`/settings/${item.key}`}>
              {item.label}
            </H5SettingsLink>)}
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
          <Route path={organizationPath} element={<>
            <H5PageHeader title={organization.label} parent="/settings" parentLabel="设置" />
            <nav className="h5-page-menu" aria-label={organization.label}>
              {organizationPages.map(({ key, label }) => (
                <H5SettingsLink key={key} code={key} to={`${organizationPath}/${key}`}>{label}</H5SettingsLink>
              ))}
            </nav>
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
