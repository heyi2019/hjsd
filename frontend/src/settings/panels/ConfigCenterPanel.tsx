import { Card } from "antd";
import { useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { CONFIG_GROUP_LABEL, CONFIG_CENTER_GROUP_ORDER, SETTINGS_ITEMS } from "../configCatalog";
import { useSession } from "../../shared/state/session";
import { ErrorBanner, StatusTag } from "../../shared/ui";
import { MobileNavLink, MobilePageHeader } from "../../shared/ui/MobileNavigation";
import { AddDictionary, CustomDictionaryPanel, useConfigDictionaries } from "./ConfigCenterDictionaries";
import { PANEL_REGISTRY } from "./panelRegistry";
import "./ConfigCenterPanel.css";

function useConfigGroups() {
  const { can } = useSession();
  return CONFIG_CENTER_GROUP_ORDER.map((code) => ({
    code,
    label: CONFIG_GROUP_LABEL[code],
    items: SETTINGS_ITEMS.filter((item) => item.group === code && (!item.permission || can(item.permission))),
  })).filter((group) => group.items.length > 0);
}

export function ConfigCenterPanel() {
  const [selected, setSelected] = useState("order-types");
  const groups = useConfigGroups();
  const dictionaries = useConfigDictionaries();
  const dictionary = dictionaries.items.find((item) => selected === `custom-${item.field_id}`);
  return (
    <div className="ui-stack config-center">
      <ErrorBanner error={dictionaries.error} onRetry={() => void dictionaries.reload()} retrying={dictionaries.loading} />
      <nav className="config-center__nav" aria-label="配置中心导航">
        {groups.map((group) => (
          <div key={group.code} className="config-center__group">
            <div className="config-center__group-title">{group.label}</div>
            {group.items.map((item) => (
              <button key={item.key} type="button" data-testid={`center-nav-${item.key}`}
                className={"config-center__item" + (selected === item.key ? " config-center__item--active" : "")}
                onClick={() => setSelected(item.key)}>
                <span>{item.label}</span>
                {item.readOnly ? <StatusTag status="DISABLED" label="只读" /> : null}
              </button>
            ))}
            {group.code === "MASTER" && dictionaries.items.map((item) => (
              <button key={item.field_id} type="button" data-testid={`center-nav-custom-${item.field_id}`}
                className={"config-center__item" + (selected === `custom-${item.field_id}` ? " config-center__item--active" : "")}
                onClick={() => setSelected(`custom-${item.field_id}`)}>
                {item.label}
              </button>
            ))}
            {group.code === "MASTER" && <AddDictionary dictionaries={dictionaries} onCreated={setSelected} />}
          </div>
        ))}
      </nav>
      <section className="config-center__content" data-testid="center-content">
        <Card className="glass" title={dictionary?.label ?? SETTINGS_ITEMS.find((item) => item.key === selected)?.label ?? "配置"}>
          {dictionary
            ? <CustomDictionaryPanel dictionary={dictionary} dictionaries={dictionaries} onDeleted={() => setSelected("order-types")} />
            : PANEL_REGISTRY[selected]?.(setSelected)}
        </Card>
      </section>
    </div>
  );
}

const configPath = "/settings/config-center";
type ConfigGroup = ReturnType<typeof useConfigGroups>[number];
type GroupProps = { group: ConfigGroup; itemKey?: string };

function MobileGroupPage({ group, itemKey, dictionaries }: GroupProps & { dictionaries?: ReturnType<typeof useConfigDictionaries> }) {
  const navigate = useNavigate();
  const { state } = useLocation();
  const groupPath = `${configPath}/${group.code.toLowerCase()}`;
  const item = group.items.find((entry) => entry.key === itemKey);
  const custom = dictionaries?.items.find((entry) => itemKey === `custom-${entry.field_id}`);
  const errorBanner = dictionaries && <ErrorBanner error={dictionaries.error} onRetry={() => void dictionaries.reload()} retrying={dictionaries.loading} />;

  if (!itemKey) {
    return (
      <section className="ui-stack mobile-drilldown-page">
        <MobilePageHeader title={group.label} parent={configPath} parentLabel="配置中心" />
        {errorBanner}
        <nav className="mobile-page-menu" aria-label={group.label}>
          {group.items.map((entry) => (
            <MobileNavLink key={entry.key} to={`${groupPath}/${entry.key}`}>
              <span>{entry.label}{entry.readOnly && <StatusTag status="DISABLED" label="只读" />}</span>
            </MobileNavLink>
          ))}
          {dictionaries?.items.map((entry) => (
            <MobileNavLink key={entry.field_id} to={`${groupPath}/custom-${entry.field_id}`}>{entry.label}</MobileNavLink>
          ))}
        </nav>
        {dictionaries && <AddDictionary dictionaries={dictionaries}
          onCreated={(key) => navigate(`${groupPath}/${key}`, { state: { mobileParent: groupPath } })} />}
      </section>
    );
  }

  if (!item && !custom) {
    if (dictionaries && /^custom-\d+$/.test(itemKey) && (dictionaries.loading || dictionaries.error)) {
      return (
        <section className="ui-stack mobile-drilldown-page">
          <MobilePageHeader title="自定义字典" parent={groupPath} parentLabel={group.label} />
          {errorBanner}
          {dictionaries.loading && <div role="status">正在加载…</div>}
        </section>
      );
    }
    return <Navigate to={groupPath} replace />;
  }
  const selectItem = (key: string) => {
    const target = SETTINGS_ITEMS.find((entry) => entry.key === key);
    if (target) navigate(`${configPath}/${target.group.toLowerCase()}/${target.key}`);
  };
  return (
    <section className="ui-stack mobile-drilldown-page">
      <MobilePageHeader title={item?.label ?? custom!.label} parent={groupPath} parentLabel={group.label} />
      {errorBanner}
      <div className="config-center__content">
        {custom && dictionaries
          ? <CustomDictionaryPanel dictionary={custom} dictionaries={dictionaries} onDeleted={() => {
              if (state?.mobileParent === groupPath) navigate(-1);
              else navigate(groupPath, { replace: true });
            }} />
          : PANEL_REGISTRY[itemKey]?.(selectItem)}
      </div>
    </section>
  );
}

function MobileMasterGroup(props: GroupProps) {
  const dictionaries = useConfigDictionaries();
  return <MobileGroupPage {...props} dictionaries={dictionaries} />;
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
  return group.code === "MASTER"
    ? <MobileMasterGroup group={group} itemKey={itemKey} />
    : <MobileGroupPage group={group} itemKey={itemKey} />;
}
