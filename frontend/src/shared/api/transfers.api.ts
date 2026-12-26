import { postWithConfirmation } from "./idempotency";
import { api } from "./client";
import type { TransferResult } from "./types/finance";

export const transfersApi = {
  create: (data: Record<string, unknown>, key: string) =>
    postWithConfirmation<TransferResult>("/transfers", data, key, result => Boolean(result.transfer_id)),
  repair: (transferId: string, data: {
    counterpart_pool_id: number; reason: string; operator_user_ids?: number[]; included_in_count?: boolean;
  }) =>
    api.post<TransferResult>(`/transfers/${transferId}/repair`, data).then(r => r.data),
};
