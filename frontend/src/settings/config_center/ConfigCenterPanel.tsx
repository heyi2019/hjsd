import { PageLoading } from "@/shared/ui/PageLoading";
import { RetainedPanel } from "@/shared/ui/RetainedPanel";
import { FormOutlined, AppstoreOutlined, SafetyCertificateOutlined, OrderedListOutlined, SettingOutlined } from "@ant-design/icons";
import { ConfigSearch, ConfigHighlight, ConfigLabel } from "./ConfigSearch";
import { ConfigDraftGuard } from "./ConfigDraftGuard";
import { StatusTag } from "@/shared/ui";
import { useSession } from "../../shared/state/session";
import { Suspense, useEffect, useState } from "react";
import { PANEL_REGISTRY, settingsPanelPreload } from "../panels/panelRegistry";
import { filterConfigGroups, findConfigItem, selectedConfigItem, useConfigGroups, type ConfigGroup } from "./useConfigGroups";
import "./ConfigCenterPanel.css";

const groupIcons = new Map([
  ["FIELD", FormOutlined], ["MASTER", AppstoreOutlined], ["BUSINESS", SafetyCertificateOutlined],
  ["SEQUENCE", OrderedListOutlined], ["PREFERENCES", SettingOutlined],
]);

export function ConfigCenterPanel({ visible = true }: { visible?: boolean } = {}) {
  const { dataOwnerKey } = useSession();
  return <ConfigWorkspace key={dataOwnerKey} visible={visible} />;
}

function ConfigNavigation({ groups, selected, navigate }: {
  groups: ConfigGroup[]; selected?: string; navigate: (key: string) => void;
}) {
  const [query, setQuery] = useState("");
  const matches = filterConfigGroups(groups, query);
  return (
    <nav className="config-center__nav" aria-label="配置中心导航">
        <div className="config-center__header">
          <h2 className="ui-card-heading">配置中心</h2>
          <ConfigSearch query={query} change={setQuery} matches={matches} />
        </div>
        <div className="config-center__groups">
          {matches.map(group => {
            const Icon = groupIcons.get(group.code) ?? SettingOutlined;
            return <div key={group.code} className="config-center__group">
              <div className="config-center__group-title"><Icon aria-hidden /><span><ConfigHighlight text={group.label} query={query} /></span><small aria-hidden="true">{group.items.length}</small></div>
              <div className="config-center__items">
                {group.items.map((item) => (
                  <button key={item.key} type="button" data-testid={`center-nav-${item.key}`}
                    className={"config-center__item" + (selected === item.key ? " config-center__item--active" : "")}
                    aria-label={item.navLabel ?? item.label} aria-pressed={selected === item.key} onMouseEnter={settingsPanelPreload(item.key)}
                    onFocus={settingsPanelPreload(item.key)} onPointerDown={settingsPanelPreload(item.key)} onClick={() => navigate(item.key)}>
                    <ConfigLabel item={item} query={query} />
                    {item.readOnly ? <StatusTag status="DISABLED" label="只读" /> : null}
                  </button>
                ))}
              </div>
            </div>;
          })}
        </div>
      </nav>
  );
}

function ConfigWorkspace({ visible }: { visible: boolean }) {
  const groups = useConfigGroups();
  const [requested, setRequested] = useState("order-types");
  const current = selectedConfigItem(groups, requested);
  const selected = current?.key;
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!visible) setDrafts(previous => Object.keys(previous).length ? {} : previous);
    else if (selected && selected !== requested) setRequested(selected);
  }, [visible, selected, requested]);
  const navigate = (key: string) => {
    const target = findConfigItem(groups, key);
    if (!target || selected === key) return;
    const group = target.draftGroup;
    if (group) setDrafts(previous => ({ ...previous, [group]: key }));
    setRequested(key);
  };
  // 离开后重新进入时，当前项可能属于草稿组，首帧也必须挂载。
  const mounted = current?.draftGroup ? { ...drafts, [current.draftGroup]: current.key } : drafts;
  return (
    <div className="ui-stack config-center">
      <RetainedPanel viewOnly active={visible}>
        <ConfigNavigation groups={groups} selected={selected} navigate={navigate} />
      </RetainedPanel>
      <section className="config-center__content" data-testid="center-content">
        {visible && <ConfigDraftGuard>
          {!current && <span role="status">暂无可访问的配置</span>}
          {Object.entries(mounted).map(([draft, key]) => findConfigItem(groups, key) && (
            <div key={draft} hidden={key !== selected}>
              <Suspense fallback={<PageLoading />}>{PANEL_REGISTRY[key]?.(navigate)}</Suspense>
            </div>
          ))}
          {current && !current.draftGroup && <Suspense fallback={<PageLoading />}>
            {PANEL_REGISTRY[current.key]?.(navigate)}
          </Suspense>}
        </ConfigDraftGuard>}
      </section>
    </div>
  );
}
