import { useEffect, useState } from "react";
import { weiboWorkbenchApi } from "@/shared/api/weiboWorkbench.api";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";
import { StatusTag } from "@/shared/ui/StatusTag";

export function AssistantStatus() {
  const [connected, setConnected] = useState<boolean | null>();
  const session = useLatestRequest();

  useEffect(() => {
    let timer: number | undefined;
    async function refresh() {
      window.clearTimeout(timer);
      if (document.hidden) {
        session.invalidate();
        return;
      }
      const { token, signal } = session.startRead();
      const status = await weiboWorkbenchApi.assistantStatus(signal).catch(() => null);
      if (!session.isCurrent(token)) return;
      setConnected(status);
      timer = window.setTimeout(refresh, 15000);
    }
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [session]);

  const label = connected === undefined ? "正在检查微博助手连接" : connected === null ? "微博助手连接状态未知"
    : connected ? "微博助手已连接" : "微博助手未连接";
  return <span role="status">
    <StatusTag status={label} label={label} color={connected ? "success" : connected === false ? "warning" : "default"} />
    {connected === false && <span>请在电脑上启动微博助手，登录同一账号并选择相同工作室。</span>}
  </span>;
}
