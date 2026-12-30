import { periodLabel, scheduleRemaining } from "../logic/schedule";
import { contractActions as presentations } from "../contractActions";
/** 分期合约表及期次表的列定义。 */
import { ContractRowActions, type ContractAction } from "./ContractRowActions";
import type { OpenContract } from "../hooks/useContractModalState";
import { Space } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Installment, Schedule } from "../../../shared/api/types/installments";
import { today } from "../../../shared/lib/format";
import { orderTypeLabel, BUSINESS_MODE_LABEL, ORDER_TYPE_LABEL, SCHEDULE_STATUS_LABEL, INSTALLMENT_STATUS_LABEL } from "../../../shared/lib/labels";
import { configurableLabel } from "@/shared/lib/options/optionSets";
import { MoneyText, PermissionButton, StatusTag } from "../../../shared/ui";
import type { Permission } from "../../../shared/state/session";
import { OrderPartyLinks } from "../../shared/order_detail/OrderPartyLinks";
import { ContractNumber } from "./ContractNumber";

// 可用动作 key 由后端 action_availability 下发（InstallmentOut/ScheduleOut.available_actions）。
// 前端只回显，不再按 status/dispositions 拼白名单——口径收敛到后端唯一来源。
const can = (row: { available_actions: string[] }, key: string) =>
  row.available_actions.includes(key);

export type ContractColumnsDeps = {
  gameLabel: (value: string) => string;
  open: OpenContract;
  refundPostingPermission: Permission;
  canCancel: boolean;
};

export function buildContractColumns(deps: ContractColumnsDeps): {
  columns: ColumnsType<Installment>;
  scheduleColumns: ColumnsType<Schedule>;
  contractActions: (row: Installment) => ContractAction[];
} {
  const { gameLabel, open, refundPostingPermission } = deps;

  const contractActions = (row: Installment): ContractAction[] => ([
    {
      key: "pay", label: "登记收款", permission: "installment.pay", icon: presentations.INSTPAY.icon,
      disabled: !can(row, "pay"),
      run: () => open({ action: "pay", target: row }, { paid_on: today() }),
    },
    {
      key: "deliver", icon: presentations.INSTDELIVER.icon,
      label: "换绑交付", permission: "order.event.post",
      disabled: !can(row, "deliver"), run: () => open({ action: "deliver", target: row }, {
        delivered_on: today(),
        bound_phone: row.order.bound_phone ?? undefined,
        bound_phone_owner: row.order.bound_phone_owner ?? undefined,
      }),
    },
    {
      key: "recover", icon: presentations.INSTRECOVER.icon,
      label: "登记回收", permission: "installment.recover", disabled: !can(row, "recover"),
      run: () => open({ action: "recover", target: row }, { occurred_on: today() }),
    },
    {
      key: "cancel", icon: presentations.INSTCANCEL.icon,
      label: "终止分期并退款", permission: refundPostingPermission, danger: true, disabled: !can(row, "cancel"),
      run: () => open({ action: "cancel", target: row }, { cancelled_on: today() }),
    },
    {
      key: "settle_early", icon: presentations.INSTSETTLE.icon,
      label: row.status === "DEFAULTED" ? "确认追偿结清" : "提前结清", permission: "installment.settle", disabled: !can(row, "settle_early"),
      run: () => open({ action: "settle", target: row }, { paid_on: today() }),
    },
    {
      key: "default", icon: presentations.INSTDEFAULT.icon,
      label: "登记违约", permission: "installment.default", danger: true,
      disabled: !can(row, "default"), run: () => open({ action: "default", target: row }),
    },
  ] satisfies ContractAction[]).filter(action => action.key !== "cancel" || deps.canCancel);

  const columns: ColumnsType<Installment> = [
    { title: "合约号", dataIndex: "inst_no", shouldCellUpdate: (row, prev) => row.inst_no !== prev.inst_no, render: (_value, row) => <ContractNumber contract={row} /> },
    {
      title: "还款客户",
      key: "party",
      shouldCellUpdate: (row, prev) => row.order !== prev.order,
      render: (_v, row) => row.order.party_customers?.length ? <OrderPartyLinks customers={row.order.party_customers} showRole={false} separator="、" /> : row.order.party_name || "-",
    },
    {
      title: "产品", width: 135, ellipsis: true,
      key: "product",
      render: (_v, row) => {
        return [row.order.account_game_type ? gameLabel(row.order.account_game_type) : null, row.order.account_game_account].filter(Boolean).join(" / ") || "-";
      },
    },
    {
      title: "总应收",
      key: "receivable",
      align: "right",
      dataIndex: "total_receivable",
      shouldCellUpdate: (row, previous) => row !== previous,
      render: (value: string) => <MoneyText value={value} />,
    },
    {
      title: "已收",
      dataIndex: "paid_amount",
      shouldCellUpdate: (row, previous) => row !== previous,
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    {
      title: "剩余",
      key: "remaining",
      align: "right",
      dataIndex: "remaining_receivable",
      shouldCellUpdate: (row, previous) => row !== previous,
      render: (value: string, row) => <span className={row.display_status === "OVERDUE" ? "contract-overdue" : undefined}><MoneyText value={value ?? "0.00"} />
        {row.overdue_days != null && row.overdue_remaining != null && (
          <span className="contract-overdue-summary">
            逾期 {row.overdue_days} 天<br />累计逾期未收 <MoneyText value={row.overdue_remaining} yuan />
          </span>
        )}
      </span>,
    },
    { title: "状态", className: "contract-status", key: "status", dataIndex: "display_status", render: (status: string, row) =>
      row.status === "DEFAULTED" && can(row, "settle_early") ? <StatusTag status="RECOVERY_PENDING" /> :
      <StatusTag status={status} color={status === "ACTIVE" ? "blue" : status === "OVERDUE" ? "red" : status === "DELIVERED" ? "default" : undefined} label={configurableLabel("INSTALLMENT_STATUS", status, INSTALLMENT_STATUS_LABEL)} /> },
    {
      title: "操作",
      key: "actions",
      render: (_v, row) => <ContractRowActions actions={contractActions(row)} available={row.available_actions} />,
    },
    {
      title: "订单",
      key: "order",
      render: (_v, row) => row.order.order_no,
    },
    {
      title: "业务模式",
      key: "business",
      render: (_v, row) => BUSINESS_MODE_LABEL[row.order.account_business_mode ?? ""] || "-",
    },
    {
      title: "业务类型",
      key: "order_type",
      render: (_v, row) => {
        return orderTypeLabel(row.order.order_type, { ...ORDER_TYPE_LABEL });
      },
    },
    {
      title: "服务费",
      dataIndex: "service_fee",
      shouldCellUpdate: (row, prev) => row.service_fee !== prev.service_fee,
      align: "right",
      render: (v: string) => <MoneyText value={v ?? "0"} />,
    },
    {
      title: "每期服务费",
      dataIndex: "per_period_service_fee",
      shouldCellUpdate: (row, prev) => row.per_period_service_fee !== prev.per_period_service_fee,
      align: "right",
      render: (v: string) => <MoneyText value={v ?? "0"} />,
    },
    {
      title: "坏账",
      key: "bad_debt",
      dataIndex: "bad_debt_amount",
      shouldCellUpdate: (row, prev) => row.bad_debt_amount !== prev.bad_debt_amount,
      align: "right",
      render: (v: string | undefined) => <MoneyText value={v ?? "0"} />,
    },
    { title: "操作人", key: "operator", dataIndex: "operator", render: (v: string | null | undefined) => v || "-" },
  ];

  const scheduleColumns: ColumnsType<Schedule> = [
    { title: "期次", dataIndex: "period_no", render: (_v, s) => periodLabel(s.period_no, s.contract_down_payment) },
    { title: "到期日", dataIndex: "due_on", className: "ui-table-date" },
    {
      title: "应收",
      dataIndex: "due_amount",
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    {
      title: "已收",
      dataIndex: "received_amount",
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    {
      title: "已减免",
      dataIndex: "waived_amount",
      align: "right",
      render: (v: string | undefined) => <MoneyText value={v ?? "0"} />,
    },
    { title: "本期未收", dataIndex: "remaining_amount", align: "right", render: (_, schedule) => <MoneyText value={scheduleRemaining(schedule)} /> },
    {
      title: "服务费率",
      dataIndex: "service_fee_rate",
      align: "right",
      render: (v: string | undefined) => (v == null || v === "" ? "—" : `${v}%`),
    },
    { title: "状态", key: "status", dataIndex: "display_status", render: (status: string) =>
      <StatusTag status={status} label={configurableLabel("SCHEDULE_STATUS", status, SCHEDULE_STATUS_LABEL)} /> },
    {
      title: "操作",
      key: "actions",
      render: (_v, schedule) => (
        <Space size={2}>
          <PermissionButton
            permission="installment.waive"
            size="small"
            disabled={!can(schedule, "waive")}
            onClick={() => open({ action: "waive", target: schedule }, { waived_on: today() })}
          >
            减免
          </PermissionButton>
          <PermissionButton
            permission="installment.extend"
            size="small"
            disabled={!can(schedule, "extend")}
            onClick={() => open({ action: "extend", target: schedule })}
          >
            延期
          </PermissionButton>
        </Space>
      ),
    },
  ];

  return { columns, scheduleColumns, contractActions };
}
