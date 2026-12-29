import { useEffect, useMemo, useState } from "react";
import projectVersion from "../../../../VERSION?raw";
import pcVersion from "../../../VERSION?raw";
import h5Version from "@h5/VERSION?raw";
import versionHistory from "virtual:version-history";
import { getReleaseReceipt, type ReleasePlatform } from "../../shared/api/versionHistory.api";
import { confirmPublishedCandidate, platformRelease, type PublishedVersionRecord } from "./versionHistory";

const displayVersion = (version: string) => `V${version.trim().replace(/^v/i, "")}`;
const { publishedVersions, currentCandidate } = versionHistory;

const clients = [
  { id: "pc", title: "PC 电脑端", version: displayVersion(pcVersion) },
  { id: "h5", title: "H5 手机端", version: displayVersion(h5Version) },
] as const;

function useConfirmedRelease(visible: boolean) {
  const [confirmedRecord, setConfirmedRecord] = useState<PublishedVersionRecord | null>(null);

  useEffect(() => {
    if (!visible || confirmedRecord || !currentCandidate || currentCandidate.version !== displayVersion(projectVersion)) return;
    let inFlight = false;
    const controller = new AbortController();
    const loadReceipt = async () => {
      if (controller.signal.aborted || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const receipt = await getReleaseReceipt(currentCandidate.version.slice(1), controller.signal);
        const record = confirmPublishedCandidate(currentCandidate, receipt);
        if (!controller.signal.aborted && record) {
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
      document.removeEventListener("visibilitychange", loadReceipt);
      controller.abort();
      clearInterval(timer);
    };
  }, [visible, confirmedRecord]);

  return confirmedRecord;
}

function clientHistory(releases: PublishedVersionRecord[], platform: ReleasePlatform) {
  return releases.map(record => platformRelease(record, platform)).filter(record => record.highlights.length);
}

export function useVersionHistory(visible: boolean, view: ReleasePlatform) {
  const confirmedRecord = useConfirmedRelease(visible);
  const histories = useMemo(() => {
    const releases = confirmedRecord
      ? [confirmedRecord, ...publishedVersions.filter(record => record.version !== confirmedRecord.version)]
      : publishedVersions;
    return { pc: clientHistory(releases, "pc"), h5: clientHistory(releases, "h5") };
  }, [confirmedRecord]);

  const cards = clients.map(client => {
    const latest = histories[client.id].find(record =>
      (client.id === "pc" ? record.pcVersion ?? record.version : record.h5Version) === client.version);
    return { ...client, updatedAt: latest && `${latest.date} ${latest.time.slice(0, 5)}` };
  });
  const awaitingConfirmation = Boolean(currentCandidate && !confirmedRecord && platformRelease(currentCandidate, view).highlights.length);
  return { cards, records: histories[view], awaitingConfirmation };
}
