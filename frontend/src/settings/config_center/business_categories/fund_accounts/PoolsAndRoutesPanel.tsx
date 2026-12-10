import { Tabs } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { OptionDictionarySection } from "../../shared/OptionDictionarySection";
import { PoolsPanel } from "./PoolsPanel";

export function PoolsAndRoutesPanel() {
  const mobile = useH5Viewport();
  const types = <OptionDictionarySection code="POOL_TYPE" title="资金账户类型" allowDisable allowDefault />;
  if (mobile) return <div className="ui-stack"><PoolsPanel />{types}</div>;
  return <Tabs className="dictionary-tabs" destroyOnHidden items={[
    { key: "accounts", label: "资金账户", children: <PoolsPanel /> },
    { key: "types", label: "账户类型", children: types },
  ]} />;
}
