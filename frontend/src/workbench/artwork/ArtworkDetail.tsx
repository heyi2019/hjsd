import { PermissionButton } from "@/shared/ui";
import { useState } from "react";
import { Alert, Checkbox, Input, Space, Spin } from "antd";
import { Link, useNavigate } from "react-router-dom";
import { artworkImage, artworkWrite, type Detail } from "@/shared/api/artwork.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ArtworkUpload } from "./ArtworkUpload";
import { AssetImage, jobLabel } from "./ArtworkMedia";
import { useArtworkData } from "./useArtworkData";

export function ArtworkDetail({ id }: { id: number }) {
  const [refresh, setRefresh] = useState(0);
  const { data, error } = useArtworkData<Detail>("/jobs/" + id, refresh, true);
  if (error) return <Alert type="error" message={error} />;
  return data ? <Actions key={data.revision} job={data} reload={() => setRefresh(n => n + 1)} /> : <Spin />;
}

function Actions({ job, reload }: { job: Detail; reload: () => void }) {
  const [instructions, setInstructions] = useState(job.instructions);
  const [keep, setKeep] = useState(job.inputs);
  const action = useAsyncAction();
  const draft = useIdempotencyDraft();
  const session = useRequestSession(job.id);
  const navigate = useNavigate();
  const base = "/workbench/artwork/";
  function submit(kind: "learn" | "regenerate" | "retry") {
    void action.run(async () => {
      const token = session.start();
      const path = (kind === "retry" ? "jobs/" : "works/") + job.id + "/" + kind;
      const payload = kind === "retry" ? { expected_revision: job.revision } : kind === "learn" ? {} : { instructions };
      const id = await artworkWrite(path, payload, draft.get(["learn", "regenerate", "retry"].indexOf(kind)).key);
      if (!session.isCurrent(token)) return;
      draft.reset();
      if (kind === "retry") reload();
      else navigate(base + (kind === "learn" ? "samples/" : "works/") + id);
    });
  }
  function download() {
    void action.run(async () => {
      const token = session.start();
      const blob = await artworkImage(job.output_id!);
      if (!session.isCurrent(token)) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `王者荣耀-${job.id}.${blob.type.split("/")[1]}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    });
  }
  return <div className="ui-stack">
    <h3>{jobLabel(job)} · {job.created_by}</h3>
    {job.error && <Alert type="warning" message={job.error} />}
    {job.result.summary && <p>{job.result.summary}</p>}
    {job.result.techniques?.map((text, index) => <div key={index}>{text}</div>)}
    {job.result.warnings?.map((text, index) => <Alert type="warning" message={text} key={index} />)}
    {job.result.references?.map(id => <Link key={id} to={base + "samples/" + id}>参考案例 #{id}</Link>)}
    {job.output_id && <>
      <Space wrap>{job.versions.map((id, i) => <Link key={id} to={base + "works/" + id}>{job.id === id ? "当前 · " : ""}版本 {i + 1}</Link>)}</Space>
      <AssetImage id={job.output_id} />
      <Space wrap><PermissionButton permission="artwork.use" type="primary" loading={action.pending} onClick={download}>下载原图</PermissionButton>
        <PermissionButton permission="artwork.use" loading={action.pending} onClick={() => submit("learn")}>加入学习库</PermissionButton></Space>
      <Input.TextArea aria-label="作图要求" value={instructions} disabled={action.pending} onChange={event => { setInstructions(event.target.value); draft.reset(); }} />
      <PermissionButton permission="artwork.use" loading={action.pending} onClick={() => submit("regenerate")}>重新生成</PermissionButton>
    </>}
    {job.recovery === "RETRY" && <PermissionButton permission="artwork.use" loading={action.pending} onClick={() => submit("retry")}>重试</PermissionButton>}
    {action.error && <Alert type="error" message={action.error.message} />}
    <h3>{job.kind === "LEARN" ? "学习素材" : "账号截图"}</h3>
    {job.inputs.map(id => <div key={id}>
      {job.status === "NEEDS_INPUT" && <Checkbox checked={keep.includes(id)} onChange={event =>
        setKeep(event.target.checked ? [...keep, id] : keep.filter(x => x !== id))}>保留此图</Checkbox>}
      <AssetImage id={id} />
    </div>)}
    {job.status === "NEEDS_INPUT" && <ArtworkUpload supplement={{ id: job.id, revision: job.revision, keep }} onSaved={reload} />}
  </div>;
}
