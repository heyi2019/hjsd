import { FormOutlined, AppstoreOutlined, SafetyCertificateOutlined, OrderedListOutlined, SettingOutlined } from "@ant-design/icons";
import { SearchField } from "@/shared/ui/filters/SearchInput";
import { StatusTag } from "@/shared/ui";
import { useSession } from "../../shared/state/session";
import { Suspense, useState } from "react";
import { PANEL_REGISTRY, settingsPanelPreload } from "../panels/panelRegistry";
import { filterConfigGroups, useConfigGroups } from "./useConfigGroups";
import "./ConfigCenterPanel.css";

const groupIcons = new Map([
  ["FIELD", FormOutlined], ["MASTER", AppstoreOutlined], ["BUSINESS", SafetyCertificateOutlined],
  ["SEQUENCE", OrderedListOutlined], ["PREFERENCES", SettingOutlined],
]);

export function ConfigCenterPanel() {
  const [selected, setSelected] = useState("order-types");
  const groups = useConfigGroups();
  const [query, setQuery] = useState("");
  const matches = filterConfigGroups(groups, query);
  const { dataOwnerKey } = useSession();
  const items = groups.flatMap(group => group.items);
  const current = items.find(item => item.key === selected);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const navigate = (key: string) => {
    const target = items.find(item => item.key === key);
    if (!target) return;
    const draft = target.draftGroup;
    if (draft) setDrafts(previous => ({ ...previous, [draft]: key }));
    else if (target.group !== "PREFERENCES") setDrafts({});
    setSelected(key);
  };
  return (
    <div className="ui-stack config-center">
      <nav className="config-center__nav" aria-label="配置中心导航">
        <div className="config-center__header">
          <h2 className="ui-card-heading">配置中心</h2>
          <SearchField aria-label="搜索配置" placeholder="搜索配置名称或用途"
            value={query} onChange={event => setQuery(event.target.value)} />
        </div>
        <div className="config-center__groups">
          {!matches.length && <span role="status">未找到匹配的配置</span>}
          {matches.map(group => {
            const Icon = groupIcons.get(group.code) ?? SettingOutlined;
            return <div key={group.code} className="config-center__group">
              <div className="config-center__group-title"><Icon aria-hidden />{group.label}</div>
              <div className="config-center__items">
                {group.items.map((item) => (
                  <button key={item.key} type="button" data-testid={`center-nav-${item.key}`}
                    className={"config-center__item" + (selected === item.key ? " config-center__item--active" : "")}
                    aria-pressed={selected === item.key} onMouseEnter={settingsPanelPreload(item.key)}
                    onFocus={settingsPanelPreload(item.key)} onPointerDown={settingsPanelPreload(item.key)} onClick={() => navigate(item.key)}>
                    <span>{item.navLabel ?? item.label}</span>
                    {item.readOnly ? <StatusTag status="DISABLED" label="只读" /> : null}
                  </button>
                ))}
              </div>
            </div>;
          })}
        </div>
      </nav>
      <section className="config-center__content" data-testid="center-content">
        <Suspense fallback={<div className="page-loading" role="status">正在打开…</div>}>
          {Object.entries(drafts).map(([draft, key]) => items.some(item => item.key === key) && (
            <div key={dataOwnerKey + draft} hidden={key !== selected}>
              {PANEL_REGISTRY[key]?.(navigate)}
            </div>
          ))}
          {current && !current.draftGroup && PANEL_REGISTRY[selected]?.(navigate)}
        </Suspense>
      </section>
    </div>
  );
}
