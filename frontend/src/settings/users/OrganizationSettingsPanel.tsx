import { useSession } from "@/shared/state/session";
import { Card, Tabs } from "antd";
import { TeamsPanel } from "./teams/TeamsPanel";
import { UsersPanel } from "./members/UsersPanel";

/** 组织设置按人员与团队分别管理。 */
export function OrganizationSettingsPanel() {
  const { can } = useSession();
  if (!can("team.create") && !can("team.status")) return <UsersPanel />;
  if (!["user.manage", "user.update", "user.reset-password", "user.status"].some(code => can(code))) return <TeamsPanel />;
  return (
    <Card className="glass organization-settings">
      <Tabs items={[
        { key: "users", label: "人员", children: <UsersPanel /> },
        { key: "teams", label: "团队", children: <TeamsPanel /> },
      ]} />
    </Card>
  );
}
