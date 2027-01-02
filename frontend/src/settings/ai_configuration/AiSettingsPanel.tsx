import { AiDraftGuard } from "./AiDraftGuard";
import { useState } from "react";
import { TrainingTabs } from "../ai_training/TrainingTabs";
import { AiModelSelection } from "./AiModelSelection";
import { ArtworkUsage } from "./artwork/ArtworkUsage";
import { ArtworkSettings } from "./artwork/ArtworkSettings";
import { useSession } from "@/shared/state/session";
import { Card, Tabs } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { WechatCollectorSessionSettings } from "../ai_acquisition/WechatCollectorSessionSettings";
import { WechatRecognitionSettings } from "../ai_acquisition/WechatRecognitionSettings";
import { WechatAutoAnalysisSettings } from "../ai_acquisition/WechatAutoAnalysisSettings";
import { WechatLeadRulesSettings } from "../ai_acquisition/WechatLeadRulesSettings";
import { WechatAiUsagePanel } from "../ai_acquisition/WechatAiUsagePanel";
import { OptionDictionarySection } from "@/settings/shared/OptionDictionarySection";
import { AiConfigurationPanel } from "./AiConfigurationPanel";
import { AiSearchConfigurationPanel } from "../ai_search_configuration/AiSearchConfigurationPanel";
import "../ai_acquisition/WechatAcquisitionSettings.css";
import "./AiSettingsPanel.css";

function AiAccess() {
  const { can } = useSession();
  const [version, setVersion] = useState(0);
  const [deepseekModel, setDeepseekModel] = useState<string>();
  const refresh = () => setVersion(value => value + 1);
  return <div className="ui-stack ai-access-settings">
    {can("artwork.configure") && <AiModelSelection version={version} />}
    <Card className="glass settings-record-card ui-list-card--summary" title="模型管理">
      <div className="ui-stack">
        {can("option-set.ai") && <AiConfigurationPanel onSaved={model => { setDeepseekModel(model); refresh(); }} />}
        {can("artwork.configure") && <ArtworkSettings deepseekModel={deepseekModel} onChanged={refresh} />}
      </div>
    </Card>
  </div>;
}

export function AiSettingsPanel() {
  const { can, dataOwnerKey } = useSession();
  const manage = can("option-set.ai");
  const visible = (key: string) => (manage && (key !== "usage" || can("wechat.read")))
    || (key === "access" && can("artwork.configure"))
    || (key === "usage" && can("artwork.usage.read"));
  return <AiDraftGuard key={dataOwnerKey}><Tabs className="ai-settings-tabs" destroyOnHidden items={[
    { key: "access", label: "AI 接入", children: <AiAccess key={dataOwnerKey} /> },
    { key: "acquisition", label: "AI 获客", children: <div className="ui-stack ai-acquisition-panels">
      <Card className="glass settings-record-card ui-list-card--summary" title={<h3 className="ui-card-heading">AI 获客</h3>}>
        <div className="ui-stack ai-acquisition-settings">
          <h4 className="ai-group-title">采集与识别</h4>
          <WechatCollectorSessionSettings />
          <WechatRecognitionSettings />
          <h4 className="ai-group-title">分析与分类</h4>
          <WechatAutoAnalysisSettings />
          <WechatLeadRulesSettings />
        </div>
      </Card>
      <OptionDictionarySection code="WECHAT_FOLLOWUP_STATUS" title="微信跟进状态" description="状态可停用，已有跟进记录保留当时名称。" allowDisable allowReorder allowDelete={false} />
    </div> },
    { key: "search", label: "AI 找号", children: <AiSearchConfigurationPanel /> },
    { key: "training", label: "专项训练", children: <TrainingTabs /> },
    { key: "usage", label: "AI 用量", children: <div className="ui-stack ai-usage-panels" key={dataOwnerKey}>
      {manage && can("wechat.read") && <Card className="glass settings-record-card"><WechatAiUsagePanel /></Card>}
      {can("artwork.usage.read") && <ListCard className="settings-record-card" title="AI 作图与描述用量"><ArtworkUsage /></ListCard>}
    </div> },
  ].filter(item => visible(item.key))} /></AiDraftGuard>;
}
