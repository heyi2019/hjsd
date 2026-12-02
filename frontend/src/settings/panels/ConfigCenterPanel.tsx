import { Card } from "antd";
import { useState } from "react";
import { SETTINGS_ITEMS } from "../configCatalog";
import { ErrorBanner, StatusTag } from "../../shared/ui";
import { AddDictionary, CustomDictionaryPanel, useConfigDictionaries } from "./ConfigCenterDictionaries";
import { PANEL_REGISTRY } from "./panelRegistry";
import { useConfigGroups } from "./useConfigGroups";
import "./ConfigCenterPanel.css";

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
