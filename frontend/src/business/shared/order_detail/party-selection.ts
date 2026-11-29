import type { AccountExecutionCounterparty, AccountExecutionCustomer } from "../../../shared/api/types/account-execution";
import type { CustomerOption } from "../../../shared/api/customers.api";
import type { PartyAddition } from "./editing/editor-types";

export function buildCustomerOptions(existing: Pick<AccountExecutionCustomer, "id" | "display_name">[], customers: CustomerOption[]) {
  const customerIds = new Set(customers.map((item) => item.id).filter((id) => !Number.isNaN(id)));
  const seen = new Set<number>();
  const oldOptions = existing.flatMap((item) => {
    if (Number.isNaN(item.id) || seen.has(item.id)) return [];
    seen.add(item.id);
    return customerIds.has(item.id) ? [] : [{ value: item.id, label: item.display_name }];
  });
  return [...oldOptions, ...customers.map((item) => ({ value: item.id, label: `${item.customer_no} · ${item.display_name}` }))];
}

export function mergeCustomerSearch(current: CustomerOption[], rows: CustomerOption[], selected: Set<number>) {
  const rowIds = new Set(rows.map((row) => row.id).filter((id) => !Number.isNaN(id)));
  return [...current.filter((item) => selected.has(item.id) && !rowIds.has(item.id)), ...rows];
}

export function getPartySelectionDelta(previous: number[], next: number[]) {
  const previousIds = new Set(previous);
  const nextIds = new Set(next);
  return { added: next.filter((id) => !previousIds.has(id)), removed: previous.filter((id) => !nextIds.has(id)) };
}

export function groupCustomerIdsByRole(customers: Array<Pick<AccountExecutionCustomer, "id" | "role">>): Record<string, number[]> {
  const groups = new Map<string, Set<number>>();
  for (const customer of customers) {
    const ids = groups.get(customer.role) ?? new Set<number>();
    ids.add(customer.id);
    groups.set(customer.role, ids);
  }
  return Object.fromEntries([...groups].map(([role, ids]) => [role, [...ids]]));
}

export function resolvePartySelection(
  customers: AccountExecutionCustomer[], counterparties: AccountExecutionCounterparty[], drafts: PartyAddition[],
) {
  const customerIds = groupCustomerIdsByRole(customers);
  const counterpartyRoles = new Map<number, Set<string>>();
  for (const item of counterparties) {
    const roles = counterpartyRoles.get(item.id) ?? new Set<string>();
    roles.add(item.role);
    counterpartyRoles.set(item.id, roles);
  }
  for (const item of drafts) {
    if (item.entity_type === "customer") {
      const ids = customerIds[item.role] ?? [];
      customerIds[item.role] = item.operation === "remove" ? ids.filter((id) => id !== item.entity_id) : [...new Set([...ids, item.entity_id])];
    } else {
      const roles = counterpartyRoles.get(item.entity_id) ?? new Set<string>();
      if (item.operation === "remove") roles.delete(item.role);
      else roles.add(item.role);
      counterpartyRoles.set(item.entity_id, roles);
    }
  }
  return { customerIds, counterpartyIds: [...counterpartyRoles].filter(([, roles]) => roles.size > 0).map(([id]) => id) };
}
