import { brandingEntry } from "@/shared/state/settingsEntryRead";
import { brandingApi, DEFAULT_BRANDING, logoUrl, type Branding } from "@/shared/api/branding.api";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { readImageDataUrl } from "@/shared/lib/readImageDataUrl";
import { announceBranding } from "@/shared/state/branding";
import { SettingsListPreviews, useSettingsListPreview } from "@/settings/shared/useSettingsListPreview";
import { appMessage } from "@/shared/ui/appFeedback";
import { useContext, useState } from "react";

const readSettings = () => brandingEntry.read(brandingApi.read);

export function useBrandingEditor() {
  const { data, loading, error, reload } = useSettingsListPreview("branding", readSettings);
  const previews = useContext(SettingsListPreviews);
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
  const upload = useAsyncAction();
  const write = useAsyncAction();
  const session = useRequestSession(baseline);
  const conflict = write.error?.code === "VERSION_CONFLICT";
  const busy = loading || upload.pending || write.pending;
  const locked = busy || !!error || conflict;
  const changed = !!baseline && (trimmed !== baseline.name || image !== undefined);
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
      previews?.set("branding", next);
      setSaved(next);
      reset();
      announceBranding(next);
      appMessage.success("系统名称与 Logo 已保存");
    });
  };

  const changeName = (value: string) => {
    write.clearError();
    setDraftName(value);
  };
  const useText = () => {
    upload.clearError();
    write.clearError();
    setImage(baseline?.logo ? null : undefined);
  };
  return {
    baseline, name, trimmed, issue, preview, previewFailed, setFailedImage, image, loading, error,
    changed, busy, locked, canSave, conflict, upload, write, refresh, choose, save, reset, changeName, useText,
  };
}
