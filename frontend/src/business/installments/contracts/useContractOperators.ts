import { useState } from "react";
import { installmentsApi } from "@/shared/api/installments.api";
import { normalizeError, type NormalizedError } from "@/shared/api/client";
import { appMessage } from "@/shared/ui/appFeedback";

export const operatorKey = (installmentId: number, operationKey: string) => JSON.stringify([installmentId, operationKey]);

/** 同一合约的不同动作可同时修改，各自维护提交状态与错误。 */
export function useContractOperators(load: () => Promise<void>) {
  const [operatorErrors, setOperatorErrors] = useState<Record<string, NormalizedError | null>>({});

  const updateOperationOperators = async (installmentId: number, operationKey: string, operatorUserIds: number[], original: number[]) => {
    const key = operatorKey(installmentId, operationKey);
    setOperatorErrors((current) => ({ ...current, [key]: null }));
    try {
      await installmentsApi.updateOperationOperators(installmentId, operationKey, operatorUserIds, original);
      appMessage.success("操作人已更新");
      await load();
    } catch (err) {
      setOperatorErrors((current) => ({ ...current, [key]: normalizeError(err) }));
    }
  };

  return {
    updateOperationOperators,
    operatorError: (installmentId: number, operation: string) => operatorErrors[operatorKey(installmentId, operation)],
  };
}
