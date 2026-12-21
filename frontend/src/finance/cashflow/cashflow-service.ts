import { orderCashflowsApi } from "../../shared/api/orderCashflows.api";
import { proofImagesPayload } from "../../shared/lib/proofImages";
import type { CashflowFormValues } from "./types";

export async function createOrderCashflow(orderId: number, values: CashflowFormValues, key: string, occurredOn: string): Promise<void> {
  const direction = values.direction;
  if (direction !== "IN" && direction !== "OUT") throw new Error("请选择有效的资金流向");
  await orderCashflowsApi.create(orderId, {
    pool_id: values.pool_id,
    occurred_on: occurredOn,
    direction,
    // 当前业务只区分收入/支出，后台分类统一落 OTHER；后续需要细分类别时再扩展表单。
    category: "OTHER",
    amount: values.amount,
    note: values.note,
    ...(values.operator_user_ids?.length ? { operator_user_ids: values.operator_user_ids } : {}),
    ...(values.form_extra ? { form_extra: values.form_extra } : {}),
    ...proofImagesPayload(values as unknown as Record<string, unknown>),
  }, key);
}
