import { useId } from "react";
import { H5PlanCalendarIcon } from "../H5OrderIcons";
import { Form } from "antd";
import { InstallmentDueDate } from "@/business/shared/forms/InstallmentScheduleFields";
import type { SaleInstallmentPlan } from "@/shared/api/installments.api";
import { BusinessRegistrationSection, MoneyText } from "@/shared/ui";

export function H5SalePlan({ plan, offset }: { offset: number; plan: SaleInstallmentPlan | null }) {
  const prefix = useId();
  return (
    <BusinessRegistrationSection title="分期计划" className="h5-sale-plan" h5Icon={<H5PlanCalendarIcon />}
      action={plan && <span>分期应收 <MoneyText yuan value={plan.total_schedule_amount} /></span>}>
      <Form.List name="installment_schedule" initialValue={[{}]}>
        {(fields) => (
          <div className="h5-sale-plan__grid">
            <div className="h5-sale-plan__row h5-sale-plan__labels">
              <span>期次</span><span><span aria-hidden>* </span><span id={prefix}>到期日</span></span><span>应收金额</span>
            </div>
            {fields.map(({ key, name }) => (
              <div className="h5-sale-plan__row" key={key}>
                <span id={`${prefix}-${key}`}>第 {name + offset + 1} 期</span>
                <InstallmentDueDate index={name} labelId={`${prefix}-${key} ${prefix}`} offset={offset} suffixIcon={<H5PlanCalendarIcon size={16} />} />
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
