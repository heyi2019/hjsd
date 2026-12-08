import { Tabs } from "antd";
import { AiConfigurationPanel } from "./AiConfigurationPanel";
import { AiSearchConfigurationPanel } from "../ai_search_configuration/AiSearchConfigurationPanel";
import { AiFinderGlossaryPanel } from "../ai_finder_glossary/AiFinderGlossaryPanel";
import { AiFinderSamplesPanel } from "../ai_finder_glossary/AiFinderSamplesPanel";

export function AiSettingsPanel() {
  return <Tabs destroyOnHidden items={[
    { key: "access", label: "AI 接入", children: <AiConfigurationPanel /> },
    { key: "search", label: "AI 找号", children: <AiSearchConfigurationPanel /> },
    { key: "glossary", label: "模型训练", children: <div className="ui-stack"><AiFinderSamplesPanel /><AiFinderGlossaryPanel /></div> },
  ]} />;
}
