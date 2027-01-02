import { inboxHeadStart } from "../../workbench/notifications/inboxEntry";
import { onForegroundReturn } from "../../shared/reload/foregroundReturn";
import { useEffect, useRef, useState } from "react";
import { confirmPublishedCandidate, platformRelease, type PublishedVersionRecord } from "../../settings/version_history/versionHistory";
import { getBackendVersion } from "../../shared/api/client";
import {
  acknowledgeRelease, getReleaseReceipt, getVersionUpdate, hasAcknowledgedRelease, type ReleasePlatform,
} from "../../shared/api/versionHistory.api";
import { useAsyncAction } from "../../shared/hooks/useAsyncAction";
import { useRequestSession } from "../../shared/hooks/useLatestRequest";

export type ReleasePrompt = PublishedVersionRecord & { installed: boolean; history?: PublishedVersionRecord[] };

async function installedRelease(record: PublishedVersionRecord, signal: AbortSignal): Promise<ReleasePrompt | null> {
  // 说明取自当前构建，避免下一次发布覆盖静态摘要。
  // 仅未确认的已安装版本需要历史记录。静态资源不可用时仍按版本请求摘要。
  const history = await import("virtual:version-history").then(module => module.default).catch(() => null);
  const currentCandidate = history?.currentCandidate;
  const publishedVersions = history?.publishedVersions ?? [];
  const bundled = currentCandidate?.version === record.version
    ? currentCandidate : publishedVersions.find(row => row.version === record.version);
  const notes = bundled ?? await getVersionUpdate(record.version.slice(1), signal).catch(() => null);
  if (!notes) return null;
  return {
    ...record, installed: true, history: publishedVersions, pcVersion: notes.pcVersion, h5Version: notes.h5Version,
    highlights: notes.highlights,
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
          const notes = await getVersionUpdate(version, signal).catch(() => null);
          // 仅凭 ERP 发布凭据无法判断本端是否有变更，摘要暂缺时等下一次校验。
          if (signal.aborted || !notes) return;
          const next = { ...release, ...notes, installed: false };
          setPrompt(platformRelease(next, platform).highlights.length ? next : undefined);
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
        if (signal.aborted || confirmed.current || !update) return;
        if (!platformRelease(update, platform).highlights.length) {
          confirmed.current = true;
          setPrompt(undefined);
          return;
        }
        setPrompt(update);
      } catch {
        // 断网或发布未完成，保留已有提示，下一轮重试。
      }
    };
    const stopForeground = onForegroundReturn(check);
    const timer = window.setInterval(check, 60_000);
    // 仅首次版本探测复用收件箱的有界等待，断线恢复和前台检查仍立即执行。
    const wait = inboxHeadStart();
    let mounted = true;
    if (wait) void wait.then(() => { if (mounted && !active) void check(); });
    else void check();
    return () => {
      mounted = false;
      active?.abort();
      window.clearInterval(timer);
      stopForeground();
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
