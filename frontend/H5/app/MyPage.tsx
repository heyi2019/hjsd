import { BarChartOutlined, EditOutlined, LockOutlined, LogoutOutlined, SettingOutlined, UserOutlined } from "@ant-design/icons";
import { Navigate, Route, Routes } from "react-router-dom";
import { LogoutButton } from "@/settings/auth/LogoutButton";
import { UserCenterPage } from "@/settings/auth/UserCenterPage";
import { DEV_ROLES, useSession } from "@/shared/state/session";
import { H5NavLink, H5PageHeader } from "@h5/shared/ui/H5Navigation";
import "./MyPage.css";
import { navigation } from "@/app/navigation";
import h5Version from "@h5/VERSION?raw";

function ProfileHome() {
  const { can, displayName, username, role, roleName } = useSession();
  const name = displayName?.trim() || username;
  const roleLabel = roleName ?? DEV_ROLES.find((item) => item.value === role)?.label ?? "未设置角色";
  const shortcuts = navigation.filter((entry) =>
    (entry.key === "operations" || entry.key === "settings") && (!entry.requiredPermission || can(entry.requiredPermission)),
  );
  return (
    <section className="ui-stack h5-drilldown-page h5-profile h5-profile--home" aria-label="我的">
      <div className="h5-profile__identity" aria-label="个人名片">
        <span className="h5-profile__avatar" aria-hidden="true">{Array.from(name)[0]}</span>
        <div className="h5-profile__identity-text">
          <strong>{name}</strong>
          <span>{username} · {roleLabel}</span>
        </div>
      </div>
      <nav className="h5-page-menu" aria-label="个人与业务入口">
        <H5NavLink to="/me/account"><span className="h5-menu-label"><UserOutlined aria-hidden />用户中心</span></H5NavLink>
        {shortcuts.map((entry) => <H5NavLink key={entry.key} to={`/${entry.key}`}>
          <span className="h5-menu-label" data-section={entry.key}>
            {entry.key === "operations" ? <BarChartOutlined aria-hidden /> : <SettingOutlined aria-hidden />}
            {entry.label}
          </span>
        </H5NavLink>)}
        <div className="h5-profile__signout">
          <span className="h5-menu-label" aria-hidden><LogoutOutlined /></span>
          <LogoutButton className="profile-page__logout" />
        </div>
      </nav>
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
    <section className="ui-stack h5-drilldown-page h5-profile" aria-label={accountTitles[section]}>
      <H5PageHeader title={accountTitles[section]} parent={parent} parentLabel={parentLabel} />
      <UserCenterPage section={section} />
      {isOverview && <nav className="h5-page-menu" aria-label="账号设置">
        <H5NavLink to="/me/account/username"><span className="h5-menu-label"><EditOutlined aria-hidden />修改用户名</span></H5NavLink>
        <H5NavLink to="/me/account/password"><span className="h5-menu-label" data-section="password"><LockOutlined aria-hidden />修改密码</span></H5NavLink>
      </nav>}
    </section>
  );
}

export function MyPage({ active }: { active?: boolean }) {
  if (active === false) return null;
  return (
    <Routes>
      <Route path="/me" element={<ProfileHome />} />
      <Route path="/me/account" element={<AccountScreen section="account" />} />
      <Route path="/me/account/username" element={<AccountScreen section="username" />} />
      <Route path="/me/account/password" element={<AccountScreen section="password" />} />
      <Route path="*" element={<Navigate to="/me" replace />} />
    </Routes>
  );
}
