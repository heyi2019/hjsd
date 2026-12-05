import { Tabs, Typography } from "antd";
import { useMobileViewport } from "@h5/shared/hooks/useMobileViewport";
import { OptionDictionarySection } from "../../shared/OptionDictionarySection";

const dictionaries = [
  { code: "INTERMEDIARY_PLATFORM", title: "经手平台", description: "维护回收、提号等业务使用的经手平台。" },
  { code: "INTERMEDIARY_TYPE", title: "中介类型", description: "维护中介费的业务类型选项。" },
  { code: "COMPENSATION_TYPE", title: "包赔类型", description: "维护包赔相关的保障类型选项。" },
];

export function IntermediaryPlatformSettingsPanel() {
  const mobile = useMobileViewport();
  if (mobile) return <>
    <Typography.Paragraph type="secondary">统一维护资金明细相关业务字典；修改后会同步到回收、提号等建单表单。</Typography.Paragraph>
    <div className="ui-stack">
      {dictionaries.map((item) => <OptionDictionarySection key={item.code} {...item} allowDisable allowDefault />)}
    </div>
  </>;
  return <Tabs className="dictionary-tabs" destroyOnHidden items={dictionaries.map((item) => ({
    key: item.code,
    label: item.title,
    children: <OptionDictionarySection {...item} allowDisable allowDefault />,
  }))} />;
}
