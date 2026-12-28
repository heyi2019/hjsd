import { brandingEntry } from "@/shared/state/settingsEntryRead";
import { PictureOutlined, UploadOutlined } from "@ant-design/icons";
import { Card, Input } from "antd";
import { useId, useRef, useState } from "react";
import { brandingApi, DEFAULT_BRANDING, logoUrl, type Branding } from "@/shared/api/branding.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { readImageDataUrl } from "@/shared/lib/readImageDataUrl";
import { announceBranding } from "@/shared/state/branding";
import { useSession } from "@/shared/state/session";
import { useSettingsResource } from "@/shared/state/useSettingsResource";
import { ErrorBanner } from "@/shared/ui";
import { AdminButton, useAdminAccess } from "@/shared/ui/PermissionButton";
import { appMessage } from "@/shared/ui/appFeedback";
import "./SystemBrandingPanel.css";

export function SystemBrandingPanel({ mobile }: { mobile: boolean }) {
  const { dataOwnerKey } = useSession();
  if (!useAdminAccess()) return null;
  return <BrandingEditor key={dataOwnerKey} mobile={mobile} />;
}

const readSettings = () => brandingEntry.read(brandingApi.read);

function BrandingEditor({ mobile }: { mobile: boolean }) {
  const { data, loading, error, reload } = useSettingsResource(readSettings);
  const [saved, setSaved] = useState<Branding>();
  const [draftName, setDraftName] = useState<string>();
  // undefined 维持已保存的图片，null 恢复文字标识，data URL 仅供本地预览。
  const [image, setImage] = useState<string | null>();
  const [failedImage, setFailedImage] = useState<string>();
  const baseline = saved ?? data;
  const name = draftName ?? baseline?.name ?? "";
  const trimmed = name.trim();
  const issue = !trimmed || Array.from(trimmed).length > 32 ? "请输入 1 至 32 个字符的系统名称"
    : /[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(name) ? "系统名称不能包含控制字符或换行" : null;
  const preview = image === undefined && baseline?.logo ? logoUrl(baseline.logo) : image;
  const previewFailed = !!preview && preview === failedImage;
  const fileInput = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const upload = useAsyncAction();
  const write = useAsyncAction();
  const session = useRequestSession(baseline);
  const conflict = write.error?.code === "VERSION_CONFLICT";
  const busy = loading || upload.pending || write.pending;
  const locked = busy || !!error || conflict;
  const changed = trimmed !== baseline?.name || image !== undefined;
  const canSave = changed && !issue && !locked && !upload.error && !(image && previewFailed);

  const reset = (defaults = false) => {
    upload.clearError();
    write.clearError();
    setFailedImage(undefined);
    setDraftName(defaults ? DEFAULT_BRANDING.name : undefined);
    setImage(defaults && baseline?.logo ? null : undefined);
  };
  const refresh = () => {
    reset();
    setSaved(undefined);
    void reload();
  };
  const choose = (file: File) => {
    if (locked) return;
    void upload.run(async () => {
      write.clearError();
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("请选择 JPG、PNG 或 WebP 图片");
      if (!file.size || file.size > 5 * 1024 * 1024) throw new Error("图片不能为空，且不能超过 5 MB");
      const { token, signal } = session.startRead();
      const url = await readImageDataUrl(file, signal);
      if (!session.isCurrent(token)) return;
      setFailedImage(undefined);
      setImage(url);
    });
  };
  const save = () => {
    if (!baseline || !canSave) return;
    void write.run(async () => {
      const token = session.start();
      const next = await brandingApi.save(trimmed, baseline, image ? image.split(",")[1] : image);
      if (!session.isCurrent(token)) return;
      setSaved(next);
      reset();
      announceBranding(next);
      appMessage.success("系统名称与 Logo 已保存");
    });
  };

  return <Card className="glass settings-record-card system-branding" loading={loading && !baseline}
    title={<h3 className="ui-card-heading">{mobile && <PictureOutlined aria-hidden />}系统名称与 Logo</h3>}>
    <ErrorBanner error={error} onRetry={refresh} retrying={loading} />
    {baseline && <>
      <div className="system-branding__editor">
        <div className="system-branding__preview">
          {preview && !previewFailed ? <img src={preview} alt="Logo 预览" onError={() => setFailedImage(preview)} />
            : <span aria-hidden>{Array.from(trimmed)[0] || "?"}</span>}
          <strong>{trimmed || "系统名称"}</strong>
        </div>
        <div className="system-branding__fields">
          <label htmlFor={fieldId}>系统名称</label>
          <div>
            <Input id={fieldId} value={name} disabled={locked} placeholder="请输入系统名称"
              count={{ max: 32, show: true, strategy: value => Array.from(value.trim()).length }}
              status={issue ? "error" : undefined} aria-invalid={!!issue} aria-describedby={issue ? fieldId + "-error" : undefined}
              onChange={event => { write.clearError(); setDraftName(event.target.value); }} />
            {issue && <div className="system-branding__issue" id={fieldId + "-error"} role="alert">{issue}</div>}
          </div>
          <span>Logo</span>
          <div>
            <input hidden type="file" ref={fileInput} aria-label="选择 Logo 图片" disabled={locked}
              accept="image/png,image/jpeg,image/webp" onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) choose(file);
              }} />
            <div className="system-branding__buttons">
              <AdminButton icon={<UploadOutlined aria-hidden />} disabled={locked} loading={upload.pending}
                aria-busy={upload.pending} aria-label={preview ? "更换 Logo" : "上传 Logo"}
                onClick={() => fileInput.current?.click()}>{preview ? "更换 Logo" : "上传 Logo"}</AdminButton>
              <AdminButton type="link" disabled={locked || (!preview && !upload.error)}
                onClick={() => { upload.clearError(); write.clearError(); setImage(baseline.logo ? null : undefined); }}>
                使用文字图标
              </AdminButton>
            </div>
            <div className="system-branding__hint">支持静态 JPG、PNG、WebP，最大 5 MB。建议使用正方形图片。</div>
            {previewFailed && !upload.error && <div className="system-branding__issue" role="alert">
              {image ? "图片无法预览，请重新选择。" : "已保存的图片暂时无法显示。"}
            </div>}
          </div>
        </div>
      </div>
      <ErrorBanner error={upload.error} />
      <ErrorBanner error={write.error} onRetry={conflict ? refresh : undefined} retrying={loading} />
      <div className="system-branding__actions">
        <span className="system-branding__hint">保存后对登录页和所有工作室生效。</span>
        <div className="system-branding__buttons">
          <AdminButton disabled={locked} onClick={() => reset(true)}>恢复默认</AdminButton>
          <AdminButton disabled={busy} onClick={conflict ? refresh : () => reset()}>取消</AdminButton>
          <AdminButton type="primary" disabled={!canSave} loading={write.pending}
            aria-busy={write.pending} aria-label="保存设置" onClick={save}>保存设置</AdminButton>
        </div>
      </div>
    </>}
  </Card>;
}
