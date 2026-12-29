import { DictionaryGroup } from "./DictionaryGroup";

export function StudioItemsPanel() {
  return <DictionaryGroup items={[
    { code: "STUDIO_EXPENSE_ITEM", tab: "支出", title: "支出科目", allowDisable: true, allowDefault: true },
    { code: "STUDIO_INCOME_ITEM", tab: "收入", title: "收入科目", allowDisable: true, allowDefault: true },
  ]} />;
}
