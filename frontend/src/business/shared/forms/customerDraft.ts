import type { ParticipantResolution } from "../../../shared/api/types/customers";

/** 构造客户档案草稿或指向已选档案的参与方。 */
export function buildCustomerDraft<Role extends string>(values: Record<string, unknown>, role: Role, consignment = false) {
  const prefix = consignment ? "dg_customer_" : "customer_";
  const draft = values.customer_input as { display_name?: string; source?: string; source_other?: string; extra_values?: Record<string, unknown> } | undefined;
  if (values.customer_mode === "new" && draft?.display_name?.trim()) {
    return { ...draft, display_name: draft.display_name.trim(), role,
      contact_name: values[consignment ? "dg_customer_contact" : "customer_contact_name"] as string | undefined,
      phone: values[`${prefix}phone`] as string | undefined, wechat: values[`${prefix}wechat`] as string | undefined,
      qq: values[`${prefix}qq`] as string | undefined, note: values[consignment ? "dg_note" : "note"] as string | undefined };
  }
  if (typeof values.customer_id === "number" && typeof values.customer_selected_name === "string") {
    const resolution: ParticipantResolution = { action: "USE", record_id: values.customer_id };
    return { display_name: values.customer_selected_name, role, resolution };
  }
  return undefined;
}
