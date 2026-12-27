import { ListPagination } from "@/shared/ui/lists/ListPagination";
import { usePageCorrection } from "@/shared/hooks/usePageCorrection";
import { H5Actions } from "@h5/shared/ui/H5Actions";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { useState } from "react";
import { Alert, Card, Input, Skeleton } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { HelpHint, PermissionButton, StatusTag } from "@/shared/ui";
import { artworkWrite, type DescriptionSample } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useArtworkData } from "./useArtworkData";

const path = "description-training";
const trainingHint = <HelpHint label="训练方式" text="训练方式">训练在 ERP 内完成，不调用外部模型。</HelpHint>;

export function TrainingPair({ source = "", finalText = "", showTrainingHint = true, onSaved }: {
  source?: string; finalText?: string; showTrainingHint?: boolean; onSaved?: () => void;
}) {
  const [original, setOriginal] = useState(source);
  const [target, setTarget] = useState(finalText);
  const [saved, setSaved] = useState<number>();
  const session = useRequestSession("pair");
  const draft = useIdempotencyDraft();
  const action = useAsyncAction();
  function field(label: string, value: string, change: (next: string) => void, hint: string) {
    return <label>
      <strong>{label}</strong>
      <Input.TextArea aria-label={label} value={value} placeholder={hint} disabled={action.pending}
        autoSize={{ minRows: 6, maxRows: 14 }} onChange={e => {
          draft.reset(); action.clearError(); setSaved(undefined); change(e.target.value);
        }} />
      <small>{value.length} / 2000 字</small>
    </label>;
  }
  function submit() {
    void action.run(async () => {
      const token = session.start();
      const id = await artworkWrite(path, { original: original.trim(), target: target.trim() }, draft.get().key);
      if (!session.isCurrent(token)) return;
      setSaved(id);
      draft.reset();
      onSaved?.();
    });
  }
  return <section className="ui-stack">
    <div className="art-training-pair">
      {field("训练原文", original, setOriginal, "粘贴同一账号的原始清单，例如\nV10 1典藏 1无双\n【荣耀水晶】天鹅之梦\n【无双皮】时之魔女")}
      {field("满意成稿", target, setTarget, "按喜欢的顺序和样式分行填写，例如\nV10\n🔥无双：时之魔女\n💎荣耀典藏：天鹅之梦")}
    </div>
    <small>保存后团队共享并立即启用。请先去掉密码、营地号和联系方式。{showTrainingHint && <> {trainingHint}</>}</small>
    {action.error && <Alert type="error" message={action.error.message} />}
    {saved && <Alert type="success" message={`样本 #${saved} 已启用，下次生成相似描述时参与匹配。`} />}
    <PermissionButton permission="artwork.use" type="primary" loading={action.pending}
      disabled={!!saved || !original.trim() || !target.trim() || original.length > 2000 || target.length > 2000}
      onClick={submit}>训练并启用</PermissionButton>
  </section>;
}

const SAMPLE_PAGE_SIZE = 10;

export function DescriptionTraining() {
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(1);
  const { data, error } = useArtworkData<{ total: number; items: DescriptionSample[] }>(
    "/" + path + "?offset=" + (page - 1) * SAMPLE_PAGE_SIZE, refresh);
  const correcting = usePageCorrection(page, SAMPLE_PAGE_SIZE, data?.total, setPage);
  const action = useAsyncAction();
  const session = useRequestSession(page);
  const draft = useIdempotencyDraft();
  const [active, setActive] = useState<number>();
  function toggle(row: DescriptionSample) {
    void action.run(async () => {
      setActive(row.id);
      const token = session.start();
      await artworkWrite(path + "/" + row.id + "/state", {
        enabled: !row.enabled, expected_revision: row.revision,
      }, draft.get(row.id).key);
      if (!session.isCurrent(token)) return;
      draft.reset();
      setRefresh(n => n + 1);
    });
  }
  return <div className="ui-stack">
    <Card title={<><HelpHint label="添加训练样本" text="添加训练样本">用同一账号的两份文字学习分组顺序、行首符号和分隔符。新描述只使用当前账号的资料。训练在 ERP 内完成，不调用外部模型。</HelpHint></>}>
      <TrainingPair showTrainingHint={false} onSaved={() => { setPage(1); setRefresh(n => n + 1); }} />
    </Card>
    <ListCard glass={false} title={`训练样本 · ${data?.total ?? 0}`}>
      {error && <Alert type="error" message={error} />}
      {action.error && <Alert type="error" message={action.error.message} />}
      {correcting && <Skeleton active />}
      {!correcting && data?.total === 0 && <p>暂无样本，当前使用默认版式。</p>}
      {data?.items.map(row => <H5Actions as="article" className="art-training-row" key={row.id}>
        <H5Disclosure summary={<span>#{row.id} · {row.created_by}　<StatusTag status={row.enabled ? "ACTIVE" : "DISABLED"} label={row.enabled ? "已启用" : "已停用"} color={row.enabled ? "green" : "default"} />
              {row.model.order.map(key => (row.model.marks[key] ?? "") + key).join(" → ")}</span>}>
          <div className="h5-detail-panel">
            <p>分隔符 {Object.values(row.model.separators).map(s => "「" + s + "」").join(" ") || "沿用默认"}</p>
            <div className="art-training-pair"><div><strong>原文</strong><p>{row.original}</p></div>
              <div><strong>成稿</strong><p>{row.target}</p></div></div>
          </div>
        </H5Disclosure>
        <PermissionButton permission="artwork.use" disabled={action.pending} loading={active === row.id && action.pending}
          onClick={() => toggle(row)}>{row.enabled ? "停用" : "启用"}</PermissionButton>
      </H5Actions>)}
      {!correcting && data && data.total > SAMPLE_PAGE_SIZE && <ListPagination aria-label="训练样本分页" current={page} onChange={setPage} disabled={action.pending}
        total={data.total} pageSize={SAMPLE_PAGE_SIZE} showSizeChanger={false} />}
    </ListCard>
  </div>;
}
