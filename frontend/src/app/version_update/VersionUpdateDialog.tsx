import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { H5Disclosure } from "@h5/shared/ui/H5Disclosure";
import { BellOutlined, CheckCircleFilled, ReloadOutlined } from "@ant-design/icons";
import { Alert, Segmented } from "antd";
import { useState } from "react";
import { releaseLines, type PublishedVersionRecord } from "../../settings/version_history/versionHistory";
import type { ReleasePlatform } from "../../shared/api/versionHistory.api";
import type { ReleasePrompt } from "./useVersionUpdate";

interface DialogProps {
  platform: ReleasePlatform;
  release: ReleasePrompt;
  history: PublishedVersionRecord[];
  pending: boolean;
  error?: string;
  onConfirm: () => void;
}

export function VersionUpdateDialog({ release, history, pending, error, onConfirm, platform }: DialogProps) {
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState(platform);
  const { version, installed, h5Version, date, time, highlights } = release;
  const h5 = selected === "h5" && !!h5Version;
  const previous = history.filter(row => row.version !== version && (!h5 || row.h5Version));
  const showHistory = installed && previous.length > 0;
  const updates = h5Version ? releaseLines(highlights, h5) : highlights;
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
      {installed ? "宜游轩 ERP 已更新" : "发现新版本"}
    </span>}>
    <div className="release-prompt__content">
      <div className="release-prompt__meta">
        {installed && h5Version ? <Segmented aria-label="切换更新说明" value={selected}
          options={[{ value: "pc", label: version }, { value: "h5", label: "H5 " + h5Version }]}
          onChange={setSelected} /> : <strong>{version}</strong>}
        <time>{date} {time.slice(0, 5)}</time>
      </div>
      {installed ? <>
        <h3 aria-live="polite">{h5 ? "H5 本次更新" : "本次更新"}</h3>
        <ul>{updates.map((line, i) => <li key={i}>{line}</li>)}</ul>
        {expanded && showHistory && <section aria-label="历史版本">
          {previous.map(row => <H5Disclosure key={row.version}
            summary={<>{h5 ? "H5 " + row.h5Version + " · " : ""}{row.version}　{row.date}</>}>
            <ul>{releaseLines(row.highlights, h5).map((line, i) => <li key={i}>{line}</li>)}</ul>
          </H5Disclosure>)}
        </section>}
      </> : <p>新版本已发布。刷新后将加载最新页面，并显示本次更新说明。</p>}
    </div>
    {error && <Alert type="error" message={error} />}
  </FeatureModal>;
}
