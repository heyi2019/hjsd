import { Tabs } from "antd";
import { OptionDictionarySection } from "../../shared/OptionDictionarySection";

export function CounterpartyProfileSettingsPanel() {
  return (
    <Tabs className="dictionary-tabs" destroyOnHidden items={[
      {
        key: "supplier-source", label: "供货方来源",
        children: <OptionDictionarySection code="SUPPLIER_SOURCE" title="供货方来源分类" allowDisable />,
      },
      {
        key: "counterparty-type", label: "合作方类型",
        children: <OptionDictionarySection code="COUNTERPARTY_TYPE" title="合作方类型" renameOnly allowReorder allowDisable allowDefault />,
      },
    ]} />
  );
}
