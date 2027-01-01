import { useId, type ReactNode } from "react";
import { Form } from "antd";
import { DateField, FormField } from "../../../shared/ui";
import "./InstallmentScheduleFields.css";

export function InstallmentDueDate({ index, labelId, offset = 0, suffixIcon }: { index: number; labelId: string; offset?: number; suffixIcon?: ReactNode }) {
  return <Form.Item name={[index, "due_on"]} rules={[{ required: true, message: "请选择到期日" }]}>
    <DateField suffixIcon={suffixIcon} aria-labelledby={labelId} aria-label={`第 ${index + offset + 1} 期到期日`} placeholder="请选择日期" />
  </Form.Item>;
}

/** 库存售出共用的逐期到期日计划。期数由各自业务表单负责同步。 */
export function InstallmentScheduleFields(props: { name: string; offset?: number }) {
  const prefix = useId();
  const offset = props.offset ?? 0;
  return <Form.List name={props.name} initialValue={[{}]}>{(fields) => (
    <div className="installment-schedule-list">
      {fields.map((field, index) => <div className="installment-schedule-row" key={field.key}>
        <FormField className="business-registration-field ui-align-label-on-error"
          labelClassName="business-registration-field__label" colon={false} required
          label={<span id={`${prefix}-${field.key}`}>第 {index + offset + 1} 期到期日：</span>}>
          <InstallmentDueDate index={field.name} labelId={`${prefix}-${field.key}`} offset={offset} />
        </FormField>
      </div>)}
    </div>
  )}</Form.List>;
}
