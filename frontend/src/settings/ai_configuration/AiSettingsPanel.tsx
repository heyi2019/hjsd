import { Tabs } from "antd";
import { AiConfigurationPanel } from "./AiConfigurationPanel";
import { AiSearchConfigurationPanel } from "../ai_search_configuration/AiSearchConfigurationPanel";

export function AiSettingsPanel() {
  return <Tabs destroyOnHidden items={[
    { key: "access", label: "AI 接入", children: <AiConfigurationPanel /> },
    { key: "search", label: "AI 找号", children: <AiSearchConfigurationPanel /> },
  ]} />;
}
