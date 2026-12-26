import { normalizeError } from "@/shared/api/client";
import { formExtraOrUndefined } from "@/shared/lib/formExtra";
import { appMessage } from "@/shared/ui/appFeedback";
import type { useContractModalState } from "../hooks/useContractModalState";

export type ContractActionContext = {
  modal: ReturnType<typeof useContractModalState>;
  load: () => Promise<void>;
};

/** 放在原有业务字段后，保持待确认草稿的 JSON 字段顺序。 */
export function contractFields(values: Record<string, unknown>) {
  return {
    operator_user_ids: values.operator_user_ids as number[] | undefined,
    form_extra: formExtraOrUndefined(values.form_extra),
  };
}

/** 成功后刷新当前筛选结果，只有原弹窗仍打开时才回写表单和回执。 */
export async function runContractAction(
  { modal: { actionSession, requestDraft, write, setError, close }, load }: ContractActionContext,
  target: string,
  submit: (requestKey: string) => Promise<{ message: string; onCurrent?: () => void }>,
) {
  const session = actionSession.current();
  await write.run(async () => {
    setError(null);
    try {
      const { message, onCurrent } = await submit(requestDraft.get(session).key);
      appMessage.success(actionSession.isCurrent(session) ? message : `${target}：${message}`);
      if (actionSession.isCurrent(session)) {
        onCurrent?.();
        close();
      }
      await load();
    } catch (error) {
      const failure = normalizeError(error);
      if (actionSession.isCurrent(session)) setError(failure);
      else appMessage.error(`${target}：${failure.message}`);
    }
  });
}
