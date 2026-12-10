import { useEffect, useRef, useState } from "react";
import { getBackendVersion } from "../shared/api/client";
import { getReleaseReceipt, getVersionUpdate } from "../shared/api/versionHistory.api";
import { confirmPublishedCandidate } from "../settings/version_history/versionHistory";
import "./VersionUpdateNotice.css";

export function VersionUpdateNotice({ currentVersion, onRefresh }: { currentVersion: string; onRefresh: () => void }) {
  const [newVersion, setNewVersion] = useState<string | null>(null);
  const [highlights, setHighlights] = useState<string[]>([]);
  const dismissed = useRef<string | null>(null);
  const displayed = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    let sequence = 0;
    const controller = new AbortController();
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      const request = ++sequence;
      try {
        const version = (await getBackendVersion()).trim();
        if (!active || request !== sequence) return;
        if (version === currentVersion.trim()) {
          setNewVersion(null);
          setHighlights([]);
          displayed.current = null;
          return;
        }
        if (!/^\d+\.\d+\.\d+$/.test(version)) return;
        const receipt = await getReleaseReceipt(version, controller.signal);
        if (!active || request !== sequence || !confirmPublishedCandidate({ version: `V${version}`, h5Version: null, highlights: [] }, receipt)) return;
        if (dismissed.current === version) return;
        setNewVersion(version);
        if (displayed.current !== version) setHighlights([]);
        displayed.current = version;
        const update = await getVersionUpdate(version, controller.signal);
        if (active && request === sequence && dismissed.current !== version && update) setHighlights(update.highlights);
      } catch {
        // 网络不可用或发布未完成时不打扰，回到前台后再试。
      }
    };
    const onVisibility = () => { if (document.visibilityState === "visible") void check(); };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => void check(), 60_000);
    void check();
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [currentVersion]);

  if (!newVersion) return null;
  return <div className="version-update-notice" role="status" aria-label="系统更新">
    <div>
      <span>发现新版本，请先保存当前内容，再刷新页面。</span>
      {highlights.length > 0 && <details className="version-update-notice__details">
        <summary>查看更新内容</summary>
        <ul>{highlights.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul>
      </details>}
    </div>
    <div className="version-update-notice__actions">
      <button type="button" onClick={() => { dismissed.current = newVersion; setNewVersion(null); }}>稍后</button>
      <button type="button" onClick={onRefresh}>保存后刷新</button>
    </div>
  </div>;
}
