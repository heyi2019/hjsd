import { CashflowProof } from "@/finance/shared/ProofGallery";
import { useKeyedAsyncAction } from "@/shared/hooks/useKeyedAsyncAction";
import { operatorKey } from "../hooks/useContractOperators";
import { SwapOutlined } from "@ant-design/icons";
import { H5OrderDisclosure } from "@h5/business/shared/order_detail/H5OrderDisclosure";
import { H5DetailTable } from "@h5/shared/ui/H5Detail/H5DetailTable";
import type { Installment, InstallmentOperationOperator } from "@/shared/api/types/installments";
import { useOrderFormConfig } from "@/shared/forms/configurable-field/context";
import { buildFormExtraDisplay, formatExtraDisplayValue } from "@/shared/forms/configurable-field/display";
import { formatDateTimeMinute } from "@/shared/lib/format";
import { INSTALLMENT_OPERATION_LABEL } from "@/shared/lib/labels";
import { ErrorBanner, MoneyText, Select } from "@/shared/ui";
import { CopyableValue } from "@/shared/ui/CopyableValue";
import { ExpandedDetailSection } from "@/shared/ui/details/ExpandedDetailSection";
import { periodLabel } from "../logic/schedule";
import type { ContractTableController } from "../hooks/useContractTableController";

const operationScopes: Record<string, string> = {
  PAY: "INSTPAY", SETTLE: "INSTSETTLE", CONFIRM_RECOVERY: "INSTSETTLE", WAIVE: "INSTWAIVE", EXTEND: "INSTEXTEND",
  DEFAULT: "INSTDEFAULT", RECOVER: "INSTRECOVER", CANCEL: "INSTCANCEL", DELIVER: "INSTDELIVER",
};

function operationParts(operation: InstallmentOperationOperator) {
  const [action, period] = operation.operation_key.split(":", 2);
  return { action, period: operation.period_no ?? (/^\d+$/.test(period) ? Number(period) : null) };
}

function OperationExtra({ operation }: { operation: InstallmentOperationOperator }) {
  const { config } = useOrderFormConfig(operation.form_extra_scope ?? operationScopes[operationParts(operation).action]);
  return <>{buildFormExtraDisplay(operation.form_extra, Object.values(config)).map(field =>
    <div key={field.key}>{field.label} {formatExtraDisplayValue(field.value, config[field.key]?.options)}</div>)}</>;
}

function operationLabel(operation: InstallmentOperationOperator, down: string, withDetails = true) {
  const { action, period } = operationParts(operation);
  if (operation.historical_action && (action === "SETTLE" || action === "CONFIRM_RECOVERY")) {
    return `${INSTALLMENT_OPERATION_LABEL[action]}（历史）`;
  }
  if (!withDetails) return action === "CANCEL" && operation.direction === "OUT" ? "终止退款" : INSTALLMENT_OPERATION_LABEL[action] ?? action;
  if (action === "PAY") {
    const details = [
      operation.period_no == null ? null : periodLabel(operation.period_no, down),
      operation.flow_no ?? (operation.historical_summary ? "历史汇总" : null),
    ].filter(Boolean);
    return details.length ? `收款（${details.join("，")}）` : "收款";
  }
  const suffix = operation.new_due_on ? `，到期日${operation.new_due_on}` : "";
  return (action === "WAIVE" || action === "EXTEND") && period != null ? `${INSTALLMENT_OPERATION_LABEL[action] ?? action}（${periodLabel(period, down)}${suffix}）` : INSTALLMENT_OPERATION_LABEL[action] ?? action;
}

interface ContractOperationsProps {
  row: Installment;
  mobile: boolean;
  controller: ContractTableController;
  employeeNames: ReadonlyMap<number, string>;
}

function OperatorEditor({ row, operation, controller, employeeNames, mobile }: ContractOperationsProps & {
  operation: InstallmentOperationOperator;
}) {
  const { employees, employeeError, employeesSettled, employeesLoading, updateOperationOperators, operatorError } = controller;
  const { pending, run } = useKeyedAsyncAction("installment-operator", operatorKey(row.id, operation.operation_key));
  const ids = operation.operator_user_ids;
  return (
    <div>
      <ErrorBanner error={operatorError(row.id, operation.operation_key)} />
      <Select
        mode="multiple"
        showSearch
        optionFilterProp="label"
        tagRender={mobile ? ({ value, label }) => (
          <span>{value === ids[0] ? "" : "、"}{employeeNames.get(Number(value)) ?? label ?? `#${value}`}</span>
        ) : undefined}
        aria-label={`编辑${operationLabel(operation, row.down_payment)}操作人`}
        value={ids}
        labelRender={({ label, value }) => employeeNames.get(Number(value)) ?? label ?? `#${value}`}
        loading={employeesLoading || pending}
        disabled={!employeesSettled || employeesLoading || Boolean(employeeError) || pending}
        options={employees.map((employee) => ({ value: employee.id, label: employee.display_name }))}
        onChange={(next) => { if (next.length && !employeesLoading && employeesSettled && !employeeError) void run(() => updateOperationOperators(row.id, operation.operation_key, next as number[], ids)); }}
      />
    </div>
  );
}

export function ContractOperations({ row, mobile, controller, employeeNames }: ContractOperationsProps) {
  const operationOperators = row.operation_operators ?? [];
  if (!operationOperators.length) return null;
  const { can, canEditOperators } = controller;
  const operations = <H5DetailTable compact className="h5-contract-operations"
    ariaLabel="动作明细"
    rows={operationOperators}
    rowKey="operation_key"
    scroll={{ x: 1256 }}
    columns={[
      { title: "动作", dataIndex: "operation_key", key: "operation_key", width: mobile ? 100 : 94, className: "h5-contract-operation", render: (_value: string, operation) => operationLabel(operation, row.down_payment, false) },
      { title: "期次", key: "period_no", width: mobile ? 82 : 76, render: (_, op) => op.period_no == null ? "—" : periodLabel(op.period_no, row.down_payment) },
      { title: "收支方向", key: "direction", width: mobile ? 88 : 80, render: (_, op) => op.is_reversed ? "已冲销" : op.direction === "IN" ? "收入" : op.direction === "OUT" ? "支出" : "—" },
      { title: "动作金额", key: "amount", width: mobile ? 115 : 104, align: "right", render: (_, op) => op.amount == null ? "—" : <MoneyText value={op.amount} /> },
      { title: "支付凭证", key: "proof_files", width: 126, render: (_, op) =>
        op.historical_summary ? "—" : <CashflowProof number={op.flow_no} order /> },
      { title: "资金账户", key: "pool_name", width: mobile ? 120 : 106, render: (_, op) => op.pool_name || "—" },
      { title: "流水编号", key: "flow_no", width: 110, render: (_, op) => op.historical_summary ? "历史汇总"
        : op.flow_no ? <CopyableValue inline label="流水编号" value={op.flow_no} /> : "—" },
      { title: "备注／原因", key: "note", width: mobile ? undefined : 152, className: "ui-table-note", render: (_, op) => <>
        {(op.old_due_on || op.new_due_on) && <div>原到期日 {op.old_due_on ?? "—"}<br />新到期日 {op.new_due_on ?? "—"}</div>}
        {op.note || (!op.old_due_on && !op.new_due_on && !op.form_extra ? "—" : null)}
        {op.form_extra && <OperationExtra operation={op} />}
      </> },
      {
        title: "操作人",
        width: 210,
        dataIndex: "operator_user_ids",
        key: "operator_user_ids",
        render: (ids: number[], operation) => {
          const cancel = operation.operation_key === "CANCEL";
          const readOnly = operation.is_reversed || operation.historical_action || operation.historical_summary || !canEditOperators
            || (cancel && !can("installment.cancel"))
            || ((operation.flow_no || cancel) && !can("order.event.post") && !can("finance.order.event.post"));
          if (readOnly) {
            const names = ids.map(id => employeeNames.get(id) ?? `#${id}`).join("、");
            return <span>{names || (operation.audit_actor ? `登记人：${operation.audit_actor}` : operation.historical_action ? "历史未记录" : "—")}
              {operation.historical_summary && <small className="muted">（历史汇总无法确定对应的单笔流水）</small>}
            </span>;
          }
          return <OperatorEditor mobile={mobile} row={row} operation={operation} controller={controller} employeeNames={employeeNames} />;
        },
      },
      { title: "动作时间", width: 164, dataIndex: "occurred_at", key: "occurred_at", className: "ui-table-date", render: formatDateTimeMinute },
    ]}
  />;
  return mobile
    ? <H5OrderDisclosure key={row.id} title="动作明细">{operations}</H5OrderDisclosure>
    : <ExpandedDetailSection className="installment-detail__operators" title="动作明细"
        icon={<SwapOutlined />} count={`${operationOperators.length} 笔`}>
        {operations}
      </ExpandedDetailSection>;
}
