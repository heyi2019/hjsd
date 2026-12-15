import { EditOutlined, FileSearchOutlined } from "@ant-design/icons";
import { BusinessActionModal } from "../../../shared/ui";
import { money } from "../../../shared/lib/format";
import { appMessage } from "../../../shared/ui/appFeedback";
import { InventoryCancellationDialog } from "../../shared/cancellation/InventoryCancellationDialog";
import { OrderConsignmentModal } from "../../shared/operations/OrderConsignmentModal";
import { OrderPlatformOffsaleModal } from "../../shared/operations/offsale-modal";
import { postSystemOffsale } from "../../shared/operations/system-offsale";
import { OrderProfileModal } from "../../shared/operations/profile-modal";
import { InventoryRebateModal } from "../../shared/rebate/RebateModal";
import { CashflowModal } from "../../../finance/cashflow/CashflowModal";
import { InventoryAccountSummary } from "../../shared/inventory/InventoryAccountSummary";
import { ConsignmentSaleModal, PickupSaleModal, RecoverySaleModal } from "../../shared/sale/SaleModal";
import { OrderDetail } from "../../shared/order_detail/OrderDetail";
import type { InventoryController } from "./useInventoryController";
import { mergeInventoryAccount } from "./types";
import { InventoryDetailIdentifiers } from "./InventoryDetailIdentifiers";

type InventoryModalProps = {
  list: Pick<InventoryController["list"], "load" | "setRows" | "mobile" | "displayColumns">;
  detail: Pick<InventoryController["detail"],
    | "cancelInlineEdit" | "editingAccount" | "employees" | "operatorUsername"
    | "eventDrafts" | "executionDetails" | "executionLoading" | "inlineEditId"
    | "invEditExtraForm" | "refreshExecution" | "saveInline" | "savingAccount" | "saveError"
    | "setExecutionDetails" | "updateEventDraft" | "updateEditingAccount"
    | "orderDrafts" | "updateOrderDraft" | "partyDrafts" | "updatePartyDraft"
  >;
  actions: Omit<InventoryController["actions"], "handleExpand" | "openEditor">;
};

export function InventoryModals({ list, detail, actions }: InventoryModalProps) {
  const {
    load,
  } = list;
  const {
    cancelInlineEdit,
    editingAccount,
    employees,
    operatorUsername,
    eventDrafts,
    executionDetails,
    executionLoading,
    inlineEditId,
    invEditExtraForm,
    refreshExecution,
    saveInline,
    savingAccount,
    setExecutionDetails,
    updateEventDraft,
    updateEditingAccount,
    orderDrafts,
    updateOrderDraft,
    partyDrafts,
    updatePartyDraft,
  } = detail;
  const {
    consignmentTarget,
    detailTarget,
    platformOffsaleTarget,
    profileTarget,
    rebateTarget,
    removeFromInventory,
    cashflowPools,
    cashflowTarget,
    cashflowUsers,
    saleTarget,
    setConsignmentTarget,
    setPlatformOffsaleTarget,
    setProfileTarget,
    setRebateTarget,
    closeCashflow,
    setSaleTarget,
    submitVoid,
    voidForm,
    voidPools,
    voidTarget,
    voidError,
    voiding,
    closeVoid,
  } = actions;

  return (
    <>
      {saleTarget ? (() => {
        const onCreated = async (account: NonNullable<typeof saleTarget>) => {
          removeFromInventory(account.id);
          await load();
        };
        const common = { account: saleTarget, onClose: () => setSaleTarget(null), onCreated };
        if (saleTarget.inventory_type === "CONSIGNMENT") return <ConsignmentSaleModal {...common} />;
        if (saleTarget.inventory_type === "PICKUP") return <PickupSaleModal {...common} />;
        return <RecoverySaleModal {...common} />;
      })() : null}
      <OrderConsignmentModal
        account={consignmentTarget}
        onClose={() => setConsignmentTarget(null)}
        onCreated={async (account) => {
          await load();
          refreshExecution(account);
        }}
      />
      <InventoryRebateModal
        account={rebateTarget}
        onClose={() => setRebateTarget(null)}
        onCreated={async (account) => {
          await load();
          refreshExecution(account);
        }}
      />
      <CashflowModal
        target={cashflowTarget}
        summary={cashflowTarget?.account ? <InventoryAccountSummary account={cashflowTarget.account} orderNo={cashflowTarget.orderNo} /> : undefined}
        pools={cashflowPools}
        users={cashflowUsers}
        showOperator
        showDetails
        onClose={closeCashflow}
        onCreated={async (createdTarget) => {
          const account = createdTarget.account;
          await load();
          if (account) refreshExecution(account);
        }}
      />
      <InventoryCancellationDialog
        summary={voidTarget ? <InventoryAccountSummary account={voidTarget.account} /> : undefined}
        title={voidTarget ? `取消入库登记 · ${voidTarget.account.source_order_no ?? voidTarget.account.stock_no ?? `账号 ${voidTarget.account.id}`}` : "取消入库登记"}
        open={Boolean(voidTarget)}
        okText="确认退款"
        submitting={voiding}
        error={voidError}
        form={voidForm}
        scope="INVREFUND"
        amount={voidTarget?.amount ?? "0.00"}
        allowZeroRefund
        pools={voidPools}
        originalPoolId={voidTarget?.poolId}
        onCancel={closeVoid}
        onFinish={(values) => void submitVoid(values)}
        description={voidTarget ? <p className="muted">
          来源订单买入流水剩余可退回 ¥{money(voidTarget.amount)}。按实际退回金额登记退款，取消后账号退出库存，同时关闭仍在上架的平台记录。
          退款登记后保留历史记录。
        </p> : null}
      />
      <OrderPlatformOffsaleModal
        account={platformOffsaleTarget?.account ?? null}
        records={platformOffsaleTarget?.records ?? []}
        onClose={() => setPlatformOffsaleTarget(null)}
        onSystemOffsale={async (payload) => {
          const target = platformOffsaleTarget;
          if (!target?.account.source_order_id) throw new Error("当前账号没有可出库的来源订单");
          try {
            await postSystemOffsale(target.account.source_order_id, payload);
            appMessage.success("寄售记录已下架，账号已出库");
            removeFromInventory(target.account.id);
            void load();
          } catch (cause) {
            void load();
            throw cause;
          }
        }}
        onChanged={async () => {
          const account = platformOffsaleTarget?.account;
          if (!account?.source_order_id) return;
          refreshExecution(account);
          await load();
        }}
      />
      <BusinessActionModal
        className="inventory-detail-modal"
        title={inlineEditId === detailTarget?.id ? "编辑详情" : "库存详情"}
        desktopPresentation={{ icon: inlineEditId === detailTarget?.id ? <EditOutlined aria-hidden /> : <FileSearchOutlined aria-hidden /> }}
        open={Boolean(detailTarget)}
        footer={null}
        width="min(1200px, calc(100vw - 24px))"
        onCancel={() => cancelInlineEdit()}
      >
        {detailTarget ? <>
          {!list.mobile && inlineEditId !== detailTarget.id && <InventoryDetailIdentifiers columns={list.displayColumns}
            stockNo={detailTarget.stock_no} orderNo={detailTarget.source_order_no} />}
          <OrderDetail
            row={detailTarget}
            detail={executionDetails[detailTarget.id]}
            loading={Boolean(executionLoading[detailTarget.id])}
            onCashflowChanged={async () => { refreshExecution(detailTarget); await load(); }}
            onPartyClick={actions.openPartyCard}
            editing={inlineEditId === detailTarget.id ? editingAccount : undefined}
            eventDrafts={eventDrafts}
            onEventEdit={updateEventDraft}
            onProfileChange={updateEditingAccount}
            orderDrafts={orderDrafts}
            onOrderEdit={updateOrderDraft}
            onOrderExtraChange={(orderId, key, value) => updateOrderDraft(orderId, { form_extra: { [key]: value } })}
            partyDrafts={partyDrafts}
            onPartyEdit={updatePartyDraft}
            employees={employees}
            operatorUsername={operatorUsername}
            extraForm={invEditExtraForm}
            onSave={saveInline}
            onCancel={cancelInlineEdit}
            saving={savingAccount}
            saveError={detail.saveError}
          />
        </> : null}
      </BusinessActionModal>
      <OrderProfileModal
        target={profileTarget}
        onClose={() => setProfileTarget(null)}
        onSaved={(updated, target) => {
          list.setRows((current) => current.map((row) => row.account.id === updated.id ? mergeInventoryAccount(row, updated) : row));
          setExecutionDetails((current) => {
            const detail = current[updated.id];
            return detail ? { ...current, [updated.id]: { ...detail, account: { ...detail.account, ...updated } } } : current;
          });
          refreshExecution(updated, target.orderId ?? updated.source_order_id);
        }}
        operationSource="库存中心"
      />
    </>
  );
}
