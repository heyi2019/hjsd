import { proofImagesPayload } from "@/shared/lib/proofImages";
import { formExtraOrUndefined } from "@/shared/lib/formExtra";

type RefundFields = {
  amount: string;
  pool_id?: number;
  proof_images?: string[];
  reason: string;
  form_extra?: Record<string, unknown>;
};

/** 日期由入口决定。零退款只退出库存，不提交上一次编辑留下的收款资料。 */
export function buildInventoryRefund(values: RefundFields, unlistedAt: string, eventId?: number) {
  const extra = formExtraOrUndefined(values.form_extra);
  return {
    amount: values.amount,
    occurred_on: unlistedAt.slice(0, 10),
    unlisted_at: unlistedAt,
    reason: values.reason.trim(),
    ...(extra && { form_extra: extra }),
    ...(Number(values.amount) > 0 && {
      pool_id: Number(values.pool_id),
      ...proofImagesPayload(values),
      ...(eventId != null && { offset_event_id: eventId }),
    }),
  };
}
