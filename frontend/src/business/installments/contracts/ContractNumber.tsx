import type { Installment } from "@/shared/api/types/installments";
import { CopyableValue } from "@/shared/ui/CopyableValue";

export function ContractNumber({ contract, copyable = false }: {
  contract: Pick<Installment, "inst_no">;
  copyable?: boolean;
}) {
  return copyable ? <CopyableValue inline label="合约编号" value={contract.inst_no} /> : <span>{contract.inst_no}</span>;
}
