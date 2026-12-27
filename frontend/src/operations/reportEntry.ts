import { preloadablePage } from "../shared/reload/moduleRecovery";

export const AnalysisReport = preloadablePage(() =>
  import("./reports/AnalysisReport").then(module => ({ default: module.AnalysisReport })),
);

export const ReportCommission = preloadablePage(() =>
  import("./reports/commission/CommissionReport").then(module => ({ default: module.Commission })),
);
