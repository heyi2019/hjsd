import { normalizeError } from "@/shared/api/client";
import { appMessage } from "@/shared/ui/appFeedback";
import type { useContractModalState } from "./useContractModalState";

export type ContractActionContext = {
  modal: ReturnType<typeof useContractModalState>;
  load: () => Promise<void>;
};

/** 成功后刷新当前筛选结果，只有原弹窗仍打开时才回写表单和回执。 */
export async function runContractAction(
  { modal: { actionSession, write }, load }: ContractActionContext,
  target: string,
  submit: (session: number) => Promise<{ message: string; onCurrent: () => void }>,
) {
  const session = actionSession.current();
  await write.run(async () => {
    try {
      const { message, onCurrent } = await submit(session);
      appMessage.success(actionSession.isCurrent(session) ? message : `${target}：${message}`);
      if (actionSession.isCurrent(session)) onCurrent();
      await load();
    } catch (error) {
      if (actionSession.isCurrent(session)) throw error;
      appMessage.error(`${target}：${normalizeError(error).message}`);
    }
  });
}
