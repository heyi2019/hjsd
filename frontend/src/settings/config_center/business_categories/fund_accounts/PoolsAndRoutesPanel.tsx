import { Tabs } from "antd";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import { OptionDictionarySection } from "../../shared/OptionDictionarySection";
import { PoolsPanel } from "./PoolsPanel";

export function PoolsAndRoutesPanel() {
  const mobile = useMobileViewport();
  const types = <OptionDictionarySection code="POOL_TYPE" title="资金账户类型" columnTitle="名称" allowDisable allowDefault />;
  if (mobile) return <div className="ui-stack"><PoolsPanel />{types}</div>;
  return <Tabs className="dictionary-tabs" destroyOnHidden items={[
    { key: "accounts", label: "资金账户", children: <PoolsPanel /> },
    { key: "types", label: "账户类型", children: types },
  ]} />;
}
