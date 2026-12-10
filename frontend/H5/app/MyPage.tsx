import { Navigate, Route, Routes } from "react-router-dom";
import { LogoutButton } from "@/settings/auth/LogoutButton";
import { UserCenterPage } from "@/settings/auth/UserCenterPage";
import { DEV_ROLES, useSession } from "@/shared/state/session";
import { MobileNavLink, MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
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
    <section className="ui-stack mobile-drilldown-page mobile-profile mobile-profile--home" aria-label="我的">
      <div className="mobile-profile__identity" aria-label="个人名片">
        <span className="mobile-profile__avatar" aria-hidden="true">{Array.from(name)[0]}</span>
        <div className="mobile-profile__identity-text">
          <strong>{name}</strong>
          <span>{username} · {roleLabel}</span>
        </div>
      </div>
      <nav className="mobile-page-menu" aria-label="个人与业务入口">
        <MobileNavLink to="/me/account">用户中心</MobileNavLink>
        {shortcuts.map((entry) => <MobileNavLink key={entry.key} to={`/${entry.key}`}>{entry.label}</MobileNavLink>)}
        <LogoutButton className="profile-page__logout" />
      </nav>
      <footer className="mobile-profile__footer" aria-label="版本与开发团队">V{h5Version.trim()} @宜游轩技术团队</footer>
    </section>
  );
}

const accountTitles = { account: "用户中心", username: "修改用户名", password: "修改密码" };

function AccountScreen({ section }: { section: keyof typeof accountTitles }) {
  const isOverview = section === "account";
  const parent = isOverview ? "/me" : "/me/account";
  const parentLabel = isOverview ? "我的" : "用户中心";
  return (
    <section className="ui-stack mobile-drilldown-page mobile-profile" aria-label={accountTitles[section]}>
      <MobilePageHeader title={accountTitles[section]} parent={parent} parentLabel={parentLabel} />
      <UserCenterPage section={section} />
      {isOverview && <nav className="mobile-page-menu" aria-label="账号设置">
        <MobileNavLink to="/me/account/username">修改用户名</MobileNavLink>
        <MobileNavLink to="/me/account/password">修改密码</MobileNavLink>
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
