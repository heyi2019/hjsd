import { DetailLoading } from "@/shared/ui/PageLoading";
import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { AiFeedback } from "@/shared/ui/ai_training/AiFeedback";
import { ErrorBanner, PermissionButton } from "@/shared/ui";
import { useState } from "react";
import { Alert, Checkbox, Input, Space, Spin } from "antd";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { downloadBlob } from "@/shared/api/download";
import { artworkImage, artworkWrite, type Detail, type Runtime } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { TrainingPair } from "./DescriptionTraining";
import { ListingText } from "./ListingText";
import { AccountDescription } from "./AccountDescription";
import { ArtworkUpload } from "./ArtworkUpload";
import { AssetImage, jobLabel } from "./ArtworkMedia";
import { artworkJobActive, useArtworkData } from "./useArtworkData";

function artworkPlan({ summary, style, evidence }: Detail["result"]) {
  const order = evidence?.map(item => item.name).filter(Boolean).join("、");
  return [summary, style?.columns && `${style.columns} 列`, style?.featured != null && `突出 ${style.featured} 款`,
    style?.background && `底色 ${style.background}`, style?.gap != null && `间距 ${style.gap}`,
    order && `展示顺序 ${order}`].filter(Boolean).join("，");
}

const detailRefresh = (job?: Detail) => !job ? 15_000
  : artworkJobActive(job.status) ? 6000 : job.status === "NEEDS_INPUT" ? 30_000 : null;

export function ArtworkDetail({ id, runtime }: { id: number; runtime?: Runtime }) {
  const { pathname, search } = useLocation();
  const [refresh, setRefresh] = useState(0);
  const { data, error, refreshing } = useArtworkData<Detail>("/jobs/" + id, refresh, detailRefresh);
  if (error) return <ErrorBanner error={{ message: error }} retryPermission="artwork.use" showIcon={false} onRetry={() => setRefresh(n => n + 1)} />;
  if (data?.kind === "DESCRIBE" && !pathname.includes("/describe/")) {
    return <Navigate replace to={"/workbench/artwork/describe/works/" + id + search} />;
  }
  return data ? <>{refreshing && <Spin size="small" aria-label="正在刷新作品" />}<Actions key={data.id + ":" + (data.status === "SUCCEEDED" ? data.status : data.revision)} job={data} runtime={runtime} reload={() => setRefresh(n => n + 1)} /></> : <DetailLoading message="正在加载作品详情…" />;
}

function Actions({ job, reload, runtime }: { job: Detail; runtime?: Runtime; reload: () => void }) {
  const mobile = useH5Viewport();
  const extracted = job.result.extracted_text;
  const style = job.result.style;
  const approved = job.review !== "pending" && job.review !== "withdrawn";
  const fromText = job.kind === "DESCRIBE" && job.inputs.length === 0;
  const [instructions, setInstructions] = useState(job.instructions);
  const [keep, setKeep] = useState(job.inputs);
  const action = useAsyncAction();
  const draft = useIdempotencyDraft();
  const session = useRequestSession(job.id);
  const navigate = useNavigate();
  const base = "/workbench/artwork/";
  const works = base + (job.kind === "DESCRIBE" ? "describe/works/" : "works/");
  const { search } = useLocation();
  function submit(kind: "learn" | "regenerate" | "retry") {
    void action.run(async () => {
      const token = session.start();
      const path = (kind === "retry" ? "jobs/" : "works/") + job.id + "/" + kind;
      const payload = kind === "retry" ? { expected_revision: job.revision } : kind === "learn" ? {} : { instructions };
      const id = await artworkWrite(path, payload, draft.get(["learn", "regenerate", "retry"].indexOf(kind)).key);
      if (!session.isCurrent(token)) return;
      draft.reset();
      if (kind === "retry") reload();
      else navigate((kind === "learn" ? base + "samples/" : works) + id);
    });
  }
  function reviewLayout() {
    void action.run(async () => {
      const token = session.start();
      await artworkWrite("samples/" + job.id + "/state", {
        enabled: !approved, expected_revision: job.revision,
      }, draft.get(job.revision + 10).key);
      if (!session.isCurrent(token)) return;
      draft.reset();
      reload();
    });
  }
  function download() {
    void action.run(async () => {
      const token = session.start();
      const blob = await artworkImage(job.output_id!);
      if (!session.isCurrent(token)) return;
      downloadBlob(blob, `王者荣耀-${job.id}.${blob.type.split("/")[1]}`, 60_000);
    });
  }
  return <div className="ui-stack art-detail">
    {mobile ? <h3>{jobLabel(job)} · {job.created_by}</h3> :
      <h2>{jobLabel(job)}<span>{job.created_by} · {job.created_at.slice(0, 16).replace("T", " ")}</span></h2>}
    {job.error && <Alert type="warning" message={job.error} />}
    {job.result.summary && <p>{job.result.summary}</p>}
    {job.result.techniques?.map((text, index) => <div key={index}>{text}</div>)}
    {job.kind === "LEARN" && job.status === "SUCCEEDED" && style && <Space wrap>
      <span>{style.columns} 列 · 重点展示 {style.featured} 张 · 间距 {style.gap} · 背景 {style.background}</span>
      <PermissionButton permission="artwork.use" loading={action.pending}
        onClick={reviewLayout}>{approved ? "撤回样图" : "启用样图"}</PermissionButton>
    </Space>}
    {job.result.warnings?.map((text, index) => <Alert type="warning" message={text} key={index} />)}
    {job.result.references?.map(id => <Link key={id} to={base + "samples/" + id}>参考案例 #{id}</Link>)}
    {job.kind !== "LEARN" && job.status === "SUCCEEDED" && <>
      {job.result.training_id && <Link to={base + "describe/samples"}>使用描述样本 #{job.result.training_id}</Link>}
      {job.result.training_sample_id && <span>使用描述专项样本 #{job.result.training_sample_id}（版本 {job.result.training_sample_version}）</span>}
      <AccountDescription job={job} reload={reload} />
      {job.result.description && <H5Disclosure summary="加入描述学习库">
        <TrainingPair key={job.revision} source={extracted ?? (fromText ? job.instructions : "")} finalText={job.result.description} />
      </H5Disclosure>}
      <Space wrap>{job.versions.map((id, i) => <Link key={id} to={works + id + search}>{job.id === id ? "当前 · " : ""}版本 {i + 1}</Link>)}</Space>
      {job.output_id && <><AssetImage id={job.output_id} />
      <Space wrap><PermissionButton permission="artwork.use" type="primary" loading={action.pending} onClick={download}>下载原图</PermissionButton>
        <PermissionButton permission="artwork.use" loading={action.pending} onClick={() => submit("learn")}>加入学习库</PermissionButton></Space>
      <AiFeedback feature="artwork" gameId={job.game_id ?? undefined}
        input={job.instructions || "根据账号截图制作展示图"} output={artworkPlan(job.result)} />
      </>}
      {(fromText || extracted) && <H5Disclosure summary={extracted ? "核对图片提取的原文，补充资料" : "查看原文或重新整理"}>
        {extracted && <p>来自第 {job.result.text_indices?.map(index => index + 1).join("、")} 张图。</p>}
        {extracted && <strong><HelpHint label="原文" text="原文">修改原文后可生成新版本，原图和旧描述会保留。</HelpHint></strong>}
        <ListingText initialDetails={job.result.listing_details} runtime={runtime} original={extracted ?? job.instructions} sourceId={job.id} />
      </H5Disclosure>}
      {!fromText && <>
      {!mobile && <label className="art-field-heading" htmlFor="art-regenerate-instructions">
        <strong>{job.kind === "DESCRIBE" ? "描述要求" : "作图要求"}</strong><span>{instructions.length} / 1000</span>
      </label>}
      <Input.TextArea id="art-regenerate-instructions" aria-label={job.kind === "DESCRIBE" ? "描述要求" : "作图要求"} maxLength={1000} value={instructions} disabled={action.pending} onChange={event => { setInstructions(event.target.value); draft.reset(); }} />
      <PermissionButton permission="artwork.use" loading={action.pending} onClick={() => submit("regenerate")}>{job.kind === "DESCRIBE" ? "重新生成描述" : "重新生成图文"}</PermissionButton></>}
    </>}
    {job.recovery === "RETRY" && <PermissionButton permission="artwork.use" loading={action.pending} onClick={() => submit("retry")}>重试</PermissionButton>}
    {action.error && <Alert type="error" message={action.error.message} />}
    {!fromText && <h3>{job.kind === "LEARN" ? "学习素材" : "账号截图"}</h3>}
    {job.inputs.map(id => <div key={id}>
      {job.status === "NEEDS_INPUT" && <Checkbox checked={keep.includes(id)} onChange={event =>
        setKeep(event.target.checked ? [...keep, id] : keep.filter(x => x !== id))}>保留此图</Checkbox>}
      <AssetImage id={id} />
    </div>)}
    {job.status === "NEEDS_INPUT" && <ArtworkUpload supplement={{ id: job.id, revision: job.revision, keep }} onSaved={reload} />}
  </div>;
}
