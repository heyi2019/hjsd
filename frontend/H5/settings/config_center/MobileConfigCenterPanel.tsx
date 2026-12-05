import { Navigate, useNavigate, useParams } from "react-router-dom";
import { StatusTag } from "@/shared/ui/index";
import { MobileNavLink, MobilePageHeader } from "@h5/shared/ui/MobileNavigation";
import { SETTINGS_ITEMS } from "@/settings/configCatalog";
import { PANEL_REGISTRY } from "@/settings/panels/panelRegistry";
import { useConfigGroups } from "@/settings/config_center/useConfigGroups";
import "@/settings/config_center/ConfigCenterPanel.css";

const configPath = "/settings/config-center";
type ConfigGroup = ReturnType<typeof useConfigGroups>[number];
type GroupProps = { group: ConfigGroup; itemKey?: string };

function MobileGroupPage({ group, itemKey }: GroupProps) {
  const navigate = useNavigate();
  const groupPath = `${configPath}/${group.code.toLowerCase()}`;
  const item = group.items.find((entry) => entry.key === itemKey);
  if (!itemKey) {
    return (
      <section className="ui-stack mobile-drilldown-page">
        <MobilePageHeader title={group.label} parent={configPath} parentLabel="配置中心" />
        <nav className="mobile-page-menu" aria-label={group.label}>
          {group.items.map((entry) => (
            <MobileNavLink key={entry.key} to={`${groupPath}/${entry.key}`}>
              <span>{entry.label}{entry.readOnly && <StatusTag status="DISABLED" label="只读" />}</span>
            </MobileNavLink>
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
    <section className="ui-stack mobile-drilldown-page">
      <MobilePageHeader title={item.label} parent={groupPath} parentLabel={group.label} />
      <div className="config-center__content">
        {PANEL_REGISTRY[itemKey]?.(selectItem)}
      </div>
    </section>
  );
}

export function MobileConfigCenterPanel() {
  const groups = useConfigGroups();
  const { "*": tail } = useParams();
  const [slug, itemKey, extra] = (tail ?? "").split("/").filter(Boolean);
  if (!slug) {
    return (
      <section className="ui-stack mobile-drilldown-page">
        <MobilePageHeader title="配置中心" parent="/settings" parentLabel="设置" />
        <nav className="mobile-page-menu" aria-label="配置分组">
          {groups.map((group) => (
            <MobileNavLink key={group.code} to={`${configPath}/${group.code.toLowerCase()}`}>{group.label}</MobileNavLink>
          ))}
        </nav>
      </section>
    );
  }
  const group = groups.find((entry) => entry.code.toLowerCase() === slug);
  if (!group) return <Navigate to={configPath} replace />;
  if (extra) return <Navigate to={`${configPath}/${slug}`} replace />;
  return <MobileGroupPage group={group} itemKey={itemKey} />;
}
