import { Space } from "antd";
import { TeamsPanel } from "./TeamsPanel";
import { UsersPanel } from "./UsersPanel";

/** 组织设置唯一入口：人员权限与团队属于同一组织边界，按上下两个区块统一呈现。 */
export function OrganizationSettingsPanel() {
  return (
    <Space direction="vertical" size={16} className="ui-control-full">
      <h2 className="ui-card-heading">人员与团队</h2>
      <UsersPanel />
      <TeamsPanel />
    </Space>
  );
}
