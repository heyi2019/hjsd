import { useBrandingEditor } from "./useBrandingEditor";
import { SettingsLeaveGuard } from "../shared/SettingsLeaveGuard";
import { DEFAULT_BRANDING } from "@/shared/api/branding.api";
import { PictureOutlined, UploadOutlined } from "@ant-design/icons";
import { Card, Input, Segmented } from "antd";
import { useId, useRef, useState } from "react";
import { useSession } from "@/shared/state/session";
import { ErrorBanner } from "@/shared/ui";
import { AdminButton, useAdminAccess } from "@/shared/ui/PermissionButton";
import "./SystemBrandingPanel.css";

export function SystemBrandingPanel({ mobile }: { mobile: boolean }) {
  const { dataOwnerKey } = useSession();
  if (!useAdminAccess()) return null;
  return <BrandingEditor key={dataOwnerKey} mobile={mobile} />;
}

function BrandingEditor({ mobile }: { mobile: boolean }) {
  const {
    baseline, name, trimmed, issue, preview, previewFailed, setFailedImage, image, loading, error,
    changed, busy, locked, canSave, conflict, upload, write, refresh, choose, save, reset, changeName, useText,
  } = useBrandingEditor();
  const fileInput = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [scene, setScene] = useState("登录页");
  const defaultName = trimmed === DEFAULT_BRANDING.name;
  const label = defaultName ? "宜游轩" : trimmed || "系统名称";

  return <Card className="glass settings-record-card system-branding ui-list-card--summary" loading={loading && !baseline}
    extra={<span className="appearance-scope">全系统生效</span>}
    title={<h3 className="ui-card-heading">{mobile && <PictureOutlined aria-hidden />}系统名称与 Logo</h3>}>
    <SettingsLeaveGuard description="系统名称或 Logo 尚未保存，离开后将丢失本次修改。" dirty={changed} discard={reset} />
    <ErrorBanner error={error} onRetry={refresh} retrying={loading} />
    {baseline && <>
      <div className="system-branding__editor">
        <div className="system-branding__scenes">
          <Segmented block aria-label="标识预览位置" value={scene} onChange={setScene} options={["登录页", "侧边栏", "手机顶栏"]} />
          <div className="system-branding__preview" data-scene={scene} aria-label={scene + "预览"}>
            <div className="system-branding__brand">
              {preview && !previewFailed ? <img src={preview} alt="Logo 预览" onError={() => setFailedImage(preview)} />
                : <span aria-hidden>{Array.from(trimmed)[0] || "?"}</span>}
              <strong title={trimmed}>{label}{defaultName && scene !== "手机顶栏" && <small> ERP</small>}</strong>
            </div>
            {scene === "登录页" && <span className="system-branding__slogan">让经营更清晰。</span>}
            {scene === "侧边栏" && <span className="system-branding__nav" aria-hidden><i /><i /><i /></span>}
          </div>
        </div>
        <div className="system-branding__fields">
          <label htmlFor={fieldId}>系统名称</label>
          <div>
            <Input id={fieldId} value={name} disabled={locked} placeholder="请输入系统名称"
              count={{ max: 32, show: true, strategy: value => Array.from(value.trim()).length }}
              status={issue ? "error" : undefined} aria-invalid={!!issue} aria-describedby={issue ? fieldId + "-error" : undefined}
              onChange={event => changeName(event.target.value)} />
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
                onClick={useText}>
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
