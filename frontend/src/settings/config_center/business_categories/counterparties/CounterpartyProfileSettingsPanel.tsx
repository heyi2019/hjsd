import { DictionaryGroup } from "../DictionaryGroup";

export function CounterpartyProfileSettingsPanel() {
  return <DictionaryGroup items={[
    { code: "SUPPLIER_SOURCE", tab: "供货方来源", title: "供货方来源分类", allowDisable: true },
    { code: "COUNTERPARTY_TYPE", title: "合作方类型", allowReorder: true, allowDisable: true, allowDefault: true },
  ]} />;
}
