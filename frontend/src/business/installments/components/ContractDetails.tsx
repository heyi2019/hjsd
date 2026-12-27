import { downPaymentPeriods } from "../../shared/sale/installmentSchedule";
import { CalendarOutlined } from "@ant-design/icons";
import { Typography } from "antd";
import type { ReactNode } from "react";
import type { Installment, Schedule } from "@/shared/api/types/installments";
import { INSTALLMENT_DISPOSITION_LABEL } from "@/shared/lib/labels";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { DataTable } from "@/shared/ui";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import { ContractFollowups } from "./ContractFollowups";
import { ContractOperations } from "./ContractOperations";
import type { ContractTableController } from "../hooks/useContractTableController";

interface ContractDetailsProps {
  row: Installment;
  mobile: boolean;
  controller: ContractTableController;
  showContractNo: boolean;
  employeeNames: ReadonlyMap<number, string>;
  recoveryOrderLink: (orderId?: number | null) => ReactNode;
}

export function ContractDetails({
  row, mobile, controller, showContractNo, employeeNames, recoveryOrderLink,
}: ContractDetailsProps) {
  const { can, scheduleColumns } = controller;
  const offset = downPaymentPeriods(row.down_payment);
  const visible = row.schedules.filter(period => period.period_no !== 0 || offset);
  const schedules = <DataTable<Schedule>
    className="h5-contract-schedule"
    desktopDetail
    h5Summary={["period_no", "due_on", "status", "due_amount", "received_amount", "remaining_amount", "actions"]}
    rows={visible.map(period => ({ ...period, contract_revision: row.revision, contract_down_payment: row.down_payment }))}
    pagination={mobile || visible.length <= 20 ? false : undefined}
    pageSize={20}
    emptyText="暂无期次"
    columns={scheduleColumns.filter((column) => column.key !== "actions" || can("installment.waive") || can("installment.extend"))}
  />;
  return (
    <div className={mobile ? "installment-detail-stack" : "installment-detail-stack ui-desktop-detail-sections"}>
      {mobile ? schedules : (
        <ExpandedDetailSection title="分期明细" icon={<CalendarOutlined />} count={`${row.periods + offset} 期`}
          identifier={showContractNo && row.inst_no
            ? { label: "合约编号", value: row.inst_no } : undefined}>
          {schedules}
        </ExpandedDetailSection>
      )}
      <ContractOperations row={row} mobile={mobile} controller={controller} employeeNames={employeeNames} />
      <ContractFollowups key={`followups-${row.id}`} contract={row} />
      {row.dispositions.length > 0 && (
        <Typography.Paragraph className="installment-detail__dispositions">
          处置记录：{row.dispositions.map((item, index) => <span key={item.id}>
            {index > 0 && "、"}{configurableLabel("INSTALLMENT_DISPOSITION", item.action, INSTALLMENT_DISPOSITION_LABEL)}（{item.occurred_on}）
            {item.action === "RECOVER" && recoveryOrderLink(item.related_order_id)}
          </span>)}
        </Typography.Paragraph>
      )}
    </div>
  );
}
