import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Tabs } from "antd";
import { Link } from "react-router-dom";
import { useSession } from "@/shared/state/session";
import { AiFinderSamplesPanel } from "./AiFinderSamplesPanel";
import { AiTrainingPanel } from "./AiTrainingPanel";

export function TrainingTabs() {
  const mobile = useH5Viewport();
  const { can, dataOwnerKey } = useSession();
  return <Tabs className="ai-training-sections" key={dataOwnerKey} destroyOnHidden items={[
    { key: "finder", label: "找号训练", children: <AiFinderSamplesPanel /> },
    ...(can("artwork.use") ? [
      { key: "artwork", label: "作图训练", children: <div className="ui-stack">
        {mobile && <Link to="/workbench/artwork/samples">打开样图学习库，查看布局与裁剪技巧 ›</Link>}
        <AiTrainingPanel feature="artwork" />
      </div> },
      { key: "description", label: "描述训练", children: <div className="ui-stack">
        {mobile && <Link to="/workbench/artwork/describe/samples">打开描述学习库，查看原文与成稿排版 ›</Link>}
        <AiTrainingPanel feature="description" />
      </div> },
    ] : []),
    ...(can("wechat.read") ? [{ key: "acquisition", label: "获客训练", children: <AiTrainingPanel feature="acquisition" /> }] : []),
  ]} />;
}
