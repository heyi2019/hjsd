import { HelpHint } from "@/shared/ui/HelpHint";
import { Tabs } from "antd";
import { useSession } from "@/shared/state/session";
import { SkinValues } from "@/workbench/artwork/SkinValues";
import { GameTypeSettingsPanel } from "./GameTypeSettingsPanel";

export function GameKnowledgePanel() {
  const { can, dataOwnerKey } = useSession();
  return <Tabs className="game-knowledge-tabs" key={dataOwnerKey} destroyOnHidden items={[
    ...(can("order-type.manage") ? [{ key: "games", label: "游戏管理", children: <div className="ui-stack">
      <p>打开游戏的「资料库」维护英雄、皮肤、道具、行业术语、参考图片及展示优先级。停用英雄后，其皮肤也暂停使用。</p>
      <GameTypeSettingsPanel />
    </div> }] : []),
    ...(can("artwork.use") ? [{ key: "values", label: "价值管理", children: <div className="ui-stack">
      <p><HelpHint label="历史皮肤价值" text="历史皮肤价值">这里保留王者荣耀的历史皮肤价值记录，展示优先级只用于排序，不代表交易价格。</HelpHint>。其他游戏请在游戏管理的资料库内选择皮肤调整。</p>
      <SkinValues />
    </div> }] : []),
  ]} />;
}
