import type { AccountExecutionDetail } from "../../../shared/api/types/account-execution";

export function assertExecutionAccount(detail: Pick<AccountExecutionDetail, "account">, accountId: number, context: "库存" | "订单") {
  if (detail.account.id !== accountId) throw new Error(`账号详情与当前${context}不一致，请刷新后重试`);
}
