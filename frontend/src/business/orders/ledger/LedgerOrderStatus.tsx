import { StatusTag } from "../../../shared/ui/StatusTag";

export function LedgerOrderStatus({ status }: { status: string }) {
  return <StatusTag status={status} optionSet="ORDER_STATUS"
    color={status === "COMPLETED" ? "green" : status === "ACTIVE" ? "blue" : undefined} />;
}
