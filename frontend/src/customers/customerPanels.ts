import { preloadablePage } from "@/shared/reload/moduleRecovery";

export const CustomerPanel = preloadablePage(() => import("./profiles/CustomerPanel")
  .then(({ CustomerPanel }) => ({ default: CustomerPanel })));
export const CounterpartyPanel = preloadablePage(() => import("./counterparty/CounterpartyPanel")
  .then(({ CounterpartyPanel }) => ({ default: CounterpartyPanel })));
export const CustomerLeadPanel = preloadablePage(() => import("./leads/CustomerLeadPanel")
  .then(({ CustomerLeadPanel }) => ({ default: CustomerLeadPanel })));
