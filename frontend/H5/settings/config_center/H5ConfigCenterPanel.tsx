import { SearchOutlined } from "@ant-design/icons";
import { Input } from "antd";
import { useState } from "react";
import { StatusTag } from "@/shared/ui";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { H5DrilldownPage } from "@h5/shared/ui/H5Navigation";
import { SETTINGS_ITEMS } from "@/settings/configCatalog";
import { PANEL_REGISTRY } from "@/settings/panels/panelRegistry";
import { filterConfigGroups, useConfigGroups } from "@/settings/config_center/useConfigGroups";
import { H5SettingsLink } from "../H5SettingsLink";
import "@/settings/config_center/ConfigCenterPanel.css";

const configPath = "/settings/config-center";
type ConfigGroup = ReturnType<typeof useConfigGroups>[number];
type GroupProps = { group: ConfigGroup; itemKey?: string };

function H5GroupPage({ group, itemKey }: GroupProps) {
  const navigate = useNavigate();
  const source = useLocation().state?.h5Parent;
  const groupPath = `${configPath}/${group.code.toLowerCase()}`;
  const item = group.items.find((entry) => entry.key === itemKey);
  if (!itemKey) {
    return (
      <H5DrilldownPage title={group.label} parent={configPath} parentLabel="配置中心">
        <nav className="h5-page-menu" aria-label={group.label}>
          {group.items.map((entry) => (
            <H5SettingsLink key={entry.key} code={entry.key} to={`${groupPath}/${entry.key}`}>
              {entry.navLabel ?? entry.label}{entry.readOnly && <StatusTag status="DISABLED" label="只读" />}
            </H5SettingsLink>
          ))}
        </nav>
      </H5DrilldownPage>
    );
  }

  if (!item) return <Navigate to={groupPath} replace />;
  // 搜索结果从配置中心直达项目。按实际来路返回，外部直链仍以上级分组为退路。
  const fromSearch = source === configPath || source === configPath + "/";
  const selectItem = (key: string) => {
    const target = SETTINGS_ITEMS.find((entry) => entry.key === key);
    if (target) navigate(`${configPath}/${target.group.toLowerCase()}/${target.key}`);
  };
  return (
    <H5DrilldownPage title={item.navLabel ?? item.label}
      parent={fromSearch ? source : groupPath} parentLabel={fromSearch ? "配置中心" : group.label}>
      <div className="config-center__content" data-group={group.code}>
        {PANEL_REGISTRY[itemKey]?.(selectItem)}
      </div>
    </H5DrilldownPage>
  );
}

export function H5ConfigCenterPanel() {
  const groups = useConfigGroups();
  const [query, setQuery] = useState("");
  const matches = filterConfigGroups(groups, query);
  const { "*": tail } = useParams();
  const [slug, itemKey, extra] = (tail ?? "").split("/").filter(Boolean);
  if (slug === "business" && itemKey === "business-reminders" && !extra) {
    return <Navigate to={configPath + "/preferences/business-reminders"} replace />;
  }
  if (!slug) {
    return (
      <H5DrilldownPage title="配置中心" parent="/settings" parentLabel="设置">
        <Input allowClear prefix={<SearchOutlined aria-hidden />} aria-label="搜索配置" placeholder="搜索配置名称或用途" value={query} onChange={event => setQuery(event.target.value)} />
        {!matches.length && <span role="status">未找到匹配的配置</span>}
        <nav className="h5-page-menu" aria-label="配置分组">
          {query.trim() ? matches.flatMap(group => group.items.map(item => (
            <H5SettingsLink key={item.key} code={item.key} to={`${configPath}/${group.code.toLowerCase()}/${item.key}`}>{item.navLabel ?? item.label}</H5SettingsLink>
          ))) : groups.map((group) => (
            <H5SettingsLink key={group.code} code={group.code} to={`${configPath}/${group.code.toLowerCase()}`}>{group.label}</H5SettingsLink>
          ))}
        </nav>
      </H5DrilldownPage>
    );
  }
  const group = groups.find((entry) => entry.code.toLowerCase() === slug);
  if (!group) return <Navigate to={configPath} replace />;
  if (extra) return <Navigate to={`${configPath}/${slug}`} replace />;
  return <H5GroupPage group={group} itemKey={itemKey} />;
}
