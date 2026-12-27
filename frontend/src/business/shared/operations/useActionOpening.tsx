import { Skeleton } from "antd";
import { type MutableRefObject, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";

type Opening = { title: string; args: unknown[]; token: number; task: Promise<void> };

type ShowOpening = (entry: Opening | null) => void;

// 等待提示独立更新，展开中的订单详情和整张台账不参与这两次渲染。
function OpeningFeedback({ display, pending, request }: {
  display: MutableRefObject<ShowOpening | null>;
  pending: MutableRefObject<Opening | null>;
  request: ReturnType<typeof useRequestSession>;
}) {
  const [visible, setVisible] = useState<Opening | null>(null);
  useImperativeHandle(display, () => setVisible, []);
  if (!visible || !request.isCurrent(visible.token)) return null;
  function cancel() {
    if (!visible || pending.current !== visible || !request.isCurrent(visible.token)) return;
    request.invalidate();
  }
  return (
    <FeatureModal presentation="notice" open title={visible.title} onCancel={cancel} footer={null}>
      <div role="status">正在读取资料…</div>
      <Skeleton title={false} paragraph={{ rows: 3 }} />
    </FeatureModal>
  );
}

/** 同步启动请求并显示可取消的反馈，不延迟业务内容渲染。 */
export function useActionOpening(active: boolean) {
  const session = useRequestSession(active);
  const pending = useRef<Opening | null>(null);
  const display = useRef<ShowOpening | null>(null);
  // 售出等操作由独立弹窗打开，父列表不会重新渲染，需同时撤下上一个等待提示。
  const request = useMemo(() => ({
    ...session,
    invalidate() {
      session.invalidate();
      pending.current = null;
      display.current?.(null);
    },
  }), [session]);
  useLayoutEffect(() => () => { pending.current = null; }, [active]);

  function track<Args extends unknown[]>(title: string, open: (...args: Args) => Promise<void>) {
    return (...args: Args) => {
      const previous = pending.current;
      if (previous?.title === title && request.isCurrent(previous.token)
        && previous.args.length === args.length && args.every((arg, i) => arg === previous.args[i])) return previous.task;
      const task = open(...args);
      const entry = { title, args, token: request.current(), task };
      pending.current = entry;
      display.current?.(entry);
      const finish = () => {
        if (pending.current !== entry) return;
        pending.current = null;
        display.current?.(null);
      };
      void task.then(finish, finish);
      return task;
    };
  }

  const feedback = active && <OpeningFeedback display={display} pending={pending} request={request} />;
  return { request, track, feedback };
}
