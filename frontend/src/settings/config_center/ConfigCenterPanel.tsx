import { useState } from "react";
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
        {PANEL_REGISTRY[selected]?.(setSelected)}
      </section>
    </div>
  );
}
