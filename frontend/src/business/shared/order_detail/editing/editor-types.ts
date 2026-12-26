import type { Form } from "antd";
import type { OrderOperationDraft } from "../OrderDetail.shared";
import type { AccountExecutionEvent } from "../../../../shared/api/types/account-execution";
import type { Account } from "../../../../shared/api/types/accounts";
import type { EmployeeOption } from "../../../../shared/api/types/org";
import type { Pool } from "../../../../shared/api/types/finance";
import type { NormalizedError } from "../../../../shared/api/client";
import type { ManualCashflowDraft } from "./cashflow-drafts";

export type EventDraft = {
  id: number;
  expected_amount: string;
  amount: string;
  note: string | null;
  occurred_at: string;
  operator_user_ids?: number[];
  form_extra?: Record<string, unknown>;
};

export type OperationDraft = OrderOperationDraft;
export type OrderDraft = {
  order_id: number;
  manualCashflows?: Record<string, ManualCashflowDraft>;
  occurred_at: string;
  note: string;
  form_extra: Record<string, unknown>;
};

export type PartyAddition = {
  entity_type: "customer" | "counterparty";
  entity_id: number;
  role: string;
  display_name?: string;
  operation?: "add" | "remove";
};

export interface OrderDetailEditor {
  editingAccount: Account | null;
  inlineEditId: number | null;
  eventDrafts: Record<number, EventDraft>;
  updateEventDraft: (event: AccountExecutionEvent, changes: { amount?: string; note?: string | null; occurred_at?: string; form_extra?: Record<string, unknown>; operator_user_ids?: number[] }) => void;
  operationDrafts: Partial<Record<string, OperationDraft>>;
  updateOperationDraft: (key: string, changes: Partial<OperationDraft>) => void;
  addOperationDraft: (operationType: NonNullable<OperationDraft["operation_type"]>) => void;
  removeOperationDraft: (key: string) => void;
  updateEditingAccount: (changes: Partial<Account>) => void;
  orderDrafts: Record<number, OrderDraft>;
  updateOrderDraft: (orderId: number, changes: Partial<Omit<OrderDraft, "order_id">>) => void;
  partyDrafts: Record<number, PartyAddition[]>;
  updatePartyDraft: (orderId: number, addition: PartyAddition) => void;
  employees: EmployeeOption[];
  pools: Pool[];
  employeeError: unknown;
  poolError: unknown;
  retryEmployees: () => Promise<EmployeeOption[]>;
  retryPools: () => Promise<Pool[]>;
  ensureEmployees: () => Promise<EmployeeOption[]>;
  invEditExtraForm: ReturnType<typeof Form.useForm>[0];
  savingAccount: boolean;
  saveError: NormalizedError | null;
  prepareEditor: () => Promise<void>;
  openEditor: (account: Account, isCurrent?: () => boolean, prepared?: Promise<void>) => Promise<boolean>;
  cancelPendingOpen: () => void;
  isSaving: () => boolean;
  cancelInlineEdit: () => void;
  saveInline: () => Promise<void>;
}
