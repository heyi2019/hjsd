import { useMemo } from "react";
import { Form, Input, type FormInstance } from "antd";
import { AdaptiveFormGrid, MoneyInput } from "../../shared/ui";
import { EmployeeSelectControl } from "../../shared/forms/ResponsibleEmployeeSelect";
import { moneyRules, percentRules } from "../../shared/lib/validators";
import { ALLOCATION_TYPE_LABEL, buildAllocationOptionGroups, convertAllocationValue,
  type ActionAllocationCandidates, type AllocationFormRow, type AllocationType } from "./allocationHelpers";

type AllocationEmployeeOption = { value: number; label: string };

export function AllocationFields({
  allocationCandidates,
  allocationForm,
  companyRateEditable,
  companyInOverview,
  employeeOptions,
  operationOperator,
  overrideFlags,
  orderProfit,
  onEdited,
  onPeopleChanged,
  watchedRows,
}: {
  allocationCandidates: ActionAllocationCandidates;
  allocationForm: FormInstance;
  companyRateEditable: boolean;
  companyInOverview: boolean;
  employeeOptions: AllocationEmployeeOption[];
  operationOperator?: string | null;
  overrideFlags: { BUY: boolean; SELL: boolean; OPERATION: boolean };
  orderProfit: string;
  onEdited: (row: number, input: "rate" | "amount") => void;
  onPeopleChanged: (row: number, employeeIds: number[]) => void;
  watchedRows: AllocationFormRow[];
}) {
  const optionGroups = useMemo(() => buildAllocationOptionGroups(allocationCandidates, employeeOptions),
    [allocationCandidates, employeeOptions]);
  const convertValue = (row: number, direction: "RATE_TO_AMOUNT" | "AMOUNT_TO_RATE", value: string, target: "allocation_rate" | "allocation_amount") => {
    allocationForm.setFieldValue(["allocations", row, target], convertAllocationValue(orderProfit, direction, value) ?? "");
  };
  return (
    <Form.List name="allocations">
      {(fields) => (
        <>
          {fields.map((field) => {
            const row = watchedRows[field.name] ?? {};
            const kind = (row.allocation_type || undefined) as AllocationType | undefined;
            const company = kind === "COMPANY";
            const employeeRequired = !company && Boolean(kind && allocationCandidates[kind].length);
            const kindLabel = kind ? ALLOCATION_TYPE_LABEL[kind] : "姓名";

            if (company && (!companyRateEditable || companyInOverview)) {
              return (
                <div key={field.key} hidden>
                  <Form.Item name={[field.name, "allocation_type"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "employee_ids"]} hidden><Input /></Form.Item>
                  {!companyRateEditable && <Form.Item name={[field.name, "allocation_rate"]} hidden><Input /></Form.Item>}
                  <Form.Item name={[field.name, "allocation_amount"]} hidden><Input /></Form.Item>
                </div>
              );
            }

            if (company) {
              return (
                <div key={field.key}>
                  <Form.Item name={[field.name, "allocation_type"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "employee_ids"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "allocation_amount"]} hidden><Input /></Form.Item>
                  <Form.Item name={[field.name, "allocation_rate"]} label="公司分润比例"
                    rules={[{ required: true, message: "请填写公司分润比例" }, ...percentRules()]}>
                    <Input suffix="%" className="ui-control-width-120" inputMode="decimal" placeholder="请填写"
                      onChange={() => onEdited(field.name, "rate")} />
                  </Form.Item>
                </div>
              );
            }

            return (
              <AdaptiveFormGrid key={field.key} className="orders-allocation-row is-action">
                <Form.Item name={[field.name, "allocation_type"]} hidden><Input /></Form.Item>
                <Form.Item
                  className="responsible-employee-select"
                  name={[field.name, "employee_ids"]}
                  label={kindLabel}
                  rules={employeeRequired ? [{ required: true, message: "请选择姓名" }] : []}
                >
                  <EmployeeSelectControl
                    mode="multiple"
                    placeholder="选择动作操作人"
                    labelRender={kind === "OPERATION" ? ({ label, value }) => {
                      if (label) return label;
                      // 台账返回合并姓名，仅单人且 ID 一致时能安全对应。
                      const ids = allocationCandidates.OPERATION;
                      return ids.length === 1 && ids[0] === value && operationOperator
                        ? operationOperator : "姓名待核对";
                    } : undefined}
                    options={kind === "BUY" || kind === "SELL"
                      ? (overrideFlags[kind] ? optionGroups.other : optionGroups[kind])
                      : optionGroups.other}
                    onChange={(value) => onPeopleChanged(field.name, Array.isArray(value) ? value : [])}
                  />
                </Form.Item>
                <Form.Item
                  name={[field.name, "allocation_rate"]}
                  label="比例"
                  rules={percentRules()}
                >
                  <Input
                    suffix="%"
                    className="ui-control-width-120"
                    inputMode="decimal"
                    onChange={(event) => { onEdited(field.name, "rate"); convertValue(field.name, "RATE_TO_AMOUNT", event.target.value, "allocation_amount"); }}
                  />
                </Form.Item>
                <Form.Item
                  name={[field.name, "allocation_amount"]}
                  label="金额"
                  rules={moneyRules("金额", { allowNegative: true })}
                >
                  <MoneyInput
                    prefix="¥"
                    suffix=""
                    className="ui-control-width-140"
                    onChange={(event) => { onEdited(field.name, "amount"); convertValue(field.name, "AMOUNT_TO_RATE", event.target.value, "allocation_rate"); }}
                  />
                </Form.Item>
              </AdaptiveFormGrid>
            );
          })}
        </>
      )}
    </Form.List>
  );
}

