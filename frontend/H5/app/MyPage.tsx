import { TeamSwitcher } from "@/shared/ui/TeamSwitcher";
import { Navigate, Route, Routes } from "react-router-dom";
import { LogoutButton } from "@/settings/auth/LogoutButton";
import { UserCenterPage } from "@/settings/auth/UserCenterPage";
import { DEV_ROLES, useSession } from "@/shared/state/session";
import { H5Menu, H5MenuIcon, H5NavLink } from "@h5/shared/ui/H5Menu";
import { H5DrilldownPage } from "@h5/shared/ui/H5Navigation";
import "./MyPage.css";
import { prefetchOnIntent } from "@/app/pagePrefetch";
import { canAccessOperations, navigation } from "@/app/navigation";
import h5Version from "@h5/VERSION?raw";

function ProfileHome() {
  const { can, displayName, username, employeeCode, role, roleName } = useSession();
  const fullName = displayName?.trim() || username;
  const name = /^1[3-9]\d{9}$/.test(fullName) ? "员工" : fullName;
  const roleLabel = roleName ?? DEV_ROLES.find((item) => item.value === role)?.label ?? "未设置角色";
  const shortcuts = navigation.filter((entry) =>
    (entry.key === "operations" && canAccessOperations(can)) || (entry.key === "settings" && import.meta.env.MODE !== "guest"),
  );
  return (
    <section className="ui-stack h5-drilldown-page h5-profile h5-profile--home" aria-label="我的">
      <div className="h5-profile__identity" aria-label="个人名片">
        <span className="h5-profile__avatar" aria-hidden="true">{Array.from(name).pop()}</span>
        <div className="h5-profile__identity-text">
          <div className="h5-profile__name">
            <strong>{name}</strong>
            <span className="h5-profile__role">{roleLabel}</span>
          </div>
          <div className="h5-profile__affiliation">
            {employeeCode && <span className="h5-profile__employee-code">{employeeCode}</span>}
            <TeamSwitcher mobile />
          </div>
        </div>
      </div>
      <H5Menu label="个人与业务入口">
        {can("account.self") && <H5NavLink code="account" to="/me/account">{accountTitles.account}</H5NavLink>}
        {shortcuts.map(entry => <H5NavLink key={entry.key} code={entry.key} preload={() => prefetchOnIntent(entry.key, can)} to={`/${entry.key}`}>
          {entry.label}
        </H5NavLink>)}
      </H5Menu>
      <LogoutButton className="profile-page__logout" icon={<H5MenuIcon code="logout" />} />
      <footer className="h5-profile__footer" aria-label="版本与开发团队">V{h5Version.trim()} @宜游轩技术团队</footer>
    </section>
  );
}

const accountTitles = { account: "用户中心", username: "修改用户名", password: "修改密码" };

function AccountScreen({ section }: { section: keyof typeof accountTitles }) {
  const isOverview = section === "account";
  const parent = isOverview ? "/me" : "/me/account";
  const parentLabel = isOverview ? "我的" : "用户中心";
  return (
    <H5DrilldownPage className="ui-stack h5-profile" title={accountTitles[section]} parent={parent} parentLabel={parentLabel}>
      <UserCenterPage section={section} />
      {isOverview && <H5Menu label="账号设置">
        <H5NavLink code="username" to="/me/account/username">{accountTitles.username}</H5NavLink>
        <H5NavLink code="password" to="/me/account/password">{accountTitles.password}</H5NavLink>
      </H5Menu>}
    </H5DrilldownPage>
  );
}

export function MyPage({ active }: { active?: boolean }) {
  const { can } = useSession();
  if (active === false) return null;
  return (
    <Routes>
      <Route path="/me" element={<ProfileHome />} />
      {can("account.self") && <>
      <Route path="/me/account" element={<AccountScreen section="account" />} />
      <Route path="/me/account/username" element={<AccountScreen section="username" />} />
      <Route path="/me/account/password" element={<AccountScreen section="password" />} />
      </>}
      <Route path="*" element={<Navigate to="/me" replace />} />
    </Routes>
  );
}
