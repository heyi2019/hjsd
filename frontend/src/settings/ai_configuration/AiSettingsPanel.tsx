import { ArtworkSettings } from "./ArtworkSettings";
import { useSession } from "@/shared/state/session";
import { Card, Tabs } from "antd";
import { WechatCollectorSessionSettings } from "../ai_acquisition/WechatCollectorSessionSettings";
import { WechatRecognitionSettings } from "../ai_acquisition/WechatRecognitionSettings";
import { WechatAutoAnalysisSettings } from "../ai_acquisition/WechatAutoAnalysisSettings";
import { WechatLeadRulesSettings } from "../ai_acquisition/WechatLeadRulesSettings";
import { WechatAiUsagePanel } from "../ai_acquisition/WechatAiUsagePanel";
import { OptionDictionarySection } from "../config_center/shared/OptionDictionarySection";
import { AiConfigurationPanel } from "./AiConfigurationPanel";
import { AiSearchConfigurationPanel } from "../ai_search_configuration/AiSearchConfigurationPanel";
import { AiFinderGlossaryPanel } from "../ai_finder_glossary/AiFinderGlossaryPanel";
import { AiFinderSamplesPanel } from "../ai_finder_glossary/AiFinderSamplesPanel";

export function AiSettingsPanel() {
  const { can } = useSession();
  return <Tabs destroyOnHidden items={[
    { key: "access", label: "AI 接入", children: <AiConfigurationPanel /> },
    ...(can("artwork.configure") || can("artwork.usage.read") ? [{ key: "artwork", label: "AI作图", children: <ArtworkSettings /> }] : []),
    { key: "acquisition", label: "AI 获客", children: <div className="ui-stack"><Card className="glass" title={<h3 className="ui-card-heading">AI 获客</h3>}><div className="ui-stack"><WechatCollectorSessionSettings /><WechatRecognitionSettings /><WechatAutoAnalysisSettings /><WechatLeadRulesSettings /></div></Card><OptionDictionarySection code="WECHAT_FOLLOWUP_STATUS" title="微信跟进状态" description="状态可停用，已有跟进记录保留当时名称。" allowDisable allowReorder allowDelete={false} /></div> },
    { key: "usage", label: "AI 用量", children: <Card className="glass"><WechatAiUsagePanel /></Card> },
    { key: "search", label: "AI 找号", children: <AiSearchConfigurationPanel /> },
    { key: "glossary", label: "模型训练", children: <div className="ui-stack"><AiFinderSamplesPanel /><AiFinderGlossaryPanel /></div> },
  ]} />;
}
