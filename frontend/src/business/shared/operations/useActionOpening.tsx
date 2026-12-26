import { Skeleton } from "antd";
import { useLayoutEffect, useRef, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";

type Opening = { title: string; args: unknown[]; token: number; task: Promise<void> };

/** 操作同步启动已有请求会话。快请求直接展示业务内容，慢请求提供可取消的等待窗口。 */
export function useActionOpening(active: boolean) {
  const request = useRequestSession(active);
  const pending = useRef<Opening | null>(null);
  const [visible, setVisible] = useState<Opening | null>(null);
  useLayoutEffect(() => {
    setVisible(null);
    return () => { pending.current = null; };
  }, [active]);

  function track<Args extends unknown[]>(title: string, open: (...args: Args) => Promise<void>) {
    return (...args: Args) => {
      const previous = pending.current;
      if (previous?.title === title && request.isCurrent(previous.token)
        && previous.args.length === args.length && args.every((arg, i) => arg === previous.args[i])) return previous.task;
      const task = open(...args);
      const entry = { title, args, token: request.current(), task };
      pending.current = entry;
      const timer = window.setTimeout(() => {
        if (pending.current === entry && request.isCurrent(entry.token)) setVisible(entry);
      }, 90);
      const finish = () => {
        window.clearTimeout(timer);
        if (pending.current !== entry) return;
        pending.current = null;
        setVisible(null);
      };
      void task.then(finish, finish);
      return task;
    };
  }

  function cancel() {
    if (!visible || pending.current !== visible || !request.isCurrent(visible.token)) return;
    request.invalidate();
    pending.current = null;
    setVisible(null);
  }
  const feedback = active && visible && request.isCurrent(visible.token) &&
    <FeatureModal presentation="notice" open title={visible.title} onCancel={cancel} footer={null}>
      <div role="status">正在读取资料…</div>
      <Skeleton title={false} paragraph={{ rows: 3 }} />
    </FeatureModal>;
  return { request, track, feedback };
}
