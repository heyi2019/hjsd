#!/usr/bin/env python3
"""Select browser specs for changed sources and specs, or all for shared inputs."""
from __future__ import annotations

import os
import runpy
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
SHARED = {
    "frontend/playwright.config.ts",
    "scripts/ops/test-e2e.sh",
    "scripts/ops/test_e2e_changed.py",
    "scripts/ops/e2e_test_scope.py",
    "backend/scripts/e2e_backend.sh",
    "backend/scripts/e2e_db.py",
    "backend/scripts/ephemeral_test_db.py",
    "backend/requirements.lock.txt",
    "backend/requirements-dev.lock.txt",
    "package.json",
    "package-lock.json",
    "frontend/package.json",
    "frontend/index.html",
    "frontend/vite.config.ts",
    "frontend/src/main.tsx",
    "backend/app/api.py",
    "backend/app/main.py",
}

# 这些入口被多个业务页面共用；无法仅凭路径确定受影响的浏览器流程。
SHARED_PREFIXES = (
    "patches/",
    "frontend/H5/app/",
    "frontend/H5/shared/",
    "frontend/H5/VERSION",
    "frontend/src/app/",
    "frontend/src/shared/",
    "backend/app/core/",
    "backend/app/domain/",
    "backend/app/shared/",
)

# 从关键业务源码选择现有的真实前后端联动规格。
ORDER_SPECS = ("tests/e2e/cross/business-write.spec.ts", "tests/e2e/cross/orders-lifecycle.spec.ts")
FINANCE_SPECS = ("tests/e2e/cross/finance-write-ui.spec.ts", "tests/e2e/finance/transfer-and-installment.spec.ts")
ROLE_PERMISSIONS_SPEC = "tests/e2e/settings/auth/role-permissions.spec.ts"
AUTH_SPECS = ("tests/e2e/settings/auth/auth-login.spec.ts", "tests/e2e/settings/auth/role-switch.spec.ts")
WECHAT_SPECS = ("tests/e2e/customers/wechat-association.spec.ts",)
VISUAL_SPEC = "tests/e2e/system/visual.spec.ts"
H5_MODAL_SELECT = "tests/e2e/cross/h5-modal-select.spec.ts"
BUSINESS_MODAL_SPEC = "tests/e2e/business/modal-footer.spec.ts"
ORDER_RESALE_SPEC = "tests/e2e/business/order-resale.spec.ts"
ANALYSIS_DETAILS_SPEC = "tests/e2e/operations/analysis-details.spec.ts"
REPORT_TREND_DETAILS_SPEC = "tests/e2e/operations/report-trend-details.spec.ts"
INVESTMENT_SPEC = "tests/e2e/operations/investment.spec.ts"
FUND_ACTIONS_SPEC = "tests/e2e/finance/fund-actions.spec.ts"
MODAL_WORKFLOWS = "tests/e2e/cross/modal-workflows.spec.ts"
ORDER_IMPORT = "tests/e2e/settings/order-import.spec.ts"
ORGANIZATION_ACCESS = "tests/e2e/settings/organization-access.spec.ts"
LIST_COLUMNS = "tests/e2e/settings/list-columns.spec.ts"
FORM_FIELDS = "tests/e2e/settings/form-fields.spec.ts"
SETTINGS_SPECS = (ORDER_IMPORT, ORGANIZATION_ACCESS, LIST_COLUMNS, FORM_FIELDS)
MODAL_MESSAGES = "tests/e2e/workbench/modal-messages.spec.ts"
MODAL_SOURCES = (
    (MODAL_WORKFLOWS, (
        "frontend/src/customers/", "frontend/H5/customers/", "backend/app/customers/",
        "frontend/src/business/orders/ledger/OrderPartyLink", "backend/app/business/orders/creation/create_roles/",
        "backend/app/business/orders/routers/order_events_router", "frontend/src/finance/deposits/", "frontend/H5/finance/deposits/", "backend/app/finance/deposits/",
    )),
    (ORDER_IMPORT, ("frontend/src/settings/imports/", "frontend/H5/settings/imports/", "backend/app/business/orders/importing/")),
    (ORGANIZATION_ACCESS, (
        "frontend/src/settings/users/", "frontend/H5/settings/users/", "frontend/src/settings/auth/",
        "frontend/H5/settings/auth/", "backend/app/settings/users/", "backend/app/settings/auth/",
    )),
    (LIST_COLUMNS, ("frontend/src/settings/lists/", "backend/app/settings/lists/")),
    (FORM_FIELDS, ("backend/app/settings/field_definitions/", "backend/app/shared/forms/")),
    (MODAL_MESSAGES, (
        "frontend/src/workbench/notifications/", "frontend/src/workbench/quick-access/ai_finder/",
        "backend/app/workbench/notifications/", "backend/app/workbench/ai_finder/",
    )),
)
FUND_ACTIONS_SOURCES = (
    "frontend/src/finance/", "frontend/H5/finance/", "backend/app/finance/",
    "frontend/src/workbench/quick-access/QuickAccess.tsx", "frontend/src/workbench/preferences/workbenchLayout.ts",
    "frontend/src/settings/users/roles/", "backend/app/settings/users/roles/",
)
PROFIT_ACCESS_SPEC = "tests/e2e/business/profit-allocation-access.spec.ts"
ORDER_RESALE_SOURCES = (
    "frontend/src/business/shared/order-create/", "frontend/src/business/shared/sale/",
    "frontend/src/business/orders/actions/useOrderCancellation.ts", "frontend/src/business/orders/actions/OrderCancellationModals.tsx",
    "frontend/src/business/inventory/InventoryPanel/useInventoryList.ts",
    "backend/app/business/orders/creation/", "backend/app/business/orders/actions/stock_sale",
    "backend/app/business/orders/event_processing/events.py",
    "backend/app/business/orders/event_processing/event_scenarios.py",
    "backend/app/business/orders/event_processing/events_validation.py",
    "frontend/src/business/shared/order_detail/useDetailCache.ts",
    "frontend/src/business/orders/ledger/useLedgerInlineEdit.ts",
    "frontend/src/business/inventory/InventoryPanel/useExecutionCache.ts",
)
ORDER_ACCESS_SOURCES = (
    "frontend/src/settings/users/roles/", "backend/app/settings/users/roles/",
    "frontend/src/business/orders/useOrdersPageController.tsx",
    "frontend/src/business/inventory/InventoryPanel/InventoryRowActions.tsx",
)
ORDER_ALLOCATION_SOURCES = (
    "frontend/src/business/orders/ledger/useLedgerController.ts",
    "frontend/src/business/profit_allocation/", "frontend/H5/business/orders/H5AllocationModal",
    "frontend/src/business/orders/ledger/OrdersLedgerRowActions.tsx",
    "backend/app/business/profit_allocation/", "backend/app/business/orders/routers/order_events_router.py",
)
QUICK_REGISTER_SPEC = "tests/e2e/finance/transfer-and-installment.spec.ts"
# 补充双端几何和退出保护检查，保留各入口原有的业务写入用例。
BUSINESS_MODAL_SOURCES = (
    "frontend/H5/business/H5Business.css",
    "frontend/H5/business/installments/InstallmentActionModal.css",
    "frontend/src/business/installments/modals/",
    "frontend/src/business/inventory/InventoryPanel/InventoryModals.tsx",
    "frontend/src/business/inventory/InventoryPanel/useInventoryActions.ts",
    "frontend/src/business/inventory/InventoryPanel/useInventoryController.tsx",
    "frontend/src/business/orders/actions/OrderCancellationModals.tsx",
    "frontend/src/business/orders/actions/useOrderCancellation.ts",
    "frontend/src/business/profit_allocation/OrderAllocationModal",
    "frontend/src/business/profit_allocation/useProfitAllocation.ts",
    "frontend/src/business/shared/cancellation/InventoryCancellationDialog.tsx",
    "frontend/src/business/shared/operations/",
    "frontend/src/business/shared/order-create/CreateBusinessModal.tsx",
    "frontend/src/business/shared/order_detail/OrderDetailDialog",
    "frontend/src/business/shared/rebate/",
    "frontend/src/business/shared/sale/SaleModal",
    "frontend/src/business/shared/sale/useSaleInitialization.ts",
    "frontend/src/business/shared/sale/useSaleSubmission.ts",
)
H5_SELECT_SOURCES = BUSINESS_MODAL_SOURCES + (
    "frontend/src/business/orders/ledger/LedgerExportTemplate", "frontend/src/settings/config_center/preferences/ExportPreferences",
    "frontend/src/business/shared/order-create/", "frontend/H5/business/shared/order-create/",
    "frontend/src/business/shared/sale/", "frontend/src/business/shared/cancellation/",
    "frontend/src/business/installments/components/", "frontend/src/business/installments/hooks/",
    "frontend/src/business/installments/logic/", "frontend/src/business/profit_allocation/",
    "frontend/src/finance/cashflow/CashflowModal", "frontend/src/finance/cashflow/CashflowDetails",
    "frontend/src/finance/deposits/DepositModal", "frontend/src/finance/deposits/DepositSourceOrderField",
    "frontend/src/finance/transfers/TransferModal", "frontend/src/finance/payroll/",
    "frontend/src/finance/reconciliation/modals/", "frontend/src/finance/shared/FundsActionModal",
    "frontend/src/finance/studio/StudioRegisterModal", "frontend/src/customers/profiles/CustomerCreateModal",
    "frontend/src/customers/counterparty/CounterpartyFormModals", "frontend/src/customers/leads/CustomerLeadPanel",
    "frontend/src/customers/shared/PartyExtraFields", "frontend/H5/customers/shared/H5CustomerForms",
    "frontend/src/settings/users/", "frontend/src/settings/config_center/business_categories/games/",
)
LOGIN_SPECS = (*AUTH_SPECS, VISUAL_SPEC)
BUSINESS_SEARCH_SPEC = "tests/e2e/business/ledger-entry-scope.spec.ts"
MODEL_CATALOG_SPEC = "tests/e2e/settings/model-and-catalog.spec.ts"
AUDIT_RECOVERY_SPEC = "tests/e2e/settings/audit-recovery.spec.ts"
NAVIGATION_SPEC = "tests/e2e/system/navigation-leaves.spec.ts"
CUSTOMER_FOLLOWUP_SPEC = "tests/e2e/customers/customer-followup.spec.ts"
CUSTOMER_LIST_SPECS = (*WECHAT_SPECS, VISUAL_SPEC, NAVIGATION_SPEC)
LEAD_API_SPECS = (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC, MODAL_WORKFLOWS, H5_MODAL_SELECT,
                  ROLE_PERMISSIONS_SPEC, *ORDER_SPECS)
PARTY_API_SPECS = (*LEAD_API_SPECS, *FINANCE_SPECS, FUND_ACTIONS_SPEC, *SETTINGS_SPECS,
                   "tests/e2e/business/ledger-entry-scope.spec.ts")
CUSTOMER_API_FILES = {
    "frontend/src/shared/api/customers.api.ts": PARTY_API_SPECS,
    "frontend/src/shared/api/counterparties.api.ts": PARTY_API_SPECS,
    "frontend/src/shared/api/partyRequests.ts": PARTY_API_SPECS,
    "frontend/src/shared/api/leads.api.ts": LEAD_API_SPECS,
}
CASHFLOW_SPECS = (*FINANCE_SPECS, "tests/e2e/cross/upgrade-integration.spec.ts", VISUAL_SPEC)
REPORT_SPECS = (VISUAL_SPEC, NAVIGATION_SPEC)
# 两张明细报表还被订单、资金写入流程用来核对结果。
REPORT_DETAIL_SPECS = (*REPORT_SPECS, "tests/e2e/cross/upgrade-integration.spec.ts", "tests/e2e/cross/finance-write-ui.spec.ts")
MOBILE_INVENTORY_SPECS = ("tests/e2e/cross/upgrade-integration.spec.ts", VISUAL_SPEC)
MOBILE_ORDER_LEDGER_SPECS = (
    "tests/e2e/cross/orders-lifecycle.spec.ts", "tests/e2e/cross/upgrade-integration.spec.ts", VISUAL_SPEC,
)
MOBILE_ORDER_DETAIL_SPECS = (*ORDER_SPECS, "tests/e2e/cross/upgrade-integration.spec.ts", VISUAL_SPEC)
WEIBO_SPECS = (
    "tests/e2e/workbench/weibo-erp.spec.ts",
    "tests/e2e/workbench/weibo-entry.spec.ts",
    "tests/e2e/workbench/weibo-workbench.spec.ts",
    "tests/e2e/workbench/weibo-chrome-reader.spec.ts",
    "tests/e2e/workbench/weibo-publisher.spec.ts",
    "tests/e2e/workbench/merchant-collection.spec.ts",
)
SOURCE_PREFIXES = (
    ("desktop/workbench/weibo_publisher/", WEIBO_SPECS),
    ("backend/app/workbench/weibo_publisher/", WEIBO_SPECS),
    ("frontend/src/workbench/weibo_publisher/", WEIBO_SPECS),
    ("frontend/H5/workbench/weibo_publisher/", WEIBO_SPECS),
    ("frontend/src/workbench/quick-access/ai_finder/", (VISUAL_SPEC,)),
    ("frontend/src/settings/ai_configuration/", (VISUAL_SPEC, NAVIGATION_SPEC, MODEL_CATALOG_SPEC)),
    ("frontend/src/settings/config_center/business_categories/games/", (MODEL_CATALOG_SPEC,)),
    ("frontend/src/settings/audit/", (VISUAL_SPEC, AUDIT_RECOVERY_SPEC)),
    ("backend/app/settings/ai_configuration/", (MODEL_CATALOG_SPEC,)),
    ("frontend/src/business/installments/components/", (*FINANCE_SPECS, VISUAL_SPEC)),
    ("frontend/src/business/installments/hooks/", (*FINANCE_SPECS, VISUAL_SPEC)),
    ("frontend/src/business/installments/logic/", (*FINANCE_SPECS, VISUAL_SPEC)),
    ("frontend/H5/customers/shared/", CUSTOMER_LIST_SPECS),
    ("frontend/H5/customers/wechat/", CUSTOMER_LIST_SPECS),
    ("backend/app/business/inventory_ledger/", (*ORDER_SPECS, *MOBILE_INVENTORY_SPECS)),
    ("backend/app/business/shared/cancellation/", (*ORDER_SPECS, *FINANCE_SPECS)),
    ("backend/app/finance/order_details/", (*ORDER_SPECS, *CASHFLOW_SPECS)),
    ("backend/app/business/installments/", FINANCE_SPECS),
    ("frontend/src/customers/wechat/", WECHAT_SPECS),
    ("backend/app/customers/wechat/", WECHAT_SPECS),
    ("backend/app/customers/followups/", (*WECHAT_SPECS, CUSTOMER_FOLLOWUP_SPEC)),
    ("backend/app/customers/leads/followups/", (CUSTOMER_FOLLOWUP_SPEC,)),
    ("backend/app/customers/shared/", (*WECHAT_SPECS, CUSTOMER_FOLLOWUP_SPEC)),
    ("frontend/src/workbench/quick-access/", (*WECHAT_SPECS, QUICK_REGISTER_SPEC)),
    ("frontend/src/workbench/preferences/", (VISUAL_SPEC, QUICK_REGISTER_SPEC)),
    ("frontend/src/business/inventory/InventoryPanel/", MOBILE_INVENTORY_SPECS),
    ("frontend/H5/business/inventory/InventoryPanel/", MOBILE_INVENTORY_SPECS),
    ("frontend/H5/business/orders/ledger/", MOBILE_ORDER_LEDGER_SPECS),
    ("frontend/src/business/orders/", ORDER_SPECS),
    ("frontend/src/business/shared/cancellation/", (*ORDER_SPECS, *FINANCE_SPECS, VISUAL_SPEC)),
    ("frontend/src/business/shared/operations/", ORDER_SPECS),
    ("frontend/H5/business/shared/order-create/", (*ORDER_SPECS, VISUAL_SPEC)),
    ("frontend/H5/workbench/", (VISUAL_SPEC, QUICK_REGISTER_SPEC)),
    ("frontend/H5/finance/overview/", (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC)),
    ("frontend/H5/finance/transfers/", (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC)),
    ("frontend/H5/finance/studio/", (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC)),
    ("frontend/src/finance/transfers/", (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC)),
    ("backend/app/finance/overview/", (*CASHFLOW_SPECS, NAVIGATION_SPEC)),
    ("frontend/H5/operations/", REPORT_SPECS),
    ("frontend/src/operations/", REPORT_SPECS),
    ("frontend/src/business/shared/order-create/", (*ORDER_SPECS, VISUAL_SPEC)),
    ("frontend/H5/business/shared/order_detail/", MOBILE_ORDER_DETAIL_SPECS),
    ("frontend/H5/business/shared/", MOBILE_ORDER_LEDGER_SPECS),
    ("frontend/src/business/shared/order_detail/", (*ORDER_SPECS, "tests/e2e/cross/upgrade-integration.spec.ts")),
    ("backend/app/business/orders/", ORDER_SPECS),
    ("frontend/src/finance/payroll/", (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC)),
    ("frontend/src/finance/", FINANCE_SPECS),
    ("backend/app/finance/", FINANCE_SPECS),
    ("frontend/src/settings/auth/", AUTH_SPECS),
    ("frontend/src/settings/config_center/", (VISUAL_SPEC,)),
    ("frontend/H5/settings/", (VISUAL_SPEC,)),
    ("backend/app/settings/auth/", AUTH_SPECS),
    ("backend/app/settings/users/", AUTH_SPECS),
)
SOURCE_FILES = {
    "frontend/H5/business/H5Business.css": MOBILE_ORDER_LEDGER_SPECS,
    "frontend/H5/business/installments/H5Contracts.css": (VISUAL_SPEC,),
    "frontend/H5/business/installments/H5Contracts.tsx": (VISUAL_SPEC,),
    "frontend/src/finance/cashflow/CashflowTab.tsx": CASHFLOW_SPECS,
    "frontend/src/finance/FinancePage.css": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/overview/OverviewTab.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/overview/AvailableBalanceTrend.tsx": FINANCE_SPECS,
    "frontend/src/finance/overview/DesktopFundsOverview.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/overview/DesktopFundsOverview.css": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/overview/fundsComposition.ts": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/overview/useOverviewPools.ts": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/studio/StudioExpensePanel.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/shared/AmountCountSummary.tsx": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/src/finance/shared/AmountCountSummary.css": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/H5/finance/shared/H5CashflowTotals.tsx": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/H5/finance/payroll/H5Payroll.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/H5/finance/payroll/H5Payroll.css": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/deposits/DepositSection.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/H5/finance/deposits/H5Deposits.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/H5/finance/deposits/H5Deposits.css": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/reconciliation/ReconciliationTab.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/src/finance/reconciliation/AccountCheckPanel.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/H5/finance/reconciliation/H5Reconciliation.tsx": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/H5/finance/reconciliation/H5Reconciliation.css": (*FINANCE_SPECS, VISUAL_SPEC, NAVIGATION_SPEC),
    "frontend/H5/finance/shared/H5FinanceReport.tsx": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/H5/finance/shared/H5FinanceReport.css": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/H5/finance/shared/H5FundsShell.css": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/H5/finance/cashflow/H5Cashflow.tsx": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/H5/finance/cashflow/H5Cashflow.css": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "backend/app/customers/shared/wechat_contact_identity.py": WECHAT_SPECS,
    "backend/app/business/inventory/inventory.py": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "backend/app/operations/schemas.py": (*CASHFLOW_SPECS, NAVIGATION_SPEC),
    "backend/app/operations/reports/investment.py": (INVESTMENT_SPEC, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/profit/InvestmentReport.tsx": (REPORT_TREND_DETAILS_SPEC, INVESTMENT_SPEC, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/daily/DailyPnlReport.tsx": (*REPORT_SPECS, REPORT_TREND_DETAILS_SPEC),
    "frontend/src/operations/reports/daily/DailyTrendChart.tsx": (*REPORT_SPECS, REPORT_TREND_DETAILS_SPEC),
    "frontend/src/operations/reports/profit/InvestmentChart.tsx": (REPORT_TREND_DETAILS_SPEC,),
    "frontend/src/operations/reports/profit/InvestmentChart.css": (REPORT_TREND_DETAILS_SPEC,),
    "frontend/src/operations/reports/charts/CycleTrendChart.tsx": (REPORT_TREND_DETAILS_SPEC,),
    "frontend/src/operations/reports/charts/BuyerTrendChart.tsx": (REPORT_TREND_DETAILS_SPEC,),
    "frontend/src/operations/reports/profit/ProfitTrendChart.tsx": (REPORT_TREND_DETAILS_SPEC, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/profit/MonthlyCashflowChart.tsx": (REPORT_TREND_DETAILS_SPEC, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/charts/LossTrendChart.tsx": (*REPORT_SPECS, REPORT_TREND_DETAILS_SPEC),
    "backend/app/operations/reports/daily_pnl.py": REPORT_SPECS,
    "backend/app/operations/reports/analysis.py": (REPORT_TREND_DETAILS_SPEC, *REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "backend/app/operations/reports/personnel_performance.py": (*REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/AnalysisReport.tsx": (REPORT_TREND_DETAILS_SPEC, *REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/PerformanceOrdersModal.tsx": (*REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/ReportDetailModal.tsx": (REPORT_TREND_DETAILS_SPEC, ANALYSIS_DETAILS_SPEC,),
    "frontend/src/operations/reports/OutstandingDepositsModal.tsx": (ANALYSIS_DETAILS_SPEC,),
    "frontend/src/operations/reports/DataCenterPanel.tsx": (*REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/profit/MonthlyPnlReport.tsx": (REPORT_TREND_DETAILS_SPEC, *REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "backend/app/operations/reports/monthly_details.py": (ANALYSIS_DETAILS_SPEC,),
    "backend/app/operations/reports/period_adjustments.py": (*REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "backend/app/operations/reports/monthly_pnl.py": (*REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "backend/app/operations/data_center.py": (*REPORT_SPECS, ANALYSIS_DETAILS_SPEC),
    "backend/app/business/shared/recovered_sale.py": (*FINANCE_SPECS, *ORDER_SPECS),
    **CUSTOMER_API_FILES,
    "frontend/src/customers/counterparty/useCounterpartyForm.ts": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC, H5_MODAL_SELECT),
    "frontend/src/customers/CustomersPage.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/CustomersPage.css": CUSTOMER_LIST_SPECS,
    "frontend/src/customers/shared/PartyDetailDrawer.tsx": CUSTOMER_LIST_SPECS,
    "frontend/src/customers/shared/PartyDetailDrawer.css": CUSTOMER_LIST_SPECS,
    "frontend/src/customers/profiles/CustomerPanel.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/H5/customers/shared/useH5CustomerNavigation.ts": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/profiles/CustomerEditModal.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/counterparty/CounterpartyFormModals.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/leads/useCustomerLeadActions.ts": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/leads/useLeadRegistration.ts": (CUSTOMER_FOLLOWUP_SPEC, H5_MODAL_SELECT, MODAL_WORKFLOWS),
    "frontend/src/customers/leads/useLeadResolution.ts": (CUSTOMER_FOLLOWUP_SPEC, H5_MODAL_SELECT, MODAL_WORKFLOWS),
    "frontend/src/customers/leads/LeadResolutionModals.tsx": (CUSTOMER_FOLLOWUP_SPEC, H5_MODAL_SELECT, MODAL_WORKFLOWS),
    "frontend/src/customers/leads/useLeadAssignment.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/counterparty/useCounterpartyController.ts": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/counterparty/useCounterpartyColumns.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/profiles/CustomerDetailDrawer.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/counterparty/CounterpartyDetailDrawer.tsx": CUSTOMER_LIST_SPECS,
    "frontend/src/customers/shared/PartyExtraFields.tsx": CUSTOMER_LIST_SPECS,
    "frontend/src/customers/counterparty/CounterpartyPanel.tsx": CUSTOMER_LIST_SPECS,
    "frontend/src/customers/leads/CustomerLeadPanel.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/leads/useCustomerLeadList.ts": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/profiles/ProfileLeadRegistration.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/leads/LeadRegistrationModal.tsx": (CUSTOMER_FOLLOWUP_SPEC, H5_MODAL_SELECT, MODAL_WORKFLOWS),
    "frontend/src/customers/profiles/CustomerLatestFollowup.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/profiles/CustomerLeadSection.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/leads/LeadDetailFields.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/customers/counterparty/CounterpartyMergeModal.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/profiles/CustomerMergeModal.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/shared/PartyMergeDialog.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/src/customers/leads/LeadFollowupModal.tsx": (CUSTOMER_FOLLOWUP_SPEC,),
    "frontend/H5/customers/shared/H5PartyList.tsx": (*CUSTOMER_LIST_SPECS, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/H5/customers/leads/H5LeadDetail.tsx": CUSTOMER_LIST_SPECS,
    "frontend/src/workbench/WorkbenchPage.tsx": (*WECHAT_SPECS, QUICK_REGISTER_SPEC),
    "frontend/src/business/shared/rebate/RebateDetails.tsx": ("tests/e2e/cross/inventory-rebate-nest.spec.ts",),
    "frontend/src/finance/cashflow/CashflowDetails.tsx": (
        *FINANCE_SPECS, "tests/e2e/cross/upgrade-integration.spec.ts", "tests/e2e/cross/inventory-rebate-nest.spec.ts",
    ),
    "frontend/src/business/shared/order_detail/OrderDetailDialog.tsx": MOBILE_ORDER_DETAIL_SPECS,
    "frontend/src/business/shared/order_detail/OrderDetailDialog.css": MOBILE_ORDER_DETAIL_SPECS,
    "frontend/src/business/orders/ledger/OrdersLedgerRowActions.tsx": (*ORDER_SPECS, "tests/e2e/cross/upgrade-integration.spec.ts"),
    "frontend/src/business/businessPanels.ts": (*ORDER_SPECS, *CASHFLOW_SPECS, NAVIGATION_SPEC),
    "frontend/src/business/inventory/InventoryPanel.tsx": (*ORDER_SPECS, *MOBILE_INVENTORY_SPECS),
    "frontend/src/business/OrdersPage.tsx": (*ORDER_SPECS, BUSINESS_SEARCH_SPEC),
    "frontend/src/business/shared/businessSearch.ts": (BUSINESS_SEARCH_SPEC,),
    "backend/app/shared/orders/party_search.py": (BUSINESS_SEARCH_SPEC,),
    "frontend/src/finance/FinancePage.tsx": (*FINANCE_SPECS, BUSINESS_SEARCH_SPEC, AUDIT_RECOVERY_SPEC),
    "frontend/src/finance/shared/financeRecordScope.ts": (AUDIT_RECOVERY_SPEC,),
    "frontend/src/settings/audit/AuditPanel.tsx": (VISUAL_SPEC, AUDIT_RECOVERY_SPEC),
    "frontend/src/settings/audit/auditHelpers.ts": (VISUAL_SPEC, AUDIT_RECOVERY_SPEC),
    "frontend/src/business/shared/cancellation/InstallmentRefundFields.tsx": (*ORDER_SPECS, *CASHFLOW_SPECS),
    "frontend/src/business/installments/InstallmentsPanel.tsx": (VISUAL_SPEC,),
    "frontend/src/business/installments/InstallmentsPanel.css": (VISUAL_SPEC,),
    "frontend/src/business/installments/components/contractColumns.tsx": (VISUAL_SPEC,),
    "frontend/src/business/inventory/InventoryPanel/InventoryLedger.tsx": MOBILE_INVENTORY_SPECS,
    "frontend/src/customers/profiles/CustomerCreateModal.tsx": (VISUAL_SPEC, CUSTOMER_FOLLOWUP_SPEC),
    "frontend/src/operations/reports/charts/MonthlyAmountTrend.tsx": (REPORT_TREND_DETAILS_SPEC, ANALYSIS_DETAILS_SPEC),
    "frontend/src/operations/reports/commission/CommissionRankingReport.tsx": (ANALYSIS_DETAILS_SPEC, *REPORT_DETAIL_SPECS),
    "frontend/src/operations/reports/profit/OrderProfitReport.tsx": (ANALYSIS_DETAILS_SPEC,
        *REPORT_DETAIL_SPECS, "tests/e2e/cross/business-write.spec.ts", "tests/e2e/finance/transfer-and-installment.spec.ts",
    ),
    "frontend/src/operations/reports/commission/CommissionReport.tsx": (REPORT_TREND_DETAILS_SPEC, *REPORT_DETAIL_SPECS, "tests/e2e/cross/orders-lifecycle.spec.ts"),
    "frontend/src/settings/SettingsPage.tsx": (VISUAL_SPEC,),
    "frontend/src/settings/configCatalog.ts": (VISUAL_SPEC,),
    "frontend/src/settings/panels/panelRegistry.tsx": (VISUAL_SPEC,),
    "frontend/src/settings/auth/LoginPage.tsx": LOGIN_SPECS,
    "frontend/src/settings/auth/LoginAside.tsx": LOGIN_SPECS,
    "frontend/src/settings/auth/LoginPage.css": LOGIN_SPECS,
    "frontend/H5/settings/auth/H5Mountains.svg": LOGIN_SPECS,
    "frontend/H5/settings/auth/H5Login.css": LOGIN_SPECS,
    "frontend/src/settings/auth/useLoginBackground.ts": LOGIN_SPECS,
    "frontend/src/shared/api/loginBackground.api.ts": LOGIN_SPECS,
    "frontend/src/shared/hooks/useDayImage.ts": (VISUAL_SPEC,),
    "frontend/src/shared/api/weiboProducts.api.ts": WEIBO_SPECS,
    "frontend/src/shared/api/weiboWorkbench.api.ts": WEIBO_SPECS,
    "backend/app/domain/weibo.py": WEIBO_SPECS,
    "backend/app/workbench/overview/day_schedule.py": (VISUAL_SPEC,),
    "backend/app/workbench/overview/day_schedule_images.py": (VISUAL_SPEC,),
    "backend/app/workbench/overview/router.py": (VISUAL_SPEC,),
    "frontend/src/settings/auth/LogoutButton.tsx": (*AUTH_SPECS, VISUAL_SPEC),
    "frontend/src/settings/auth/useLogoutToWorkbench.ts": (*AUTH_SPECS, VISUAL_SPEC),
}


def select(paths: list[str], full: bool) -> tuple[str, list[str]]:
    if full:
        return "all", []
    selected: list[str] = []
    for path in paths:
        parts = PurePosixPath(path).parts
        if not path or path.startswith("/") or ".." in parts or any(ch in path for ch in "\r\n\x00"):
            return "all", []
        if path in SHARED or (path.startswith(SHARED_PREFIXES) and path not in CUSTOMER_API_FILES):
            return "all", []
        if path in {"frontend/playwright.mock.config.ts", "frontend/scripts/testing/mock-build.mjs", "tests/e2e/support/ui-data.ts", "tests/e2e/support/ui-mock.ts"} or (
            path.startswith("tests/fixtures/shared/ui/") and path.endswith(".json")
        ):
            specs = (VISUAL_SPEC, NAVIGATION_SPEC, BUSINESS_MODAL_SPEC, H5_MODAL_SELECT, MODAL_MESSAGES,
                     "tests/e2e/system/smoke.spec.ts", "tests/e2e/system/fallback.spec.ts",
                     "tests/e2e/cross/business-write.spec.ts")
        elif path == "tests/e2e/workbench/weibo-offline.ts":
            specs = WEIBO_SPECS
        elif path == "tests/e2e/workbench/weibo-publisher-host.ts":
            specs = ("tests/e2e/workbench/weibo-publisher.spec.ts",)
        elif path == "tests/e2e/support/weibo-screenshots.ts":
            specs = WEIBO_SPECS
        elif path == "tests/e2e/support/h5-modal-select.ts":
            specs = (H5_MODAL_SELECT, BUSINESS_MODAL_SPEC, FUND_ACTIONS_SPEC, MODAL_WORKFLOWS,
                     ORDER_IMPORT, MODAL_MESSAGES, ROLE_PERMISSIONS_SPEC)
        elif path == "tests/e2e/support/default-workspace.ts":
            specs = (FUND_ACTIONS_SPEC, ORGANIZATION_ACCESS, MODAL_MESSAGES, "tests/e2e/system/fallback.spec.ts")
        elif path == "tests/e2e/support/modal-workflows.ts":
            specs = (MODAL_WORKFLOWS, *SETTINGS_SPECS, MODAL_MESSAGES, ROLE_PERMISSIONS_SPEC, H5_MODAL_SELECT, *WEIBO_SPECS)
        elif path == "tests/e2e/support/import-workbook.ts":
            specs = ("tests/e2e/cross/business-write.spec.ts", ORDER_IMPORT, ROLE_PERMISSIONS_SPEC)
        elif path in {
            "tests/e2e/settings/auth/role-actions.ts", "tests/e2e/settings/auth/role-fixtures.ts",
            "tests/e2e/settings/auth/role-pages.ts",
        }:
            specs = (ROLE_PERMISSIONS_SPEC,)
        elif path == "tests/e2e/finance/fund-checks.ts":
            specs = (FUND_ACTIONS_SPEC,)
        elif path.startswith("tests/e2e/"):
            if not path.endswith(".spec.ts"):
                return "all", []
            specs = (path,)
        else:
            specs = SOURCE_FILES.get(path) or next(
                (specs for prefix, specs in SOURCE_PREFIXES if path.startswith(prefix)), ()
            )
            if path.startswith(FUND_ACTIONS_SOURCES):
                specs = (*specs, FUND_ACTIONS_SPEC)
            if path.startswith(BUSINESS_MODAL_SOURCES):
                specs = (*specs, BUSINESS_MODAL_SPEC)
            if path.startswith(ORDER_RESALE_SOURCES + ORDER_ALLOCATION_SOURCES):
                specs = (*specs, ORDER_RESALE_SPEC)
            if path.startswith(ORDER_ACCESS_SOURCES + ORDER_ALLOCATION_SOURCES):
                specs = (*specs, PROFIT_ACCESS_SPEC)
            specs = (*specs, *(spec for spec, prefixes in MODAL_SOURCES if path.startswith(prefixes)))
            if path.startswith(("frontend/src/settings/SettingsPage", "frontend/src/settings/configCatalog",
                                "frontend/src/settings/panels/", "frontend/H5/settings/H5Settings.")):
                specs = (*specs, *SETTINGS_SPECS)
            elif path.startswith(("frontend/src/settings/config_center/field_configuration/form_fields/",
                                  "frontend/H5/settings/config_center/field_configuration/H5Form")):
                specs = (*specs, FORM_FIELDS)
            elif path.startswith(("frontend/src/settings/config_center/field_configuration/list_columns/",
                                  "frontend/H5/settings/config_center/field_configuration/H5List")):
                specs = (*specs, LIST_COLUMNS)
            elif path.startswith(("frontend/src/settings/config_center/", "frontend/H5/settings/config_center/",
                                  "frontend/src/settings/business_dictionary/", "backend/app/settings/options/")):
                specs = (*specs, LIST_COLUMNS, FORM_FIELDS)
            elif path.startswith("frontend/src/settings/shared/OptionDictionarySection"):
                specs = (*specs, VISUAL_SPEC, MODEL_CATALOG_SPEC, LIST_COLUMNS, FORM_FIELDS)
            if path.startswith(("frontend/src/settings/users/", "backend/app/settings/users/",
                                "backend/app/settings/auth/session.py", "frontend/src/settings/auth/UserCenterPage")):
                specs = (*specs, ROLE_PERMISSIONS_SPEC)
            if path.startswith(H5_SELECT_SOURCES):
                specs = (*specs, H5_MODAL_SELECT)
        for spec in specs:
            if not (ROOT / spec).is_file():
                return "all", []
            if spec not in selected:
                selected.append(spec)
    return ("selected", selected) if selected else ("none", [])


def main() -> None:
    release = os.environ.get("E2E_RELEASE_SHA")
    if release and os.environ.get("E2E_FULL_SUITE", "").lower() == "false":
        # Use the checked-out release commit, including any generated version commit.
        planner = runpy.run_path(str(ROOT / "scripts/ops/local_release.py"))["release_test_plan"]
        plan = planner(release, {"commit": os.environ.get("CI_BASE_SHA")}, browser_only=True)
        mode = plan.get("e2e_mode", "all" if plan["mode"] == "full" else "none")
        print(f"e2e_mode={mode}")
        print("e2e_paths=" + ",".join(plan.get("e2e_paths", [])))
        print("e2e_grep=" + plan.get("e2e_grep", ""))
        return
    raw = os.environ.get("E2E_CHANGED_PATHS", "")
    mode, paths = select(raw.split(",") if raw else [], os.environ.get("E2E_FULL_SUITE", "false").lower() != "false")
    print(f"e2e_mode={mode}")
    print(f"e2e_paths={','.join(paths)}")


if __name__ == "__main__":
    main()
