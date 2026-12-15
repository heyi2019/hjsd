import type { PartyContacts } from "@/shared/api/types/customers";

export const partyContactFields = [
  { key: "contact_name", label: "联系人", inputLabel: "联系人" },
  { key: "phone", label: "手机", inputLabel: "手机号" },
  { key: "wechat", label: "微信", inputLabel: "微信号" },
  { key: "qq", label: "QQ", inputLabel: "QQ" },
] as const satisfies readonly { key: keyof PartyContacts; label: string; inputLabel: string }[];

/** 只提交表单里的联系方式。隐藏的字段仍沿用原来的 undefined 语义。 */
export function partyContactsFromForm(values: Record<string, unknown>): PartyContacts {
  return Object.fromEntries(partyContactFields.map(({ key }) => [key, values[key] as PartyContacts[typeof key]]));
}

export function partyContactInitialValues(contacts: PartyContacts) {
  return Object.fromEntries(partyContactFields.map(({ key }) => [key, contacts[key] ?? ""]));
}
