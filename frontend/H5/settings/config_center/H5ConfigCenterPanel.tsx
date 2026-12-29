import { PageLoading } from "@/shared/ui/PageLoading";
import { readH5Parent } from "@h5/shared/ui/h5NavigationState";
import { ConfigSearch, ConfigLabel } from "@/settings/config_center/ConfigSearch";
import { ConfigDraftGuard } from "@/settings/config_center/ConfigDraftGuard";
import { useConfigReturn } from "./useConfigReturn";
import { useSession } from "@/shared/state/session";
import { Suspense, useState } from "react";
import { StatusTag } from "@/shared/ui";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { H5DrilldownPage } from "@h5/shared/ui/H5Navigation";
import { PANEL_REGISTRY, settingsPanelPreload } from "@/settings/panels/panelRegistry";
import { filterConfigGroups, useConfigGroups, findConfigItem, type ConfigGroup } from "@/settings/config_center/useConfigGroups";
import { H5Menu, H5NavLink } from "@h5/shared/ui/H5Menu";
import { H5SettingsIcon } from "../shared/H5SettingsIcon";
import { H5SettingsIllustration } from "../shared/H5SettingsIllustration";
import "@/settings/config_center/ConfigCenterPanel.css";
import "./H5ConfigCenterPanel.css";

const configPath = "/settings/config-center";
type GroupProps = { groups: ConfigGroup[]; group: ConfigGroup; itemKey?: string };

function H5GroupPage({ groups, group, itemKey }: GroupProps) {
  const navigate = useNavigate();
  const source = readH5Parent(useLocation().state);
  const groupPath = `${configPath}/${group.code.toLowerCase()}`;
  const item = group.items.find((entry) => entry.key === itemKey);
  if (!itemKey) {
    return (
      <H5DrilldownPage title={group.label} parent={configPath} parentLabel="配置中心">
        <H5Menu label={group.label}>
          {group.items.map((entry) => (
            <H5NavLink key={entry.key} code={entry.key} preload={settingsPanelPreload(entry.key)} to={`${groupPath}/${entry.key}`}>
              {entry.navLabel ?? entry.label}{entry.readOnly && <StatusTag status="DISABLED" label="只读" />}
            </H5NavLink>
          ))}
        </H5Menu>
      </H5DrilldownPage>
    );
  }

  if (!item) return <Navigate to={groupPath} replace />;
  // 搜索结果从配置中心直达项目。按实际来路返回，外部直链仍以上级分组为退路。
  const fromSearch = source === configPath || source === configPath + "/";
  const selectItem = (key: string) => {
    const target = findConfigItem(groups, key);
    if (target && target.key !== itemKey) navigate(`${configPath}/${target.group.toLowerCase()}/${target.key}`);
  };
  return (
    <H5DrilldownPage title={item.navLabel ?? item.label}
      parent={fromSearch ? source : groupPath} parentLabel={fromSearch ? "配置中心" : group.label}>
      <div className="config-center__content" data-group={group.code}>
        <ConfigDraftGuard><Suspense fallback={<PageLoading />}>
          {PANEL_REGISTRY[itemKey]?.(selectItem)}
        </Suspense></ConfigDraftGuard>
      </div>
    </H5DrilldownPage>
  );
}

export function H5ConfigCenterPanel() {
  const { dataOwnerKey } = useSession();
  return <ConfigWorkspace key={dataOwnerKey} />;
}

function ConfigWorkspace() {
  const groups = useConfigGroups();
  const [query, setQuery] = useState("");
  const matches = filterConfigGroups(groups, query);
  const { "*": tail } = useParams();
  const [slug, itemKey, extra] = (tail ?? "").split("/").filter(Boolean);
  useConfigReturn(!itemKey);
  if (slug === "business" && itemKey === "business-reminders" && !extra) {
    return <Navigate to={configPath + "/preferences/business-reminders"} replace />;
  }
  if (!slug) {
    return (
      <H5DrilldownPage className="ui-stack h5-config-index" title="配置中心" parent="/settings" parentLabel="设置">
        <ConfigSearch query={query} change={setQuery} matches={matches} prefix={<H5SettingsIcon name="search" size={17} />} />
        <H5Menu label="配置分组">
          {query.trim() ? matches.flatMap(group => group.items.map(item => (
            <H5NavLink key={item.key} code={item.key} preload={settingsPanelPreload(item.key)} to={`${configPath}/${group.code.toLowerCase()}/${item.key}`}>
              <ConfigLabel item={item} query={query} group={group.label} />
            </H5NavLink>
          ))) : groups.map((group) => (
            <H5NavLink key={group.code} code={group.code} to={`${configPath}/${group.code.toLowerCase()}`}
              arrow={<H5SettingsIcon name="right" className="h5-menu-arrow" />}
              icon={<span className="h5-config-icon" data-group={group.code}><H5SettingsIllustration code={group.code} /></span>}>
              <span className="h5-config-title">{group.label}<small aria-hidden="true">{group.items.length} 项</small></span>
              <span aria-hidden="true" className="h5-config-hint">
                {group.items.slice(0, 3).map(item => item.navLabel ?? item.label).join("、")}
              </span>
            </H5NavLink>
          ))}
        </H5Menu>
      </H5DrilldownPage>
    );
  }
  const group = groups.find((entry) => entry.code.toLowerCase() === slug);
  if (!group) return <Navigate to={configPath} replace />;
  if (extra) return <Navigate to={`${configPath}/${slug}`} replace />;
  return <H5GroupPage groups={groups} group={group} itemKey={itemKey} />;
}
