import { Tabs } from "antd";
import { OptionDictionarySection } from "./OptionDictionarySection";

export function CounterpartyProfileSettingsPanel() {
  return (
    <Tabs destroyOnHidden items={[
      {
        key: "supplier-source", label: "供货方来源",
        children: <OptionDictionarySection code="SUPPLIER_SOURCE" title="供货方来源主数据" />,
      },
      {
        key: "counterparty-type", label: "合作方类型",
        children: <OptionDictionarySection code="COUNTERPARTY_TYPE" title="合作方类型" renameOnly />,
      },
    ]} />
  );
}
