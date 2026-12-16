import { Card, Tabs } from "antd";
import { TeamsPanel } from "./TeamsPanel";
import { UsersPanel } from "./UsersPanel";

/** 组织设置按人员与团队分别管理。 */
export function OrganizationSettingsPanel() {
  return (
    <Card className="glass organization-settings">
      <Tabs items={[
        { key: "users", label: "人员", children: <UsersPanel /> },
        { key: "teams", label: "团队", children: <TeamsPanel /> },
      ]} />
    </Card>
  );
}
