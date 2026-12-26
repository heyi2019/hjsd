import dayjs, { type Dayjs } from "dayjs";
import type { AccountExecutionEvent } from "../../../shared/api/types/account-execution";
import { formExtraOrUndefined } from "@/shared/lib/formExtra";

export type ListingInput = { platform_ids?: string; consignment_price?: string | null; listed_at?: Dayjs; operator_user_ids?: number[]; form_extra?: Record<string, unknown> };

export function newListing(values: ListingInput, startedAt: number) {
  const price = values.consignment_price ?? undefined;
  const listedAt = values.listed_at ?? dayjs(startedAt);
  return {
    event_type: "OPERATE",
    operation_type: "CONSIGNMENT",
    occurred_on: listedAt.format("YYYY-MM-DD"),
    operator_user_ids: values.operator_user_ids,
    form_extra: {
      ...formExtraOrUndefined(values.form_extra),
      consignment_platforms: [values.platform_ids],
      ...(price === undefined ? {} : { consignment_price: price }),
      listed_at: listedAt.format("YYYY-MM-DDTHH:mm"),
    },
  } as const;
}

export function editListing(event: AccountExecutionEvent, values: {
  platform: string; price?: string | null; listedAt: Dayjs; operatorIds?: number[];
}) {
  const extra: Record<string, unknown> = { ...(event.form_extra ?? {}), consignment_platforms: [values.platform] };
  if (values.price === "" || values.price == null) delete extra.consignment_price;
  else extra.consignment_price = values.price;
  const occurredAt = values.listedAt.format("YYYY-MM-DDTHH:mm:ss");
  const oldTime = event.occurred_at ?? "";
  const timeChanged = oldTime && dayjs(oldTime).format("YYYY-MM-DDTHH:mm") !== values.listedAt.format("YYYY-MM-DDTHH:mm");
  if (timeChanged) extra.listed_at = occurredAt;
  const operatorsChanged = JSON.stringify(values.operatorIds ?? []) !== JSON.stringify(event.operator_user_ids ?? []);
  return { profile: {}, expected_profile: {}, events: [{
    id: event.id, expected_amount: event.amount, amount: event.amount,
    note: event.note ?? null,
    expected: { note: event.note ?? null, form_extra: event.form_extra ?? {}, ...(timeChanged ? { occurred_at: oldTime } : {}), ...(operatorsChanged ? { operator_user_ids: event.operator_user_ids ?? [] } : {}) },
    form_extra: extra, ...(timeChanged ? { occurred_at: occurredAt } : {}), ...(operatorsChanged ? { operator_user_ids: values.operatorIds } : {}),
  }] };
}
