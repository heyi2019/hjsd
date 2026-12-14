import { useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { Checkbox, Input, Space } from "antd";
import type { CatalogKind } from "@/shared/api/gameCatalog.api";
import { gameLearningApi, type LearningDraft } from "@/shared/api/gameLearning.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ErrorBanner, FormField, PermissionButton } from "@/shared/ui";
import { appMessage } from "@/shared/ui/appFeedback";

type Props = {
  game: number; kind: CatalogKind; title: string; hero?: number;
  onPending: (busy: boolean) => void; close: (saved: boolean) => void;
};

export function CatalogSuggestions({ game, kind, title, hero, onPending, close }: Props) {
  const [topic, setTopic] = useState("");
  const [rows, setRows] = useState<LearningDraft[]>();
  const [selected, setSelected] = useState<number[]>([]);
  const action = useAsyncAction();
  const session = useRequestSession(JSON.stringify([game, kind, hero]));
  const draft = useIdempotencyDraft();
  const mobile = useH5Viewport();

  function run(save: boolean) {
    void action.run(async () => {
      const token = session.start();
      onPending(true);
      try {
        if (save && rows) {
          const result = await gameLearningApi.learn(game, "ai", rows.filter((_, i) => selected.includes(i)), draft.get().key);
          if (!session.isCurrent(token)) return;
          appMessage.success(`已新增 ${result.created} 条，补充 ${result.updated} 条，未变化 ${result.unchanged} 条`);
          draft.reset();
          close(true);
        } else {
          const result = await gameLearningApi.suggest(game, kind, hero ?? null, topic.trim());
          if (!session.isCurrent(token)) return;
          draft.reset();
          setRows(result);
          setSelected([]);
        }
      } finally {
        if (session.isCurrent(token)) onPending(false);
      }
    });
  }

  const input = <Input aria-label="补充方向" placeholder="补充方向（选填）" maxLength={100} value={topic} disabled={action.pending}
    onChange={e => { setTopic(e.target.value); setRows(undefined); setSelected([]); draft.reset(); action.clearError(); }} />;
  return <section className="ui-stack" aria-label="AI 补充资料">
    {mobile ? <strong>{title}</strong> : <h2 className="ui-card-heading">{title}</h2>}
    <span>生成预览会将游戏、类别、相关名称和补充方向发送给找号模型，最多调用 3 次，可能产生费用。勾选保存后直接生效。</span>
    {mobile ? input : <FormField label="补充方向">{input}</FormField>}
    <ErrorBanner error={action.error} />
    {rows?.length === 0 && <span>没有可补充的资料，请尝试其他方向。</span>}
    {rows?.map((row, i) => <Checkbox key={row.name} disabled={action.pending} checked={selected.includes(i)}
      onChange={e => { draft.reset(); setSelected(e.target.checked ? [...selected, i] : selected.filter(id => id !== i)); }}>
      {row.name}{row.aliases.length > 0 && " · " + row.aliases.join("、")}
    </Checkbox>)}
    <Space wrap>
      <PermissionButton permission="order-type.manage" loading={action.pending} onClick={() => run(false)}>生成预览</PermissionButton>
      <PermissionButton permission="order-type.manage" type="primary" loading={action.pending}
        disabled={!rows || !selected.length} onClick={() => run(true)}>保存所选资料</PermissionButton>
      <PermissionButton permission="order-type.manage" disabled={action.pending} onClick={() => close(false)}>返回资料库</PermissionButton>
    </Space>
  </section>;
}
