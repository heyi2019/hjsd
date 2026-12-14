import { SearchOutlined } from "@ant-design/icons";
import { Input } from "antd";
import { useState } from "react";
import { StatusTag } from "@/shared/ui";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { H5NavLink, H5PageHeader } from "@h5/shared/ui/H5Navigation";
import { SETTINGS_ITEMS } from "@/settings/configCatalog";
import { PANEL_REGISTRY } from "@/settings/panels/panelRegistry";
import { filterConfigGroups, useConfigGroups } from "@/settings/config_center/useConfigGroups";
import { H5SettingsMenuLabel } from "../H5SettingsMenuLabel";
import "@/settings/config_center/ConfigCenterPanel.css";

const configPath = "/settings/config-center";
type ConfigGroup = ReturnType<typeof useConfigGroups>[number];
type GroupProps = { group: ConfigGroup; itemKey?: string };

function H5GroupPage({ group, itemKey }: GroupProps) {
  const navigate = useNavigate();
  const groupPath = `${configPath}/${group.code.toLowerCase()}`;
  const item = group.items.find((entry) => entry.key === itemKey);
  if (!itemKey) {
    return (
      <section className="ui-stack h5-drilldown-page">
        <H5PageHeader title={group.label} parent={configPath} parentLabel="配置中心" />
        <nav className="h5-page-menu" aria-label={group.label}>
          {group.items.map((entry) => (
            <H5NavLink key={entry.key} to={`${groupPath}/${entry.key}`}>
              <H5SettingsMenuLabel code={entry.key}>
                {entry.navLabel ?? entry.label}{entry.readOnly && <StatusTag status="DISABLED" label="只读" />}
              </H5SettingsMenuLabel>
            </H5NavLink>
          ))}
        </nav>
      </section>
    );
  }

  if (!item) return <Navigate to={groupPath} replace />;
  const selectItem = (key: string) => {
    const target = SETTINGS_ITEMS.find((entry) => entry.key === key);
    if (target) navigate(`${configPath}/${target.group.toLowerCase()}/${target.key}`);
  };
  return (
    <section className="ui-stack h5-drilldown-page">
      <H5PageHeader title={item.navLabel ?? item.label} parent={groupPath} parentLabel={group.label} />
      <div className="config-center__content" data-group={group.code}>
        {PANEL_REGISTRY[itemKey]?.(selectItem)}
      </div>
    </section>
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
      <section className="ui-stack h5-drilldown-page">
        <H5PageHeader title="配置中心" parent="/settings" parentLabel="设置" />
        <Input allowClear prefix={<SearchOutlined aria-hidden />} aria-label="搜索配置" placeholder="搜索配置名称或用途" value={query} onChange={event => setQuery(event.target.value)} />
        {!matches.length && <span role="status">未找到匹配的配置</span>}
        <nav className="h5-page-menu" aria-label="配置分组">
          {query.trim() ? matches.flatMap(group => group.items.map(item => (
            <H5NavLink key={item.key} to={`${configPath}/${group.code.toLowerCase()}/${item.key}`}>
              <H5SettingsMenuLabel code={item.key}>{item.navLabel ?? item.label}</H5SettingsMenuLabel>
            </H5NavLink>
          ))) : groups.map((group) => (
            <H5NavLink key={group.code} to={`${configPath}/${group.code.toLowerCase()}`}>
              <H5SettingsMenuLabel code={group.code}>{group.label}</H5SettingsMenuLabel>
            </H5NavLink>
          ))}
        </nav>
      </section>
    );
  }
  const group = groups.find((entry) => entry.code.toLowerCase() === slug);
  if (!group) return <Navigate to={configPath} replace />;
  if (extra) return <Navigate to={`${configPath}/${slug}`} replace />;
  return <H5GroupPage group={group} itemKey={itemKey} />;
}
