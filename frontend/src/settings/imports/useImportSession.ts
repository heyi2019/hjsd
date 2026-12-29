import { useRef, useState } from "react";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";
import { useLatestRequest } from "@/shared/hooks/useLatestRequest";

type Operation = "download" | "preview" | "execute";

/** 同一草稿重试复用写入键。换文件可中断预检，已发出的写入不能被新草稿替代。 */
export function useImportSession() {
  const draft = useIdempotencyDraft();
  const signature = useRef<string>();
  const request = useLatestRequest();
  const current = useRef<Operation | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  function start(action: Operation) {
    if (current.current) return null;
    current.current = action;
    setPending(action);
    return request.start();
  }
  function finish(token: number) {
    if (!request.isCurrent(token)) return;
    current.current = null;
    setPending(null);
  }
  function invalidate() {
    if (current.current === "execute") return;
    request.invalidate();
    current.current = null;
    setPending(null);
    draft.reset();
  }
  function key(version?: string) {
    if (signature.current !== version) draft.reset();
    signature.current = version;
    return draft.get().key;
  }
  return { pending, start, finish, invalidate, isCurrent: request.isCurrent,
    writing: () => current.current === "execute", busy: () => current.current !== null, key };
}
