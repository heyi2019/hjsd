import { preloadablePage } from "../shared/reload/moduleRecovery";

export const ReportCommission = preloadablePage(() =>
  import("./reports/commission/CommissionReport").then(module => ({ default: module.Commission })),
);
