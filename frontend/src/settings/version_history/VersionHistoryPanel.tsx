import { H5DisclosureGroup } from "@h5/shared/ui/H5Disclosure";
import { DesktopOutlined, MobileOutlined } from "@ant-design/icons";
import { Typography } from "antd";
import { ListCard } from "@/shared/ui/lists/ListCard";
import { useEffect, useState } from "react";
import projectVersion from "../../../../VERSION?raw";
import pcVersion from "../../../VERSION?raw";
import h5Version from "@h5/VERSION?raw";
import { useH5Viewport } from "@h5/shared/hooks/useH5Viewport";
import versionHistory from "virtual:version-history";
import { getReleaseReceipt } from "../../shared/api/versionHistory.api";
import { confirmPublishedCandidate, platformRelease, type PublishedVersionRecord } from "./versionHistory";
import "./VersionHistoryPanel.css";

const displayVersion = (version: string) => `V${version.trim().replace(/^v/i, "")}`;
const { publishedVersions, currentCandidate } = versionHistory;

export function VersionHistoryPanel({ visible = true }: { visible?: boolean } = {}) {
  const mobile = useH5Viewport();
  const [confirmedRecord, setConfirmedRecord] = useState<PublishedVersionRecord | null>(null);

  useEffect(() => {
    if (!visible || confirmedRecord || !currentCandidate || currentCandidate.version !== displayVersion(projectVersion)) return;
    let active = true;
    let inFlight = false;
    const controller = new AbortController();
    const loadReceipt = async () => {
      if (!active || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const receipt = await getReleaseReceipt(currentCandidate.version.slice(1), controller.signal);
        const record = confirmPublishedCandidate(currentCandidate, receipt);
        if (active && record) {
          setConfirmedRecord(record);
          clearInterval(timer);
        }
      } catch {
        // 未获取到凭据时保留旧记录，稍后重试，不推测发布时间。
      } finally {
        inFlight = false;
      }
    };
    const timer = setInterval(() => void loadReceipt(), 10_000);
    document.addEventListener("visibilitychange", loadReceipt);
    void loadReceipt();
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", loadReceipt);
      controller.abort();
      clearInterval(timer);
    };
  }, [visible, confirmedRecord]);

  const releases = confirmedRecord
    ? [confirmedRecord, ...publishedVersions.filter((record) => record.version !== confirmedRecord.version)]
    : publishedVersions;
  const records = releases.map(record => platformRelease(record, mobile ? "h5" : "pc"))
    .filter(record => record.highlights.length);
  const awaitingConfirmation = Boolean(currentCandidate && !confirmedRecord &&
    platformRelease(currentCandidate, mobile ? "h5" : "pc").highlights.length);

  return (
    <div className="ui-stack version-history">
      <ListCard className="settings-record-card" headingLevel={2} title="当前版本">
        <section className="version-history__current" aria-label="当前版本">
          <div className="version-history__version">
            <DesktopOutlined aria-hidden className="version-device" />
            <span>PC 电脑端</span>
            <strong>{displayVersion(pcVersion)}</strong>
            <small>电脑端版本</small>
          </div>
          <div className="version-history__version version-history__version--h5">
            <MobileOutlined aria-hidden className="version-device" />
            <span>H5 手机端</span>
            <strong>{displayVersion(h5Version)}</strong>
            <small>手机端独立版本</small>
          </div>
        </section>
      </ListCard>
      <ListCard className="settings-record-card" headingLevel={2} title="发布记录">
        {awaitingConfirmation && <Typography.Text type="secondary">当前版本的发布记录尚未确认</Typography.Text>}
        {records.length ? <H5DisclosureGroup mobile={mobile} className="version-history__list"
          ghost desktopOpenKey={records[0].version}
          items={records.map((record, index) => ({
            key: record.version,
            label: <div className="version-history__record-title">
              <div className="version-history__record-version">
                <strong>{record.label}</strong>
                {index === 0 && !awaitingConfirmation && <span className="version-history__latest">最近发布</span>}
              </div>
              <time dateTime={`${record.date}T${record.time}+08:00`}>{record.date} {record.time.slice(0, 5)}</time>
            </div>,
            children: <ol className="version-history__details">{record.highlights.map((item, itemIndex) =>
              <li key={`${record.version}-${itemIndex}`}>{item}</li>)}</ol>,
          }))}
        /> : <Typography.Text type="secondary">暂无已发布记录</Typography.Text>}
      </ListCard>
    </div>
  );
}
