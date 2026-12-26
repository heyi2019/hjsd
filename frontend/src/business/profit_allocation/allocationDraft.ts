import type { RemainderRecipient } from "@/shared/api/types/profitAllocation";
import type { AllocationFormRow } from "./allocationHelpers";

export function configuredRecipients(rows: AllocationFormRow[] | undefined, savedRemainderRecipient?: RemainderRecipient | null) {
  const people = (rows ?? []).flatMap((row): RemainderRecipient[] => {
    const kind = row.allocation_type;
    return kind && kind !== "COMPANY" ? (row.employee_ids ?? []).map((id) => ({ allocation_type: kind, user_id: id })) : [];
  });
  const saved = savedRemainderRecipient && people.find((person) => person.allocation_type === savedRemainderRecipient.allocation_type && person.user_id === savedRemainderRecipient.user_id);
  return saved ? [...people.filter((person) => person !== saved), saved] : people;
}

export function updateRecipients(people: RemainderRecipient[], row: AllocationFormRow | undefined, employeeIds: number[]) {
  const kind = row?.allocation_type;
  if (!kind || kind === "COMPANY") return people;
  const previous = new Set(row.employee_ids);
  const selected = new Set(employeeIds);
  // 重复编号沿用最后出现的位置，保留余数归属顺序。
  const added = new Set<number>();
  for (const id of employeeIds) {
    if (previous.has(id)) continue;
    added.delete(id);
    added.add(id);
  }
  const next = people.filter(item =>
    item.allocation_type !== kind || (selected.has(item.user_id) && !added.has(item.user_id)));
  for (const userId of added) next.push({ allocation_type: kind, user_id: userId });
  return next;
}

export function markAllocationEdit(
  people: RemainderRecipient[], inputs: Record<number, "rate" | "amount">,
  row: AllocationFormRow | undefined, rowIndex: number, input: "rate" | "amount",
) {
  const kind = row?.allocation_type;
  const lastId = row?.employee_ids?.[row.employee_ids.length - 1];
  const nextInputs = { ...inputs, [rowIndex]: input };
  if (!kind || kind === "COMPANY" || lastId == null) return { people, inputs: nextInputs };
  const others = people.filter(item => item.allocation_type !== kind || item.user_id !== lastId);
  return { people: [...others, { allocation_type: kind, user_id: lastId }], inputs: nextInputs };
}

export function allocationSubmission(
  rows: AllocationFormRow[],
  editedInputs: Record<number, "rate" | "amount">,
  configuredPeople: RemainderRecipient[],
) {
  const amountsChanged = Object.values(editedInputs).some((input) => input === "amount");
  const ratesChanged = Object.values(editedInputs).some((input) => input === "rate");
  const payloadRows = rows.map((item) => ({
    allocation_type: item.allocation_type,
    employee_ids: item.employee_ids ?? [],
    role: item.role ?? "OWNER",
    allocation_rate: item.allocation_rate?.trim() || null,
    allocation_amount: item.allocation_amount?.trim() || null,
  }));
  const selected = new Map<AllocationFormRow["allocation_type"], Set<number>>();
  for (const row of payloadRows) {
    const ids = selected.get(row.allocation_type) ?? new Set<number>();
    for (const id of row.employee_ids) ids.add(id);
    selected.set(row.allocation_type, ids);
  }
  let last: RemainderRecipient | undefined;
  for (let i = configuredPeople.length - 1; i >= 0; i--) {
    const person = configuredPeople[i];
    if (selected.get(person.allocation_type)?.has(person.user_id)) {
      last = person;
      break;
    }
  }
  return { amountsChanged, ratesChanged, payloadRows, last };
}
