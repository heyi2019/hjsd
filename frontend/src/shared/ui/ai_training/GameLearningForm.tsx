import { Input, Space, Typography } from "antd";
import { useCallback, useState } from "react";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { TrainingField } from "./TrainingField";
import type { TrainingFeature } from "../../api/aiTraining.api";
import { useGameReferences } from "../../hooks/useGameReferences";
import { gameLearningApi, type LearningDraft, type LearningResult } from "../../api/gameLearning.api";
import { useAsyncAction } from "../../hooks/useAsyncAction";
import { useIdempotencyDraft } from "../../hooks/useIdempotencyDraft";
import { useRequestSession } from "../../hooks/useLatestRequest";
import type { Permission } from "../../state/session";
import { useSettingsResource } from "../../state/useSettingsResource";
import { ErrorBanner } from "../ErrorBanner";
import { PermissionButton } from "../PermissionButton";
import { Select } from "../Select";

const kinds = { hero: "英雄", item: "道具", skin: "皮肤", term: "行业术语" };

type Props = {
  editorRef?: React.Ref<HTMLElement>;
  feature: TrainingFeature;
  permission: Permission;
  gameId?: number | null;
  gameName?: string;
  onSaved: (result: LearningResult) => void;
  onCancel: () => void;
};

/** 不把客户聊天、账号描述或截图内容自动写入公共资料。 */
export function GameLearningForm({ feature, permission, gameId, gameName, editorRef, onSaved, onCancel }: Props) {
  const mobile = useH5Viewport();
  const games = useGameReferences();
  const [selected, setSelected] = useState<number>();
  const available = games.data.filter(g => g.is_active);
  const matches = available.filter(g => g.id === gameId || (!gameId && g.name === gameName));
  const current = selected ?? (matches.length === 1 ? matches[0].id : undefined);
  const game = available.find(g => g.id === current)?.id;
  return <EntryFields key={game} feature={feature} permission={permission} gameId={game} editorRef={editorRef} mobile={mobile}
    onCancel={onCancel} onSaved={onSaved} selectGame={busy => <>
      <TrainingField mobile={mobile} label="所属游戏"><Select aria-label="知识所属游戏" placeholder="请选择游戏" value={game} disabled={busy}
        loading={games.loading} showSearch optionFilterProp="label" onChange={setSelected}
        options={available.map(g => ({ value: g.id, label: g.name }))} /></TrainingField>
      <ErrorBanner error={games.error} onRetry={games.reload} retrying={games.loading} />
      {!games.loading && !games.error && !available.length && <Typography.Text type="warning">请先启用游戏。</Typography.Text>}
    </>} />;
}

function EntryFields({ gameId, feature, permission, selectGame, editorRef, mobile, onSaved, onCancel }: Props & {
  mobile: boolean;
  selectGame: (busy: boolean) => React.ReactNode;
}) {
  const [kind, setKind] = useState<LearningDraft["kind"]>("hero");
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const [hero, setHero] = useState<number>();
  const request = useIdempotencyDraft();
  const session = useRequestSession(gameId);
  const action = useAsyncAction();
  const load = useCallback(async () => gameId && kind === "skin" ? gameLearningApi.heroes(gameId) : [], [kind, gameId]);
  const heroes = useSettingsResource(load);
  const validHero = kind !== "skin" || !!heroes.data?.some(h => h.id === hero);
  const words = [...new Set(aliases.split(/[,，、\n]/).map(value => value.trim()).filter(value => value && value !== name.trim()))];
  const aliasError = words.length > 100 || words.some(word => word.length > 100);
  const invalid = !validHero || !name.trim() || name.length > 100 || aliasError;
  const changed = () => { request.reset(); action.clearError(); };

  function save() {
    if (!gameId || invalid) return;
    void action.run(async () => {
      const token = session.start();
      const result = await gameLearningApi.learn(gameId, feature, [{
        kind, name: name.trim(), aliases: words, hero_id: kind === "skin" ? hero ?? null : null,
      }], request.get().key);
      if (session.isCurrent(token)) onSaved(result);
    });
  }

  return <section ref={editorRef} aria-label="教给知识库" className={mobile ? "ui-stack" : "ui-stack training-desktop-editor"}>
    {selectGame(action.pending)}
    {gameId && <>
      <Typography.Text type="secondary">仅填写游戏资料。保存后立即供各项 AI 使用，已有条目会补充别名。请勿填写客户信息，条目可能发送给所选模型。</Typography.Text>
      <TrainingField mobile={mobile} label="资料类别"><Select aria-label="资料类别" value={kind} disabled={action.pending}
        options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
        onChange={value => { changed(); setKind(value); setHero(undefined); }} /></TrainingField>
      {kind === "skin" && <>
        <TrainingField mobile={mobile} label="所属英雄"><Select aria-label="所属英雄" placeholder="选择所属英雄" showSearch optionFilterProp="label" value={hero}
          disabled={action.pending} loading={heroes.loading} onChange={value => { changed(); setHero(value); }}
          options={heroes.data?.map(h => ({ value: h.id, label: h.name })) ?? []} /></TrainingField>
        <ErrorBanner error={heroes.error} onRetry={heroes.reload} retrying={heroes.loading} />
        {heroes.data?.length === 0 && <Typography.Text type="warning">请先为当前游戏添加英雄。</Typography.Text>}
      </>}
      <TrainingField mobile={mobile} label="资料标准名"><Input aria-label="资料标准名" placeholder={kind === "skin" ? "皮肤标准名，不含英雄名" : "标准名称"}
        value={name} disabled={action.pending} maxLength={100} onChange={e => { changed(); setName(e.target.value); }} /></TrainingField>
      <TrainingField mobile={mobile} label="资料别名"><Input.TextArea aria-label="资料别名" placeholder="别名，可用逗号、顿号或换行分隔" value={aliases}
        disabled={action.pending} autoSize={{ minRows: 2, maxRows: 5 }} onChange={e => { changed(); setAliases(e.target.value); }} /></TrainingField>
      {aliasError && <Typography.Text type="danger">最多填写 100 个别名，每个不超过 100 字。</Typography.Text>}
    </>}
    <ErrorBanner error={action.error} />
    <Space wrap>
      {gameId && <PermissionButton permission={permission} loading={action.pending} disabled={invalid}
        type="primary" onClick={save}>保存并生效</PermissionButton>}
      <PermissionButton permission={permission} disabled={action.pending} onClick={onCancel}>取消</PermissionButton>
    </Space>
  </section>;
}
