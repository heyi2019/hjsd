import { HelpHint } from "@/shared/ui";
import { DictionaryGroup } from "../DictionaryGroup";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";


const dictionaries = [
  { code: "INTERMEDIARY_PLATFORM", title: "经手平台" },
  { code: "INTERMEDIARY_TYPE", title: "中介类型" },
  { code: "COMPENSATION_TYPE", title: "包赔类型" },
];

export function IntermediaryPlatformSettingsPanel() {
  const mobile = useH5Viewport();
  return <>
    {mobile && <h2 className="ui-card-heading" aria-label="中介业务"><HelpHint label="中介业务" text="中介业务">维护经手平台、中介类型和包赔类型，修改后同步到相关建单表单。</HelpHint></h2>}
    <DictionaryGroup stacked={mobile} items={dictionaries.map(item => ({ ...item, allowDisable: true, allowDefault: true }))} />
  </>;
}
