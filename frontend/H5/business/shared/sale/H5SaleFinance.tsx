import { H5PlanCalendarIcon } from "../H5OrderIcons";
import { Form, type InputProps } from "antd";
import { useState } from "react";
import { InstallmentDueDate } from "@/business/shared/forms/InstallmentScheduleFields";
import type { SaleInstallmentPlan } from "@/shared/api/installments.api";
import { money } from "@/shared/lib/format";
import { isMoneyString } from "@/shared/lib/money";
import { BusinessRegistrationSection, MoneyInput, MoneyText } from "@/shared/ui";

/** 千分位仅用于展示，编辑、校验和提交始终使用原始金额。 */
export function H5SaleMoneyInput({ value, onFocus, onBlur, ...props }: InputProps) {
  const [editing, setEditing] = useState(false);
  return <MoneyInput {...props}
    value={!editing && isMoneyString(value) ? money(value) : value}
    onFocus={(event) => { setEditing(true); onFocus?.(event); }}
    onBlur={(event) => { setEditing(false); onBlur?.(event); }}
  />;
}

export function H5SalePlan({ plan }: { plan: SaleInstallmentPlan | null }) {
  return (
    <BusinessRegistrationSection title="分期计划" className="h5-sale-plan" h5Icon={<H5PlanCalendarIcon />}
      action={plan && <span>分期应收 <MoneyText yuan value={plan.total_schedule_amount} /></span>}>
      <Form.List name="installment_schedule" initialValue={[{}]}>
        {(fields) => (
          <div className="h5-sale-plan__grid">
            <div className="h5-sale-plan__row h5-sale-plan__labels">
              <span>期次</span><span><span aria-hidden>* </span>到期日</span><span>应收金额</span>
            </div>
            {fields.map(({ key, name }) => (
              <div className="h5-sale-plan__row" key={key}>
                <span>第 {name + 1} 期</span>
                <InstallmentDueDate index={name} suffixIcon={<H5PlanCalendarIcon size={16} />} />
                <MoneyText yuan value={plan && plan.periods === fields.length
                  ? (name === fields.length - 1 ? plan.last_period : plan.per_period)
                  : null} />
              </div>
            ))}
          </div>
        )}
      </Form.List>
    </BusinessRegistrationSection>
  );
}
