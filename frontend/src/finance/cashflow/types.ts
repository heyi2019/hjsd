import type { Account } from "../../shared/api/types/accounts";
import type { Pool } from "../../shared/api/types/finance";
import type { EmployeeOption } from "../../shared/api/types/org";
import type { ReactNode } from "react";
import type { Order } from "../../shared/api/types/orders";

export type CashflowTarget = {
  orderId: number;
  orderNo: string;
  account?: Account;
  order?: Order;
};

export type CashflowFormValues = {
  direction?: "IN" | "OUT";
  amount: string;
  pool_id?: number;
  note: string;
  operator_user_ids?: number[];
  form_extra?: Record<string, unknown>;
  proof_images?: string[];
};

export type CashflowModalProps = {
  target: CashflowTarget | null;
  pools: Pool[];
  users?: EmployeeOption[];
  showOperator?: boolean;
  showDetails?: boolean;
  summary?: ReactNode;
  onClose: () => void;
  /** 回调始终收到实际写入的订单，便于刷新对应详情。 */
  onCreated: (target: CashflowTarget) => void | Promise<void>;
};
