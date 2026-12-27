import type { ReactNode } from "react";
import { Form } from "antd";
import { DateField, BusinessRegistrationField } from "../../../shared/ui";
import "./InstallmentScheduleFields.css";

export function InstallmentDueDate({ index, offset = 0, suffixIcon }: { index: number; offset?: number; suffixIcon?: ReactNode }) {
  return <Form.Item name={[index, "due_on"]} rules={[{ required: true, message: "请选择到期日" }]}>
    <DateField suffixIcon={suffixIcon} aria-label={`第 ${index + offset + 1} 期到期日`} placeholder="请选择日期" />
  </Form.Item>;
}

/** 库存售出共用的逐期到期日计划。期数由各自业务表单负责同步。 */
export function InstallmentScheduleFields(props: { name: string; offset?: number }) {
  const offset = props.offset ?? 0;
  return <Form.List name={props.name} initialValue={[{}]}>{(fields) => (
    <div className="installment-schedule-list">
      {fields.map((field, index) => <div className="installment-schedule-row" key={field.key}>
        <BusinessRegistrationField label={`第 ${index + offset + 1} 期到期日`} className="ui-align-label-on-error" required>
          <InstallmentDueDate index={field.name} offset={offset} />
        </BusinessRegistrationField>
      </div>)}
    </div>
  )}</Form.List>;
}
