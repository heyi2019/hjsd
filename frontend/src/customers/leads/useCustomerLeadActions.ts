import { useAsyncAction } from "../../shared/hooks/useAsyncAction";

import { useLeadRegistration } from "./useLeadRegistration";
import { useLeadResolution } from "./useLeadResolution";

export function useCustomerLeadActions(options: Parameters<typeof useLeadRegistration>[1]) {
  const write = useAsyncAction();
  const registration = useLeadRegistration(write, options);
  const resolution = useLeadResolution(write, options.employeesReady, options.load);
  return { ...registration, ...resolution, write };
}
