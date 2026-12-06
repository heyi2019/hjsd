import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { FormInstance } from "antd";
import { currentDevUser } from "../../shared/api/client";
import { useSession } from "../../shared/state/session";
import type { Pool } from "../../shared/api/types/finance";
import type { EmployeeOption } from "../../shared/api/types/org";
import type { CashflowFormValues, CashflowTarget } from "./types";

/** 在切换订单或资料到达时初始化资金收支表单。 */
export function useCashflowDefaults({ form, target, pools, users, setError }: {
  form: FormInstance<CashflowFormValues>;
  target: CashflowTarget | null;
  pools: Pool[];
  users: EmployeeOption[];
  setError: Dispatch<SetStateAction<{ message: string; code?: string } | null>>;
}) {
  const { username } = useSession();
  const open = Boolean(target);

  useEffect(() => {
    if (target?.orderId == null) return;
    form.resetFields();
    form.setFieldsValue({ direction: "OUT" });
    setError(null);
  }, [form, target?.orderId]);

  useEffect(() => {
    const active = pools.filter((pool) => pool.status === "ACTIVE");
    const choice = active.find((pool) => pool.is_default) ?? (active.length === 1 ? active[0] : undefined);
    if (target && form.getFieldValue("pool_id") == null && !form.isFieldTouched("pool_id") && choice) {
      form.setFieldValue("pool_id", choice.id);
    }
  }, [form, pools, target]);

  useEffect(() => {
    if (!open || !users.length) return;
    const currentValue = form.getFieldValue("operator_user_ids");
    const isEmpty = currentValue == null || (Array.isArray(currentValue) && currentValue.length === 0);
    const devUsername = import.meta.env.DEV ? currentDevUser() : undefined;
    const currentEmployeeId = users.find((employee) => employee.is_active && employee.username === username)?.id
      ?? (devUsername ? users.find((employee) => employee.is_active && employee.username === devUsername)?.id : undefined);
    if (isEmpty && currentEmployeeId !== undefined) form.setFieldValue("operator_user_ids", [currentEmployeeId]);
  }, [form, open, target?.orderId, username, users]);
}
