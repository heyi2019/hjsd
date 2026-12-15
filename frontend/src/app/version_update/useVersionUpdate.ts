import { useEffect, useRef, useState } from "react";
import versionHistory from "virtual:version-history";
import { confirmPublishedCandidate, type PublishedVersionRecord } from "../../settings/version_history/versionHistory";
import { getBackendVersion } from "../../shared/api/client";
import {
  acknowledgeRelease, getReleaseReceipt, getVersionUpdate, hasAcknowledgedRelease, type ReleasePlatform,
} from "../../shared/api/versionHistory.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

export type ReleasePrompt = PublishedVersionRecord & { installed: boolean };

async function installedRelease(record: PublishedVersionRecord, signal: AbortSignal): Promise<ReleasePrompt> {
  // 说明取自当前构建，避免下一次发布覆盖静态摘要。
  const { currentCandidate, publishedVersions } = versionHistory;
  const bundled = currentCandidate?.version === record.version
    ? currentCandidate : publishedVersions.find(row => row.version === record.version);
  const notes = bundled ?? await getVersionUpdate(record.version.slice(1), signal).catch(() => null);
  return {
    ...record, installed: true, h5Version: notes?.h5Version ?? null,
    highlights: notes?.highlights.length ? notes.highlights : [`系统已更新至 ${record.version}。`],
  };
}

/** AppShell 切换账号或终端时重新挂载，已确认缓存仅属于本次会话。 */
export function useVersionUpdate(current: string, platform: ReleasePlatform) {
  const [prompt, setPrompt] = useState<ReleasePrompt>();
  const confirmed = useRef(false);
  const action = useAsyncAction();
  const session = useRequestSession(prompt?.version);

  useEffect(() => {
    let active: AbortController | undefined;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      active?.abort();
      active = new AbortController();
      const { signal } = active;
      try {
        const version = (await getBackendVersion()).trim();
        if (signal.aborted || !/^\d+\.\d+\.\d+$/.test(version)) return;
        const installed = version === current;
        if (installed && confirmed.current) {
          setPrompt(undefined);
          return;
        }
        const receipt = await getReleaseReceipt(version, signal);
        if (signal.aborted) return;
        const release = confirmPublishedCandidate({ version: "V" + version, h5Version: null, highlights: [] }, receipt);
        if (!release) return;
        if (!installed) {
          setPrompt({ ...release, installed: false });
          return;
        }
        // 发布已确认，但个人状态暂不可用时仍要求本人确认。
        const read = await hasAcknowledgedRelease(version, platform, signal).catch(() => false);
        if (signal.aborted || confirmed.current) return;
        if (read) {
          confirmed.current = true;
          setPrompt(undefined);
          return;
        }
        const update = await installedRelease(release, signal);
        if (!signal.aborted && !confirmed.current) setPrompt(update);
      } catch {
        // 断网或发布未完成，保留已有提示，下一轮重试。
      }
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, 60_000);
    void check();
    return () => {
      active?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [current, platform]);

  function acknowledge() {
    if (!prompt?.installed) return;
    void action.run(async () => {
      const token = session.start();
      await acknowledgeRelease(current, platform);
      if (!session.isCurrent(token)) return;
      confirmed.current = true;
      setPrompt(undefined);
    });
  }

  return { prompt, acknowledge, pending: action.pending, error: action.error?.message };
}
