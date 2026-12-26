import { useId } from "react";
import { SafetyCertificateFilled } from "@ant-design/icons";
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

const profileIcons = {
  username: <path d="M16 3a3.5 3.5 0 0 1 5 5l-1 1-5-5ZM14 5l5 5-9 9-6 1 1-6ZM3 21h18v2H3z" />,
  password: <path fillRule="evenodd" d="M6 10V7a6 6 0 0 1 12 0v3q3 0 3 3v6q0 3-3 3H6q-3 0-3-3v-6q0-3 3-3Zm2 0h8V7a4 4 0 0 0-8 0ZM11 16v3h2v-3a2 2 0 1 0-2 0Z" />,
  account: <><circle cx="12" cy="7" r="5" /><path d="M2 21a10 8 0 0 1 20 0q0 1-1 1H3q-1 0-1-1" /></>,
  operations: <><rect x="2" y="14" width="5" height="8" rx="1.5" /><rect x="9.5" y="8" width="5" height="14" rx="1.5" /><rect x="17" y="2" width="5" height="20" rx="1.5" /></>,
  settings: <path fillRule="evenodd" d="M10 1h4l.8 2.5 2 .9 2.4-1.1 2.5 3.3-1.5 2.2.5 2.1 2.3 1.4-.8 4-2.7.4-1.4 1.8.4 2.5-3.7 1.8-1.8-2h-2l-1.8 2L5.5 21l.4-2.5-1.4-1.8-2.7-.4-.8-4 2.3-1.4.5-2.1-1.5-2.2 2.5-3.3 2.4 1.1 2-.9ZM12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8" />,
};

function ProfileIcon({ code }: { code: keyof typeof profileIcons }) {
  const id = useId();
  return <span className="h5-menu-icon" data-profile-icon={code} aria-hidden>
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill={`url(#${id})`}>
      <defs><linearGradient id={id} x2="100%" y2="65%">
        <stop stopColor="currentColor" /><stop offset="1" stopColor="var(--profile-icon-end)" />
      </linearGradient></defs>
      {profileIcons[code]}
    </svg>
  </span>;
}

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
            <span className="h5-profile__role"><SafetyCertificateFilled aria-hidden />{roleLabel}</span>
          </div>
          <div className="h5-profile__affiliation">
            {employeeCode && <span className="h5-profile__employee-code">{employeeCode}</span>}
            <TeamSwitcher mobile />
          </div>
        </div>
      </div>
      <H5Menu label="个人与业务入口">
        {can("account.self") && <H5NavLink code="account" icon={<ProfileIcon code="account" />} to="/me/account">{accountTitles.account}</H5NavLink>}
        {shortcuts.map(entry => <H5NavLink key={entry.key} code={entry.key}
          icon={<ProfileIcon code={entry.key === "operations" ? "operations" : "settings"} />}
          preload={() => prefetchOnIntent(entry.key, can)} to={`/${entry.key}`}>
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
        <H5NavLink code="username" icon={<ProfileIcon code="username" />} to="/me/account/username">{accountTitles.username}</H5NavLink>
        <H5NavLink code="password" icon={<ProfileIcon code="password" />} to="/me/account/password">{accountTitles.password}</H5NavLink>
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
