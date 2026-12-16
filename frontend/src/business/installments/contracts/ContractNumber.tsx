import { Space, Typography } from "antd";
import type { Installment } from "@/shared/api/types/installments";
import { CopyableValue } from "@/shared/ui/CopyableValue";

export function ContractNumber({ contract, copyable = false }: {
  contract: Pick<Installment, "inst_no" | "pending_cancellations" | "pending_payments">;
  copyable?: boolean;
}) {
  return <Space wrap>
    {copyable ? <CopyableValue inline label="合约编号" value={contract.inst_no} /> : <span>{contract.inst_no}</span>}
    {Boolean(contract.pending_cancellations?.length) && <Typography.Text type="warning">待补退款资料</Typography.Text>}
    {Boolean(contract.pending_payments?.length) && <Typography.Text type="warning">待关联收款</Typography.Text>}
  </Space>;
}
