import { useImperativeHandle, useRef, useState } from "react";
import type { ContractTableController } from "../hooks/useContractTableController";
import { useContractModalState, type OpenContract } from "../hooks/useContractModalState";
import { useContractPaymentActions } from "../hooks/useContractPaymentActions";
import { useContractDispositionActions } from "../hooks/useContractDispositionActions";
import { PayModal, SettleModal, WaiveModal, ExtendModal } from "./PaymentModals";
import { RecoverModal, DeliverModal, CancelModal, DefaultModal } from "./ContractModals";

const dialogs = {
  pay: PayModal, recover: RecoverModal, deliver: DeliverModal, cancel: CancelModal,
  settle: SettleModal, default: DefaultModal, waive: WaiveModal, extend: ExtendModal,
};

type Draft = {
  id: number;
  selection: Parameters<OpenContract>[0];
  initial?: Record<string, unknown>;
};

export type ContractModalController = ContractTableController & {
  modal: ReturnType<typeof useContractModalState>;
  initial?: Record<string, unknown>;
} & ReturnType<typeof useContractPaymentActions> & ReturnType<typeof useContractDispositionActions>;

export function ContractDialog({ table, draft, close }: {
  table: ContractTableController;
  draft: Draft;
  close: () => void;
}) {
  const modal = useContractModalState(draft.selection, table.active, close);
  const context = {
    modal,
    load: () => table.reloadAfterAction(draft.selection.action === "deliver" ? "deliver" : "balance"),
  };
  const payments = useContractPaymentActions(context, table.rows);
  const dispositions = useContractDispositionActions(context, table.setRecoveryReceipt);
  const Dialog = dialogs[draft.selection.action];
  return <Dialog controller={{ ...table, modal, initial: draft.initial, ...payments, ...dispositions }} />;
}

export function InstallmentModals({ controller }: { controller: ContractTableController }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const sequence = useRef(0);
  useImperativeHandle(controller.openRef, (): OpenContract => (selection, initial) => {
    setDraft({ id: ++sequence.current, selection, initial });
  }, []);
  return draft && <ContractDialog key={draft.id} table={controller} draft={draft} close={() => setDraft(null)} />;
}
