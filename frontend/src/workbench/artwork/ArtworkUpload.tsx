import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CloudUploadOutlined, PictureOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { PermissionButton } from "@/shared/ui";
import { useRef, useState } from "react";
import { Alert, Checkbox, Input } from "antd";
import { artworkWrite, requestKey, uploadImage, type UploadPurpose } from "@/shared/api/artwork.api";
import { captureApiSession, normalizeError } from "@/shared/api/client";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { ScreenshotEditor } from "./screenshots/ScreenshotEditor";
import { useScreenshotEditor } from "./screenshots/useScreenshotEditor";

type Props = { describe?: boolean; learning?: boolean; disabled?: boolean; supplement?: { id: number; revision: number; keep: number[] }; onSaved: (id: number) => void };

export function ArtworkUpload({ describe, learning, disabled, supplement, onSaved }: Props) {
  const mobile = useH5Viewport();
  const [paired, setPaired] = useState(false);
  const [note, setNote] = useState("");
  const [progress, setProgress] = useState("");
  const draft = useRef("");
  const session = useRequestSession(supplement?.revision ?? learning);
  const action = useAsyncAction();

  const editor = useScreenshotEditor(!describe && !learning && !supplement, action.isPending, () => {
    draft.current = "";
    action.clearError();
  });
  const { items } = editor;

  function choose(purpose: UploadPurpose, label: string) {
    return <label className="art-picker ui-file-picker">
      {!mobile && <span className="art-upload-symbol" aria-hidden><PictureOutlined /><CloudUploadOutlined /></span>}
      {label}
      {!mobile && <small>{paired && purpose !== "PAIRED" ? "选择一张成品图" : "点击或拖入图片，可多选"} · JPG / PNG / WebP · 单张最大 19 MB</small>}
      <input type="file" disabled={action.pending} aria-label={label} multiple={!paired || purpose === "PAIRED"}
        accept="image/jpeg,image/png,image/webp" onChange={event => {
          const selected = Array.from(event.target.files ?? []);
          event.target.value = "";
          const picks = selected.map(file => ({ file, key: requestKey(), purpose }));
          if (picks.length) editor.edit([...items, ...picks]);
        }} />
    </label>;
  }

  function submit() {
    if (editor.pending) return;
    void action.run(async () => {
      const token = session.start();
      const auth = captureApiSession();
      const current = () => session.isCurrent(token) && auth();
      const batch = items.filter(x => !x.saved).map(item => ({ ...item }));
      const completed = items.filter(x => x.saved);
      const display = () => editor.updateUploads([...completed, ...batch.map(item => ({ ...item }))]);
      const keep = supplement?.keep ?? [];
      const signature = JSON.stringify([keep, batch.map(x => x.key), note]);
      if (!draft.current.startsWith(signature + ":")) draft.current = signature + ":" + requestKey();
      const key = draft.current.slice(-32);
      try {
        for (const [index, item] of batch.entries()) {
          if (!current()) return;
          setProgress(`正在上传 ${index + 1} / ${batch.length}，请留在此页`);
          item.error = undefined;
          try {
            item.id ??= await uploadImage(item.file, item.purpose, item.key);
            if (!current()) return;
            if (learning && !paired) {
              const id = await artworkWrite("samples", { reference_asset_id: item.id }, item.key);
              if (!current()) return;
              item.saved = true;
              onSaved(id);
            }
          } catch (reason) {
            item.error = normalizeError(reason).message;
          }
          if (current()) display();
        }
        if (!current() || batch.some(item => item.error) || (learning && !paired)) return;
        const ids = batch.map(item => item.id!);
        const id = supplement
          ? await artworkWrite(`jobs/${supplement.id}/supplement`, { expected_revision: supplement.revision, asset_ids: [...keep, ...ids] }, key)
          : learning
            ? await artworkWrite("samples", { reference_asset_id: ids[0], paired_asset_ids: ids.slice(1) }, key)
            : await artworkWrite(describe ? "descriptions" : "jobs", { asset_ids: ids, instructions: note }, key);
        if (!current()) return;
        editor.reset();
        onSaved(id);
      } finally {
        if (current()) setProgress("");
      }
    });
  }

  const waiting = items.filter(x => !x.saved);
  return <div className={learning || supplement ? "ui-stack" : "art-compose"}>
    <div className="ui-stack">
    {!mobile && !learning && !supplement && <div className="art-field-heading">
      <strong>账号截图</strong><span>已选 {items.length} 张</span>
    </div>}
    {learning && <Checkbox checked={paired} disabled={!!items.length || action.pending} onChange={e => setPaired(e.target.checked)}>成品与原图配对学习</Checkbox>}
    {(!paired || !items.length) && choose(learning ? "REFERENCE" : "ACCOUNT", learning ? "＋ 选择学习样图" : "＋ 选择账号截图")}
    {paired && !!items.length && choose("PAIRED", "＋ 添加对应原图")}
    <ScreenshotEditor editor={editor} busy={action.pending} paired={paired} />
    </div>
    <div className="ui-stack">
    {!mobile && !learning && !supplement && <div className="art-field-heading">
      <strong>{describe ? "描述要求" : "作图要求"}（选填）</strong><span>{note.length} / 1000</span>
    </div>}
    {!learning && !supplement && <Input.TextArea aria-label={describe ? "描述要求" : "作图要求"} value={note} maxLength={1000} rows={3} disabled={action.pending}
      placeholder={describe ? "优先展示的皮肤（选填），例如典藏优先。售价和缺款说明可在生成后补充。" : "默认生成长图。需要 16∶9 封面时，请以“横版封面”开头，例如“横版封面，典藏优先”"} onChange={e => setNote(e.target.value)} />}
    {mobile && !!note && <small>{note.length} / 1000</small>}
    {!progress && !!items.length && <small>
      {(mobile || learning || supplement) && `已选 ${items.length} 张 · `}待上传 {waiting.filter(item => item.id == null).length} 张
      {items.some(item => item.error) && "，再次提交会复用已上传的图片"}
    </small>}
    {progress && <div role="status">{progress}</div>}
    {action.error && <Alert type="error" message={action.error.message} />}
    <PermissionButton permission="artwork.use" icon={mobile || learning || supplement ? undefined : <ThunderboltOutlined aria-hidden />} type="primary" loading={action.pending} disabled={editor.pending || disabled || (!waiting.length && !supplement?.keep.length) || (paired && waiting.length < 2)}
      onClick={submit}>{supplement ? "提交补图" : learning ? "上传学习样图" : describe ? "生成账号描述" : "AI 一键作图"}</PermissionButton>
    <small>{mobile && "JPG、PNG 或 WebP，单张最大 19 MB。"}提交后有权限的员工共享。</small>
    </div>
  </div>;
}
