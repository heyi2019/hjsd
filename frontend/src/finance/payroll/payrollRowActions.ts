import type { PayrollRow } from "@/shared/api/payroll.api";

type Row = Pick<PayrollRow, "locked_at" | "payable" | "remaining"> & { placeholder?: boolean };

export function payrollRowActions(
  confirmed: boolean | undefined,
  permissions: { canManage: boolean; canPay: boolean; canConfirm: boolean },
) {
  // 只有旧接口未返回批次标记时，才保留原单人结算入口。
  const legacy = confirmed === undefined;
  const manage = permissions.canManage && !confirmed;
  const settle = permissions.canConfirm && legacy;
  return {
    showActions: manage || permissions.canPay || settle,
    canEditRow: (row: Row) => manage && !row.locked_at,
    canPayRow: (row: Row) => permissions.canPay && (legacy || !!row.locked_at)
      && Number(row.payable) > 0 && Number(row.remaining) > 0,
    canSettleRow: (row: Row) => settle && !row.placeholder && !row.locked_at && Number(row.payable) === 0,
  };
}
