import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { useBranding } from "@/shared/state/branding";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { BellOutlined, CheckCircleFilled, ReloadOutlined } from "@ant-design/icons";
import { Alert } from "antd";
import { useState } from "react";
import { platformRelease, type PublishedVersionRecord } from "../../settings/version_history/versionHistory";
import type { ReleasePlatform } from "../../shared/api/versionHistory.api";
import type { ReleasePrompt } from "./useVersionUpdate";

interface DialogProps {
  release: ReleasePrompt;
  platform: ReleasePlatform;
  history: PublishedVersionRecord[];
  pending: boolean;
  error?: string;
  onConfirm: () => void;
}

export function VersionUpdateDialog({ release, platform, history, pending, error, onConfirm }: DialogProps) {
  const { name } = useBranding();
  const [expanded, setExpanded] = useState(false);
  const { installed } = release;
  const { version, label, date, time, highlights } = platformRelease(release, platform);
  const previous = history.filter(row => row.version !== version)
    .map(row => platformRelease(row, platform)).filter(row => row.highlights.length);
  const showHistory = installed && previous.length > 0;
  const confirmLabel = installed ? "我知道了" : "立即刷新";
  return <FeatureModal presentation="notice" open centered width={512} closable={false} maskClosable={false} keyboard={false}
    zIndex={2100} wrapClassName="release-prompt"
    okText={confirmLabel}
    okButtonProps={{ "aria-label": confirmLabel, icon: installed ? undefined : <ReloadOutlined aria-hidden /> }}
    confirmLoading={pending} onOk={onConfirm}
    cancelText={expanded ? "收起历史记录" : "查看完整更新记录"}
    cancelButtonProps={{ type: "link", "aria-expanded": expanded }}
    onCancel={() => setExpanded(value => !value)}
    footer={(_, { CancelBtn, OkBtn }) => <div className="release-prompt__actions">
      {showHistory && <CancelBtn />}
      <OkBtn />
    </div>}
    title={<span className="release-prompt__heading">
      {installed ? <CheckCircleFilled aria-hidden /> : <BellOutlined aria-hidden />}
      {installed ? name + " 已更新" : "发现新版本"}
    </span>}>
    <div className="release-prompt__content">
      <div className="release-prompt__meta">
        <strong>{label}</strong>
        <time>{date} {time.slice(0, 5)}</time>
      </div>
      {installed ? <>
        <h3>本次更新</h3>
        <ol>{highlights.map((line, i) => <li key={i}>{line}</li>)}</ol>
        {expanded && showHistory && <section aria-label="历史版本">
          {previous.map(row => <H5Disclosure key={row.version}
            summary={<>{row.label}　{row.date}</>}>
            <ol>{row.highlights.map((line, i) => <li key={i}>{line}</li>)}</ol>
          </H5Disclosure>)}
        </section>}
      </> : <p>新版本已发布。刷新后将加载最新页面，并显示本次更新说明。</p>}
    </div>
    {error && <Alert type="error" message={error} />}
  </FeatureModal>;
}
