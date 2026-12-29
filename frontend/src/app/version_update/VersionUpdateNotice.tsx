import { BellOutlined } from "@ant-design/icons";
import { platformRelease } from "../../settings/version_history/versionHistory";
import type { ReleasePlatform } from "../../shared/api/versionHistory.api";
import { useReleaseFormGuard } from "./useReleaseFormGuard";
import { useVersionUpdate } from "./useVersionUpdate";
import { VersionUpdateDialog } from "./VersionUpdateDialog";
import "./VersionUpdateNotice.css";

interface NoticeProps {
  currentVersion: string;
  platform: ReleasePlatform;
  onRefresh: () => void;
}

export function VersionUpdateNotice({ currentVersion, platform, onRefresh }: NoticeProps) {
  const { prompt, acknowledge, pending, error } = useVersionUpdate(currentVersion.trim(), platform);
  const editing = useReleaseFormGuard(!!prompt);
  if (!prompt || editing === null) return null;
  if (editing) return <div role="status" aria-label="系统更新" className="version-update-notice">
    <BellOutlined aria-hidden />
    {prompt.installed ? "更新说明待确认" : "发现新版本 " + platformRelease(prompt, platform).label}，保存或取消填写后再提示。
  </div>;

  return <VersionUpdateDialog
    key={prompt.version} release={prompt} platform={platform} history={prompt.history ?? []}
    pending={prompt.installed && pending} error={prompt.installed ? error : undefined}
    onConfirm={prompt.installed ? acknowledge : onRefresh}
  />;
}
