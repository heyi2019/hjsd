import { useRef } from "react";
import { useIdempotencyDraft } from "@/shared/hooks/useIdempotencyDraft";

/** 同一表单会话内，按实际提交资料区分原稿重试与新建。 */
export function usePartyCreateKey() {
  const draft = useIdempotencyDraft();
  const previous = useRef<string | null>(null);
  return (session: number, payload: object) => {
    const signature = JSON.stringify(payload);
    if (previous.current !== signature) {
      draft.reset();
      previous.current = signature;
    }
    return draft.get(session).key;
  };
}
