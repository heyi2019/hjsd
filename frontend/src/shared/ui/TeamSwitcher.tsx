import "./TeamSwitcher.css";
import { App, Button, Dropdown, Space, Typography } from "antd";
import { DownOutlined, ShopOutlined } from "@ant-design/icons";
import { enterTeam } from "../api/teamSelection";
import { useSession } from "../state/session";

export function TeamSwitcher({ mobile = false }: { mobile?: boolean }) {
  const { teamScope } = useSession();
  const { modal } = App.useApp();
  if (!teamScope || teamScope.teams.length < 2) return null;
  const { userId, teams, selected } = teamScope;
  if (!selected) return null;
  return <Dropdown trigger={["click"]} menu={{
    selectable: true, selectedKeys: [String(selected.id)],
    items: teams.map(team => ({ key: String(team.id), label: <Typography.Text ellipsis={{ tooltip: team.name }}
      className="team-switcher__option">{team.name}</Typography.Text> })),
    onClick: ({ key }) => {
      const next = teams.find(team => String(team.id) === key);
      if (!next || next.id === selected.id) return;
      modal.confirm({
        title: "切换到「" + next.name + "」？",
        content: "切换后将返回工作台，未保存的内容会丢失。", okText: "确认切换", cancelText: "取消",
        onOk: () => enterTeam(userId, next),
      });
    },
  }}>
    <Button block={mobile} className={mobile ? undefined : "topbar-action"} aria-label={"切换工作室，当前" + selected.name}>
      <Space size="small"><ShopOutlined /><Typography.Text ellipsis className="team-switcher__name">
        {selected.name}</Typography.Text><DownOutlined /></Space>
    </Button>
  </Dropdown>;
}
