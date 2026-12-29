import { EditOutlined, MergeOutlined, StopOutlined, UnlockOutlined } from "@ant-design/icons";
import { useState } from "react";
import { H5ActionMenu, type H5Action } from "@h5/shared/ui/H5Actions";
import { partyStatusConfirmation } from "@/customers/shared/partyStatus";
import type { Counterparty, Customer } from "@/shared/api/types/customers";
import { useSession } from "@/shared/state/session";
import { ConfirmDialog } from "@/shared/ui/modals/ConfirmDialog";

export function H5PartyActions<T extends Customer | Counterparty>({ party, onEdit, onMerge, onChangeStatus }: {
  party: T;
  onEdit: (row: T) => void;
  onMerge: (row: T) => void;
  onChangeStatus: (row: T) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const { can } = useSession();
  if (party.status === "MERGED") return null;

  const customer = "customer_no" in party;
  const active = party.status === "ACTIVE";
  const { permission, ...confirmation } = partyStatusConfirmation(party);
  const actions: H5Action[] = [];
  if (active || !customer) {
    actions.push({ key: "edit", icon: <EditOutlined aria-hidden />, label: "编辑", permission: customer ? "customer.update" : "counterparty.update",
      disabled: !active, run: () => onEdit(party) });
  }
  actions.push(
    { key: "merge", icon: <MergeOutlined aria-hidden />, label: "合并", permission: customer ? "customer.merge" : "counterparty.merge",
      disabled: !active, run: () => onMerge(party) },
    { key: "status", icon: active ? <StopOutlined aria-hidden /> : <UnlockOutlined aria-hidden />,
      label: active ? "拉黑" : "解除拉黑", permission, danger: active, run: () => setConfirming(true) },
  );

  return <>
    <H5ActionMenu actions={actions} />
    <ConfirmDialog {...confirmation} open={confirming && can(permission)} onCancel={() => setConfirming(false)}
      onConfirm={async () => {
        await onChangeStatus(party);
        setConfirming(false);
      }} />
  </>;
}
