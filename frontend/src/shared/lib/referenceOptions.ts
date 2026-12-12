import type { EmployeeOption } from "../api/types/org";

export function activeEmployeeList<T extends { is_active: boolean }>(employees: readonly T[]): T[] {
  return employees.filter((employee) => employee.is_active);
}

export function activePoolList<T extends { status: string }>(pools: readonly T[]): T[] {
  return pools.filter((pool) => pool.status === "ACTIVE");
}

export function currentActiveEmployeeId(
  employees: readonly EmployeeOption[], username?: string | null, devUsername?: string | null,
): number | undefined {
  const find = (name: string) => employees.find((employee) => employee.is_active && employee.username === name)?.id;
  return (username ? find(username) : undefined) ?? (devUsername ? find(devUsername) : undefined);
}
