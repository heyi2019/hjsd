import { HelpHint } from "@/shared/ui/HelpHint";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import { CloudUploadOutlined, PictureOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { PermissionButton } from "@/shared/ui";
import { useEffect, useRef, useState } from "react";
import { Alert, Checkbox, Image, Input } from "antd";
import { artworkWrite, requestKey, uploadImage, type UploadPurpose } from "@/shared/api/artwork.api";
import { captureApiSession, normalizeError } from "@/shared/api/client";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useScreenshotDrag } from "./useScreenshotDrag";
import { ScreenshotOrder } from "./ScreenshotOrder";
import { stitchScreenshots } from "./stitchScreenshots";

type Pick = { file: File; key: string; purpose: UploadPurpose; id?: number; error?: string; saved?: boolean };
type Props = { describe?: boolean; learning?: boolean; disabled?: boolean; supplement?: { id: number; revision: number; keep: number[] }; onSaved: (id: number) => void };

/** 每个选图独立持有预览地址，移除、提交清空或退出时随之释放。 */
function UploadPreview({ file, onMove }: { file: File; onMove?: (target: number) => void }) {
  const drag = useScreenshotDrag(onMove);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return;
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return url ? <a {...drag} draggable={onMove ? false : undefined} href={url} target="_blank" rel="noreferrer">
    <img draggable={onMove ? false : undefined} src={url} alt={file.name} loading="lazy" decoding="async" />
  </a> : null;
}

export function ArtworkUpload({ describe, learning, disabled, supplement, onSaved }: Props) {
  const mobile = useH5Viewport();
  const [items, setItems] = useState<Pick[]>([]);
  const [paired, setPaired] = useState(false);
  const [note, setNote] = useState("");
  const [progress, setProgress] = useState("");
  const draft = useRef("");
  const session = useRequestSession(supplement?.revision ?? learning);
  const action = useAsyncAction();

  const stitch = useAsyncAction();
  const busy = action.pending || stitch.pending;
  const canStitch = !describe && !learning && !supplement;
  const [result, setResult] = useState<Blob>();
  const [previous, setPrevious] = useState<{ items: Pick[]; result?: Blob }>();
  const [download, setDownload] = useState("");
  useEffect(() => {
    if (!result) return;
    const url = URL.createObjectURL(result);
    setDownload(url);
    return () => URL.revokeObjectURL(url);
  }, [result]);

  function editImages(next: Pick[], preview?: Blob, undo = false) {
    if (action.isPending() || stitch.isPending()) return;
    if (canStitch) setPrevious(undo ? undefined : { items, result });
    draft.current = "";
    stitch.clearError();
    action.clearError();
    setItems(next);
    setResult(preview);
    setDownload("");
  }

  function joinImages() {
    if (action.isPending()) return;
    void stitch.run(async () => {
      const token = session.start();
      const blob = await stitchScreenshots(items.map(item => item.file), () => session.isCurrent(token));
      if (!blob || !session.isCurrent(token)) return;
      setPrevious({ items, result });
      setResult(blob);
    });
  }

  function choose(purpose: UploadPurpose, label: string) {
    return <label className="art-picker ui-file-picker">
      {!mobile && <span className="art-upload-symbol" aria-hidden><PictureOutlined /><CloudUploadOutlined /></span>}
      {label}
      {!mobile && <small>{paired && purpose !== "PAIRED" ? "选择一张成品图" : "点击或拖入图片，可多选"} · JPG / PNG / WebP · 单张最大 19 MB</small>}
      <input type="file" disabled={busy} aria-label={label} multiple={!paired || purpose === "PAIRED"}
        accept="image/jpeg,image/png,image/webp" onChange={event => {
          const selected = Array.from(event.target.files ?? []);
          event.target.value = "";
          const picks = selected.map(file => ({ file, key: requestKey(), purpose }));
          if (picks.length) editImages([...items, ...picks]);
        }} />
    </label>;
  }

  function submit() {
    if (stitch.isPending()) return;
    void action.run(async () => {
      const token = session.start();
      setPrevious(undefined);
      const auth = captureApiSession();
      const current = () => session.isCurrent(token) && auth();
      const batch = items.filter(x => !x.saved).map(item => ({ ...item }));
      const completed = items.filter(x => x.saved);
      const display = () => setItems([...completed, ...batch.map(item => ({ ...item }))]);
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
        setItems([]);
        setResult(undefined);
        setDownload("");
        onSaved(id);
      } finally {
        if (current()) setProgress("");
      }
    });
  }

  const sortable = canStitch && items.length > 1;
  function move(from: number, to: number) {
    if (action.isPending() || stitch.isPending() || to < 0 || to >= items.length || from === to) return;
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    editImages(next);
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
    {canStitch && <>
      <div className="art-stitch-tools">
        <PermissionButton permission="artwork.use" aria-label="拼图" onClick={joinImages} loading={stitch.pending}
          disabled={action.pending || items.length < 2} title="至少选择两张图片，按顺序在本机拼成长图">拼图</PermissionButton>
        <PermissionButton permission="artwork.use" disabled={busy || !previous}
          onClick={() => previous && editImages(previous.items, previous.result, true)}>撤销上一步</PermissionButton>
        <PermissionButton permission="artwork.use" disabled={busy || !items.length}
          onClick={() => editImages([])}>清空图片</PermissionButton>
      </div>
      {sortable && <small>拖动图片或序号调整顺序，也可以点击左右箭头</small>}
      {stitch.error && <Alert type="error" message={stitch.error.message} />}
      {download && <section key={download} className="art-stitch-preview" aria-label="拼图预览">
        <div className="art-stitch-actions">
          <strong><HelpHint label="拼图预览" text="拼图预览">点击图片放大。</HelpHint></strong>
          <PermissionButton permission="artwork.use" type="primary" href={download} download="长拼图.png">下载长图</PermissionButton>
        </div>
        <div className="art-stitch-scroll" tabIndex={0} role="region" aria-label="长图滚动查看">
          <Image src={download} alt="拼接后的长图" width="100%" preview={{ maxScale: 32 }} />
        </div>
      </section>}
    </>}
    <div className="art-picks">{items.map((item, i) => <div key={item.key} data-art-order={sortable ? i : undefined}>
      {sortable && <ScreenshotOrder index={i} count={items.length} disabled={busy} onMove={to => move(i, to)} />}
      <UploadPreview file={item.file} onMove={sortable && !busy ? to => move(i, to) : undefined} />
      <small>{item.saved ? "已保存" : item.error ?? (item.id ? "已上传" : paired && !i ? "参考成品" : item.file.name)}</small>
      {(!paired || i || items.length === 1) ? <PermissionButton permission="artwork.use" size="small" disabled={busy} onClick={() => editImages(items.filter(x => x !== item))}>{item.saved ? "收起" : "移除"}</PermissionButton> : null}
    </div>)}</div>
    </div>
    <div className="ui-stack">
    {!mobile && !learning && !supplement && <div className="art-field-heading">
      <strong>{describe ? "描述要求" : "作图要求"}（选填）</strong><span>{note.length} / 1000</span>
    </div>}
    {!learning && !supplement && <Input.TextArea aria-label={mobile ? undefined : describe ? "描述要求" : "作图要求"} value={note} maxLength={1000} rows={3} disabled={busy}
      placeholder={describe ? "优先展示的皮肤（选填），例如典藏优先。售价和缺款说明可在生成后补充。" : "默认生成长图。需要 16∶9 封面时，请以“横版封面”开头，例如“横版封面，典藏优先”"} onChange={e => setNote(e.target.value)} />}
    {progress && <div role="status">{progress}</div>}
    {action.error && <Alert type="error" message={action.error.message} />}
    <PermissionButton permission="artwork.use" icon={mobile || learning || supplement ? undefined : <ThunderboltOutlined aria-hidden />} type="primary" loading={action.pending} disabled={stitch.pending || disabled || (!waiting.length && !supplement?.keep.length) || (paired && waiting.length < 2)}
      onClick={submit}>{supplement ? "提交补图" : learning ? "上传学习样图" : describe ? "生成账号描述" : "AI 一键作图"}</PermissionButton>
    <small>{mobile && "JPG、PNG 或 WebP，单张最大 19 MB。"}提交后有权限的员工共享。</small>
    </div>
  </div>;
}
