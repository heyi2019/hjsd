import { WalletOutlined } from "@ant-design/icons";
/** 分期合约表及期次表的列定义。 */
import { ContractRowActions } from "./ContractRowActions";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { Space, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { FormInstance } from "antd";
import type { Installment, Schedule } from "../../shared/api/types/installments";
import { today } from "../../shared/lib/format";
import { orderTypeLabel, BUSINESS_MODE_LABEL, ORDER_TYPE_LABEL, SCHEDULE_STATUS_LABEL, INSTALLMENT_STATUS_LABEL } from "../../shared/lib/labels";
import { configurableLabel } from "../../shared/lib/optionSets";
import { MoneyText, PermissionButton, StatusTag } from "../../shared/ui";
import type { Permission } from "../../shared/state/session";
import { OrderPartyLinks } from "../shared/order_detail/OrderPartyLinks";

// 可用动作 key 由后端 action_availability 下发（InstallmentOut/ScheduleOut.available_actions）。
// 前端只回显，不再按 status/dispositions 拼白名单——口径收敛到后端唯一来源。
const can = (row: { available_actions: string[] }, key: string) =>
  row.available_actions.includes(key);

export type ContractColumnsDeps = {
  gameLabel: (value: string) => string;
  payForm: FormInstance;
  recoverForm: FormInstance;
  cancelForm: FormInstance;
  settleForm: FormInstance;
  defaultForm: FormInstance;
  waiveForm: FormInstance;
  extendForm: FormInstance;
  setPayTarget: Dispatch<SetStateAction<Installment | null>>;
  setRecoverTarget: Dispatch<SetStateAction<Installment | null>>;
  setCancelTarget: Dispatch<SetStateAction<Installment | null>>;
  setSettleTarget: Dispatch<SetStateAction<Installment | null>>;
  setDefaultTarget: Dispatch<SetStateAction<Installment | null>>;
  setWaiveTarget: Dispatch<SetStateAction<Schedule | null>>;
  setExtendTarget: Dispatch<SetStateAction<Schedule | null>>;
  openDeliver: (row: Installment) => void;
  paymentPermission: Permission;
};

export type ContractAction = { key: string; group: "contract" | "risk"; permission: Permission; button: ReactNode };

export function buildContractColumns(deps: ContractColumnsDeps): {
  columns: ColumnsType<Installment>;
  scheduleColumns: ColumnsType<Schedule>;
  contractActions: (row: Installment) => ContractAction[];
} {
  const {
    gameLabel,
    payForm, recoverForm, cancelForm, settleForm, defaultForm, waiveForm, extendForm,
    setPayTarget, setRecoverTarget, setCancelTarget, setSettleTarget, setDefaultTarget,
    setWaiveTarget, setExtendTarget, openDeliver, paymentPermission,
  } = deps;

  const contractActions = (row: Installment): ContractAction[] => [
    { key: "pay", group: "contract", permission: paymentPermission, button: (
<PermissionButton
            permission={paymentPermission}
            size="small"
            icon={<WalletOutlined aria-hidden />}
            disabled={!can(row, "pay")}
            onClick={() => { payForm.resetFields(); setPayTarget(row); payForm.setFieldsValue({ paid_on: today() }); }}
          >
            登记收款
          </PermissionButton>
    ) },
    { key: "deliver", group: "contract", permission: "order.event.post", button: (
<PermissionButton
            permission="order.event.post"
            size="small"
            disabled={!can(row, "deliver")}
            onClick={() => openDeliver(row)}
          >
            换绑交付
          </PermissionButton>
    ) },
    { key: "recover", group: "contract", permission: "order.update", button: (
<PermissionButton
            permission="order.update"
            size="small"
            disabled={!can(row, "recover")}
            onClick={() => { recoverForm.resetFields(); setRecoverTarget(row); recoverForm.setFieldsValue({ occurred_on: today() }); }}
          >
            登记回收
          </PermissionButton>
    ) },
    { key: "cancel", group: "risk", permission: "order.event.post", button: (
<PermissionButton
            permission="order.event.post"
            size="small"
            danger
            disabled={!can(row, "cancel")}
            onClick={() => { cancelForm.resetFields(); setCancelTarget(row); cancelForm.setFieldsValue({ cancelled_on: today() }); }}
          >
            终止分期并退款
          </PermissionButton>
    ) },
    { key: "settle_early", group: "contract", permission: paymentPermission, button: (
<PermissionButton
            permission={paymentPermission}
            size="small"
            disabled={!can(row, "settle_early")}
            onClick={() => { settleForm.resetFields(); setSettleTarget(row); settleForm.setFieldsValue({ paid_on: today() }); }}
          >
            提前结清
          </PermissionButton>
    ) },
    { key: "default", group: "risk", permission: "order.update", button: (
<PermissionButton
            permission="order.update"
            size="small"
            danger
            disabled={!can(row, "default")}
            onClick={() => { defaultForm.resetFields(); setDefaultTarget(row); }}
          >
            登记违约
          </PermissionButton>
    ) },
  ];

  const columns: ColumnsType<Installment> = [
    { title: "合约号", dataIndex: "inst_no", render: (value: string, row) => <Space wrap>
      <span>{value}</span>
      {Boolean(row.pending_cancellations?.length) && <Typography.Text type="warning">待补退款资料</Typography.Text>}
      {Boolean(row.pending_payments?.length) && <Typography.Text type="warning">待关联收款</Typography.Text>}
    </Space> },
    {
      title: "还款客户",
      key: "party",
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
      render: (value: string) => <MoneyText value={value} />,
    },
    {
      title: "已收",
      dataIndex: "paid_amount",
      align: "right",
      render: (v: string) => <MoneyText value={v} />,
    },
    {
      title: "剩余",
      key: "remaining",
      align: "right",
      dataIndex: "remaining_receivable",
      render: (value: string, row) => <span className={row.display_status === "OVERDUE" ? "contract-overdue" : undefined}><MoneyText value={value ?? "0.00"} /></span>,
    },
    { title: "状态", className: "contract-status", key: "status", dataIndex: "display_status", render: (status: string) =>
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
      align: "right",
      render: (v: string) => <MoneyText value={v ?? "0"} />,
    },
    {
      title: "每期服务费",
      dataIndex: "per_period_service_fee",
      align: "right",
      render: (v: string) => <MoneyText value={v ?? "0"} />,
    },
    {
      title: "坏账",
      key: "bad_debt",
      dataIndex: "bad_debt_amount",
      align: "right",
      render: (v: string | undefined) => <MoneyText value={v ?? "0"} />,
    },
    { title: "操作人", key: "operator", dataIndex: "operator", render: (v: string | null | undefined) => v || "-" },
  ];

  const scheduleColumns: ColumnsType<Schedule> = [
    { title: "期次", dataIndex: "period_no", render: (_v, s) => (s.period_no === 0 ? "首付" : `第 ${s.period_no} 期`) },
    { title: "到期日", dataIndex: "due_on" },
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
            permission="order.update"
            size="small"
            disabled={!can(schedule, "waive")}
            onClick={() => {
              waiveForm.resetFields();
              setWaiveTarget(schedule);
              waiveForm.setFieldsValue({ waived_on: today() });
            }}
          >
            减免
          </PermissionButton>
          <PermissionButton
            permission="order.update"
            size="small"
            disabled={!can(schedule, "extend")}
            onClick={() => {
              extendForm.resetFields();
              setExtendTarget(schedule);
            }}
          >
            展期
          </PermissionButton>
        </Space>
      ),
    },
  ];

  return { columns, scheduleColumns, contractActions };
}
