type DepositAction = "post" | "update" | "release" | "loss" | "link";

export function depositPermission<Action extends DepositAction>(action: Action, ledger?: string | null) {
  return ledger === "STUDIO" ? `deposit.${action}.studio` as const : `deposit.${action}` as const;
}
