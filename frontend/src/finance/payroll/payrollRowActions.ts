import type { PayrollRow } from "@/shared/api/payroll.api";

type Row = Pick<PayrollRow, "locked_at" | "payable" | "remaining">;

export function payrollRowActions(
  confirmed: boolean | undefined,
  permissions: { canManage: boolean; canPay: boolean },
) {
  const manage = permissions.canManage && !confirmed;
  return {
    showActions: manage || permissions.canPay,
    canEditRow: (row: Row) => manage && !row.locked_at,
    canPayRow: (row: Row) => permissions.canPay && !!row.locked_at
      && Number(row.payable) > 0 && Number(row.remaining) > 0,
  };
}
