import type { Customer } from "@/shared/api/types/customers";
import { useEmployeeOptions } from "@/shared/hooks/useEmployeeOptions";
import { useOptionSetResource } from "@/shared/lib/options/optionSets";
import { ErrorBanner } from "@/shared/ui";
import { LeadRegistrationModal } from "../leads/LeadRegistrationModal";
import { useCustomerLeadActions } from "../leads/useCustomerLeadActions";

export function ProfileLeadRegistration({ customer, onCreated, onDismiss }: {
  customer: Customer;
  onCreated: () => Promise<void>;
  onDismiss: () => void;
}) {
  const leadTypes = useOptionSetResource("LEAD_TYPE");
  const employees = useEmployeeOptions();
  const employeesReady = employees.settled && !employees.loading && !employees.error;
  const actions = useCustomerLeadActions({ fixedCustomerId: customer.id, employeesReady,
    leadTypesReady: Boolean(leadTypes.options?.some(option => !option.disabled)), load: onCreated,
    clearListError: () => {} });
  return <LeadRegistrationModal customer={customer} onDismiss={onDismiss} actions={actions} leadTypes={leadTypes}
    employees={employees.activeEmployees} employeesReady={employeesReady}
    employeeBanner={<ErrorBanner error={employees.error ? { message: "员工目录加载失败，请重新加载" } : null}
      onRetry={() => void employees.reloadFresh().catch(() => undefined)} retrying={employees.loading} />} />;
}
