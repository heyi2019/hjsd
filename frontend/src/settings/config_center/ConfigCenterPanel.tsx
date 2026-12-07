import { Card } from "antd";
import { useState } from "react";
import { SETTINGS_ITEMS } from "../configCatalog";
import { StatusTag } from "../../shared/ui/index";
import { PANEL_REGISTRY } from "../panels/panelRegistry";
import { useConfigGroups } from "./useConfigGroups";
import "./ConfigCenterPanel.css";

export function ConfigCenterPanel() {
  const [selected, setSelected] = useState("order-types");
  const groups = useConfigGroups();
  return (
    <div className="ui-stack config-center">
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
          </div>
        ))}
      </nav>
      <section className="config-center__content" data-testid="center-content">
        <Card className="glass" title={<h2 className="ui-card-heading">{SETTINGS_ITEMS.find((item) => item.key === selected)?.label ?? "配置"}</h2>}>
          {PANEL_REGISTRY[selected]?.(setSelected)}
        </Card>
      </section>
    </div>
  );
}
