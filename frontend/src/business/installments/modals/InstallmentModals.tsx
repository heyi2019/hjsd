/** 分期合约动作弹窗组合。 */
import type { ContractTableController } from "../hooks/useContractTableController";
import { PayModal, SettleModal, WaiveModal, ExtendModal } from "./PaymentModals";
import { RecoverModal, DeliverModal, CancelModal, DefaultModal } from "./ContractModals";

export function InstallmentModals({ controller }: { controller: ContractTableController }) {
  return (
    <>
      <PayModal controller={controller} />
      <RecoverModal controller={controller} />
      <DeliverModal controller={controller} />
      <CancelModal controller={controller} />
      <SettleModal controller={controller} />
      <DefaultModal controller={controller} />
      <WaiveModal controller={controller} />
      <ExtendModal controller={controller} />
    </>
  );
}
