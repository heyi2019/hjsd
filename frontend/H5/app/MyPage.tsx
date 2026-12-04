import { Navigate, Route, Routes } from "react-router-dom";
import { LogoutButton } from "@/settings/auth/LogoutButton";
import { UserCenterPage } from "@/settings/auth/UserCenterPage";
import { useSession } from "@/shared/state/session";
import { MobileNavLink, MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
import "./MyPage.css";
import { navigation } from "@/app/navigation";

function ProfileHome() {
  const { can } = useSession();
  const shortcuts = navigation.filter((entry) =>
    (entry.key === "operations" || entry.key === "settings") && (!entry.requiredPermission || can(entry.requiredPermission)),
  );
  return (
    <section className="ui-stack mobile-drilldown-page mobile-profile" aria-label="我的">
      <nav className="mobile-page-menu" aria-label="个人与业务入口">
        <MobileNavLink to="/me/account">用户中心</MobileNavLink>
        {shortcuts.map((entry) => <MobileNavLink key={entry.key} to={`/${entry.key}`}>{entry.label}</MobileNavLink>)}
      </nav>
      <LogoutButton className="profile-page__logout" />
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
