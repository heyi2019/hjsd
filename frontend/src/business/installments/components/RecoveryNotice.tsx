import { Alert } from "antd";
import { PermissionButton } from "@/shared/ui";
import { H5RecoveryOrderLink } from "@h5/business/installments/H5Contracts";
import type { useContractTableController } from "../hooks/useContractTableController";

export function recoveryPresentation(controller: ReturnType<typeof useContractTableController>,
  mobile: boolean, setDetailOrderId: (id: number) => void) {
  const { can } = controller;
  const recoveryOrderLink = (orderId?: number | null) => {
    if (!orderId || !Number.isSafeInteger(orderId) || orderId < 1 || !can("order.read")) return null;
    return mobile ? <H5RecoveryOrderLink orderId={orderId} /> :
      <PermissionButton permission="order.read" type="link" onClick={() => setDetailOrderId(orderId)}>查看新库存订单</PermissionButton>;
  };
  const receipt = controller.recoveryReceipt;
  const recoveryNotice = receipt && can("order.read") ? { contractId: receipt.contractId, content:
    <Alert key={receipt.orderId} type="success" message={`${receipt.contractNo} 已回收并结案`} action={recoveryOrderLink(receipt.orderId)}
      closable onClose={() => controller.setRecoveryReceipt(null)} /> } : null;
  return { recoveryNotice, recoveryOrderLink };
}
