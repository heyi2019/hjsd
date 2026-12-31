import { useEffect, useState } from "react";
import { Spin } from "antd";
import { useSession } from "@/shared/state/session";
import { useRequestSession } from "@/shared/hooks/useLatestRequest";
import { useAsyncAction } from "@/shared/hooks/useAsyncAction";
import { normalizeError } from "@/shared/api/client";
import type { NotificationItem } from "@/shared/api/types/common";
import { ordersApi } from "@/shared/api/orders-api/orders";
import type { AccountExecutionDetail } from "@/shared/api/types/account-execution";
import { depositsApi } from "@/shared/api/deposits.api";
import type { Deposit } from "@/shared/api/types/finance";
import { FeatureModal } from "@/shared/ui/modals/FeatureModal";
import { OrderConsignmentModal } from "@/business/shared/ledgerForms";
import { ReleaseModal } from "@/finance/deposits/DepositSettlementModals";
import { useDepositSettlementActions } from "@/finance/deposits/useDepositSettlementActions";
import { useFinanceStaff } from "@/finance/controller/useFinanceResources";
import { depositPermission } from "@/finance/deposits/depositPermission";
import { useContractTableController } from "@/business/installments/hooks/useContractTableController";
import { ContractDialog } from "@/business/installments/modals/InstallmentModals";
import { FollowupHistory } from "@/business/installments/components/ContractFollowups";
import { today } from "@/shared/lib/format";

type Props = { item: NotificationItem; action: "pay" | "follow" | "list" | "release"; onClose: () => void };

function TaskStatus({ close, error }: { close: () => void; error?: string }) {
  return <FeatureModal open presentation="notice" title="办理提醒" onCancel={close} footer={null}>
    {error ? <div role="alert">{error}</div> : <Spin aria-label="正在核对业务状态" />}
  </FeatureModal>;
}

function ContractTask({ item, action, onClose: close }: Props) {
  const table = useContractTableController({ instNo: item.contract_no!, dateRange: null, reloadKey: 0 });
  const contract = table.rows.find(row => row.inst_no === item.contract_no);
  const { dataOwnerKey } = useSession();
  if (table.loading) return <TaskStatus close={close} />;
  const period = contract?.schedules.find(row => String(row.id) === item.entity_id);
  if (!contract || !contract.available_actions.includes("pay") ||
    (item.entity_type === "installment_schedule" && (!period || ["PAID", "WAIVED"].includes(period.status)))) {
    return <TaskStatus close={close} error={table.listError ? "合约读取失败，请重新打开" : "该期已处理或合约当前不可收款"} />;
  }
  if (action === "follow") return <FeatureModal open presentation="detail" title={"催收跟进 · " + contract.inst_no} onCancel={close} footer={null}>
    <FollowupHistory contract={contract} scope={dataOwnerKey + "/" + contract.id} expanded onFinish={close} />
  </FeatureModal>;
  return <ContractDialog table={table} close={close} draft={{ id: item.id,
    selection: { action: "pay", target: contract }, initial: { paid_on: today() } }} />;
}

function ReleaseTask({ deposit, close }: { deposit: Deposit; close: () => void }) {
  const staff = useFinanceStaff(true);
  const write = useAsyncAction();
  const actions = useDepositSettlementActions({ write, load: async () => close() });
  const { returnTarget, openReturn } = actions;
  useEffect(() => { openReturn(deposit); }, [deposit]);
  if (!returnTarget) return null;
  return <ReleaseModal ctrl={{ ...staff, ...actions, write, setReturnTarget: close }} />;
}

function RecordTask({ item, action, onClose: close }: Props) {
  const { can } = useSession();
  const session = useRequestSession(item.id);
  const [detail, setDetail] = useState<AccountExecutionDetail>();
  const [deposit, setDeposit] = useState<Deposit>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    const token = session.start();
    const read = async () => {
      if (action === "list" && item.inventory_order_id) {
        const result = await ordersApi.executionDetail(item.inventory_order_id, { imagePreviews: true, fresh: true });
        if (!session.isCurrent(token)) return;
        if (String(result.account?.id) !== item.entity_id || result.account.inventory_status !== "IN_STOCK"
          || !result.orders.some(row => row.order_id === item.inventory_order_id && ["ACTIVE", "INSTALLMENT"].includes(row.status))) {
          setError("该订单已不在库，请刷新消息");
        } else setDetail(result);
      } else {
        const result = await depositsApi.page({ record_id: Number(item.entity_id), limit: 1, offset: 0 });
        if (!session.isCurrent(token)) return;
        const row = result.items.find(value => String(value.id) === item.entity_id);
        if (!row?.available_actions?.includes("RETURN") || row.ledger_type !== item.deposit_ledger) setError("该押金当前不可退回");
        else setDeposit(row);
      }
    };
    void read().catch(reason => { if (session.isCurrent(token)) setError(normalizeError(reason).message); });
    return () => session.invalidate();
  }, [action, item, session]);
  if (detail && can("order.event.post")) return <OrderConsignmentModal account={detail.account} initialDetail={detail}
    orderId={item.inventory_order_id} onClose={close} onCreated={() => undefined} />;
  if (deposit && can(depositPermission("release", deposit.ledger_type))) return <ReleaseTask deposit={deposit} close={close} />;
  return <TaskStatus close={close} error={error} />;
}

export function NotificationTaskDialog(props: Props) {
  return props.action === "pay" || props.action === "follow" ? <ContractTask {...props} /> : <RecordTask {...props} />;
}
