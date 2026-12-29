import { HelpHint } from "@/shared/ui";
import { Tabs } from "antd";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { OptionDictionarySection } from "@/settings/shared/OptionDictionarySection";

const dictionaries = [
  { code: "INTERMEDIARY_PLATFORM", title: "经手平台" },
  { code: "INTERMEDIARY_TYPE", title: "中介类型" },
  { code: "COMPENSATION_TYPE", title: "包赔类型" },
];

export function IntermediaryPlatformSettingsPanel() {
  const mobile = useH5Viewport();
  if (mobile) return <>
    <h2 className="ui-card-heading" aria-label="中介业务"><HelpHint label="中介业务" text="中介业务">统一维护资金明细相关业务字典；修改后会同步到回收、提号等建单表单。</HelpHint></h2>
    <div className="ui-stack intermediary-dictionaries">
      {dictionaries.map((item) => <OptionDictionarySection key={item.code} {...item} allowDisable allowDefault />)}
    </div>
  </>;
  return <Tabs className="dictionary-tabs" destroyOnHidden items={dictionaries.map((item) => ({
    key: item.code,
    label: item.title,
    children: <OptionDictionarySection titleInTab {...item} allowDisable allowDefault />,
  }))} />;
}
