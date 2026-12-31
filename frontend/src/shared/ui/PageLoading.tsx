import { LoadingOutlined } from "@ant-design/icons";
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./PageLoading.css";

type Clock = { started?: number; active: number };
const LoadingClock = createContext<Clock | null>(null);

export function PageLoadingProvider({ children }: { children: ReactNode }) {
  const clock = useRef<Clock>({ active: 0 });
  return <LoadingClock.Provider value={clock.current}>{children}</LoadingClock.Provider>;
}

function useLoadingPhase(continuous: boolean) {
  const shared = useContext(LoadingClock);
  const clock = continuous ? shared : null;
  const [phase, setPhase] = useState<"waiting" | "visible" | "timeout">("waiting");
  useLayoutEffect(() => {
    const now = performance.now();
    if (clock) {
      clock.active++;
      clock.started ??= now;
    }
    const elapsed = now - (clock?.started ?? now);
    setPhase(elapsed >= 15000 ? "timeout" : elapsed >= 150 ? "visible" : "waiting");
    const show = elapsed < 150 ? window.setTimeout(() => setPhase("visible"), 150 - elapsed) : undefined;
    const timeout = elapsed < 15000 ? window.setTimeout(() => setPhase("timeout"), 15000 - elapsed) : undefined;
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(timeout);
      if (!clock) return;
      clock.active--;
      // 同一轮渲染从权限切到外壳、页面时，下一段加载沿用已经等待的时间。
      queueMicrotask(() => { if (!clock.active) clock.started = undefined; });
    };
  }, [clock]);
  return phase;
}

function LoadingContent({ message }: { message: string }) {
  return <>
    <LoadingOutlined className="page-loading__spinner" spin aria-hidden />
    <span>{message}</span>
  </>;
}

// 数据请求由所在面板处理错误和重试，不能在表单中触发整页刷新。
export function DetailLoading({ message, compact }: { message: string; compact?: boolean }) {
  return <div className={compact ? "page-loading page-loading--compact" : "page-loading page-loading--panel"} role="status" aria-label={message}>
    <div className="page-loading__content page-loading__detail">
      <LoadingContent message={message} />
    </div>
  </div>;
}

interface PageLoadingProps {
  immediate?: boolean;
  message?: string;
  area?: "screen" | "page" | "panel";
  wrap?: (status: React.ReactElement) => React.ReactElement;
}

export function PageLoading({ immediate = false, message = "正在打开…", area = "panel", wrap }: PageLoadingProps) {
  const phase = useLoadingPhase(area !== "panel");
  if (!immediate && phase === "waiting") return null;

  const status = <div className={`page-loading page-loading--${area}`} role="status">
    <div className="page-loading__content">
      {phase === "timeout" ? <>
        <span>加载超时，请检查网络后重试。</span>
        <button type="button" className="ui-button ui-button--primary" onClick={() => window.location.reload()}>重新加载</button>
      </> : <LoadingContent message={message} />}
    </div>
  </div>;
  return wrap ? wrap(status) : status;
}
