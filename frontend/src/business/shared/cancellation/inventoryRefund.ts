import { hasRefund, refundFunds } from "./refundRules";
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
    ...refundFunds(values.amount, values),
    ...(hasRefund(values.amount) && eventId != null && { offset_event_id: eventId }),
  };
}
