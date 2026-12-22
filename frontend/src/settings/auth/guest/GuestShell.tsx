import { MemoryRouter, Navigate, useLocation } from "react-router-dom";
import { AppProviders } from "@/app/AppProviders";
import { AppShell } from "@/app/AppShell";
import { SessionContext } from "@/shared/state/session";
import { guestUser } from "@/shared/api/guest/references";

const permissions = new Set(guestUser.permissions);
const denied = async () => { throw new Error("游客体验不提供账号管理"); };
const team = { id: 1, name: "星海工作室 · 模拟" };
const session = {
  role: "guest", roleName: "体验访客", username: guestUser.username, displayName: guestUser.display_name,
  employeeCode: null, teamIds: [1], ownerScope: "SELF" as const, dataOwnerKey: "guest",
  teamScope: { userId: 1, selected: team, teams: [team] },
  authenticated: true, permissions, permissionsReady: true, can: (code: string) => permissions.has(code),
  sessionError: null, mustChangePassword: false, switchUser: () => {}, login: denied, changePassword: denied,
  changeUsername: denied, logout: async () => { window.location.reload(); },
};

function Routes() {
  const { pathname } = useLocation();
  if (!/^\/(workbench|operations|me|customers(?:\/(?:profiles|counterparties|leads)\/\d+)?|business(?:\/(?:collections|inventory(?:\/\d+\/\d+)?|ledger(?:\/\d+)?))?|funds(?:\/(?:overview|cashflows|studio-operations|deposits|reconciliations))?)\/?$/.test(pathname)) {
    return <Navigate to="/workbench" replace />;
  }
  return <AppShell />;
}

export default function GuestShell() {
  return <MemoryRouter initialEntries={["/workbench"]}><AppProviders>
    <SessionContext.Provider value={session}><Routes /></SessionContext.Provider>
  </AppProviders></MemoryRouter>;
}
