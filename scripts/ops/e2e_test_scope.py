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
    "frontend/VERSION",
    "frontend/H5/VERSION",
    "frontend/src/app/",
    "frontend/src/shared/",
    "backend/app/core/",
    "backend/app/domain/",
    "backend/app/shared/",
)

# 从关键业务源码选择现有的真实前后端联动规格。
BUSINESS_WRITE = "tests/e2e/cross/business-write.spec.ts"
ORDER_DETAIL = "tests/e2e/cross/orders-lifecycle.spec.ts"
ORDER_SPECS = (BUSINESS_WRITE, ORDER_DETAIL)
FINANCE_WRITE = "tests/e2e/cross/finance-write-ui.spec.ts"
TRANSFER = "tests/e2e/finance/transfer-and-installment.spec.ts"
FINANCE_SPECS = (FINANCE_WRITE, TRANSFER)
AUTH_SPECS = ("tests/e2e/settings/auth/auth-login.spec.ts", "tests/e2e/settings/auth/role-switch.spec.ts")
ORDER_IMPORT = "tests/e2e/settings/order-import.spec.ts"
SMOKE_SPEC = "tests/e2e/system/smoke.spec.ts"
IMPORT_SPECS = (ORDER_IMPORT, BUSINESS_WRITE)
TRADE_SPECS = (*ORDER_SPECS, *FINANCE_SPECS)
CORE_SPECS = (*TRADE_SPECS, *AUTH_SPECS, ORDER_IMPORT, SMOKE_SPEC)

# 档案接口同时影响建单、资金和导入。其他共享接口仍然全量兜底。
CUSTOMER_API_FILES = {
    "frontend/src/shared/api/customers.api.ts": (*TRADE_SPECS, ORDER_IMPORT),
    "frontend/src/shared/api/counterparties.api.ts": (*TRADE_SPECS, ORDER_IMPORT),
    "frontend/src/shared/api/partyRequests.ts": (*TRADE_SPECS, ORDER_IMPORT),
    "frontend/src/shared/api/leads.api.ts": ORDER_SPECS,
}
SOURCE_PREFIXES = (
    # 首个匹配项生效，子目录排在所属目录之前。
    ("backend/app/business/installments/", FINANCE_SPECS),
    ("backend/app/business/inventory_ledger/", ORDER_SPECS),
    ("backend/app/business/orders/importing/", (*ORDER_SPECS, ORDER_IMPORT)),
    ("backend/app/business/profit_allocation/", ORDER_SPECS),
    ("backend/app/business/shared/cancellation/", TRADE_SPECS),
    ("backend/app/customers/", TRADE_SPECS),
    ("backend/app/finance/order_details/", TRADE_SPECS),
    ("backend/app/settings/ai_configuration/", CORE_SPECS),
    ("backend/app/settings/auth/", AUTH_SPECS),
    ("backend/app/settings/field_definitions/", CORE_SPECS),
    ("backend/app/settings/lists/", CORE_SPECS),
    ("backend/app/settings/options/", CORE_SPECS),
    ("backend/app/settings/users/", AUTH_SPECS),
    ("backend/app/workbench/ai_finder/", CORE_SPECS),
    ("backend/app/workbench/notifications/", CORE_SPECS),
    ("backend/app/workbench/weibo_publisher/", CORE_SPECS),
    ("desktop/workbench/weibo_publisher/", CORE_SPECS),
    ("frontend/H5/business/H5Business.css", ORDER_SPECS),
    ("frontend/H5/business/installments/InstallmentActionModal.css", FINANCE_SPECS),
    ("frontend/H5/business/inventory/InventoryPanel/", ORDER_SPECS),
    ("frontend/H5/business/orders/H5AllocationModal", ORDER_SPECS),
    ("frontend/H5/business/orders/ledger/", ORDER_SPECS),
    ("frontend/H5/business/shared/", ORDER_SPECS),
    ("frontend/H5/customers/", TRADE_SPECS),
    ("frontend/H5/finance/", FINANCE_SPECS),
    ("frontend/H5/operations/", TRADE_SPECS),
    ("frontend/H5/settings/auth/", AUTH_SPECS),
    ("frontend/H5/settings/imports/", IMPORT_SPECS),
    ("frontend/H5/settings/users/", AUTH_SPECS),
    ("frontend/H5/workbench/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/business/installments/components/", FINANCE_SPECS),
    ("frontend/src/business/installments/hooks/", FINANCE_SPECS),
    ("frontend/src/business/installments/logic/", FINANCE_SPECS),
    ("frontend/src/business/installments/modals/", FINANCE_SPECS),
    ("frontend/src/business/inventory/InventoryPanel/", ORDER_SPECS),
    ("frontend/src/business/orders/", ORDER_SPECS),
    ("frontend/src/business/profit_allocation/", ORDER_SPECS),
    ("frontend/src/business/shared/cancellation/", TRADE_SPECS),
    ("frontend/src/business/shared/operations/", ORDER_SPECS),
    ("frontend/src/business/shared/order-create/", ORDER_SPECS),
    ("frontend/src/business/shared/order_detail/", ORDER_SPECS),
    ("frontend/src/business/shared/rebate/", FINANCE_SPECS),
    ("frontend/src/business/shared/sale/", TRADE_SPECS),
    ("frontend/src/customers/", TRADE_SPECS),
    ("frontend/src/finance/", FINANCE_SPECS),
    ("frontend/src/operations/", TRADE_SPECS),
    ("frontend/src/settings/SettingsPage", (ORDER_IMPORT, SMOKE_SPEC)),
    ("frontend/src/settings/ai_configuration/", CORE_SPECS),
    ("frontend/src/settings/audit/", CORE_SPECS),
    ("frontend/src/settings/auth/", AUTH_SPECS),
    ("frontend/src/settings/business_dictionary/", CORE_SPECS),
    ("frontend/src/settings/configCatalog", (ORDER_IMPORT, SMOKE_SPEC)),
    ("frontend/src/settings/config_center/", CORE_SPECS),
    ("frontend/src/settings/imports/", IMPORT_SPECS),
    ("frontend/src/settings/lists/", CORE_SPECS),
    ("frontend/src/settings/panels/", (ORDER_IMPORT, SMOKE_SPEC)),
    ("frontend/src/settings/shared/OptionDictionarySection", CORE_SPECS),
    ("frontend/src/settings/users/", AUTH_SPECS),
    ("frontend/src/workbench/notifications/", CORE_SPECS),
    ("frontend/src/workbench/preferences/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/workbench/ai_finder/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/workbench/quick-access/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/workbench/weibo_publisher/", CORE_SPECS),
    ("backend/app/business/orders/", ORDER_SPECS),
    ("backend/app/finance/", FINANCE_SPECS),
    ("frontend/H5/settings/", CORE_SPECS),
)

SOURCE_FILES = {
    **CUSTOMER_API_FILES,
    "tests/e2e/support/modal-workflows.ts": (ORDER_IMPORT,),
    "tests/e2e/support/import-workbook.ts": (ORDER_IMPORT,),
    "tests/e2e/support/delivery-proof.ts": FINANCE_SPECS,
    "tests/e2e/support/funding-account.ts": (ORDER_DETAIL, FINANCE_WRITE),
    "tests/e2e/support/order-participant.ts": (ORDER_DETAIL, FINANCE_WRITE),
    "tests/e2e/support/order-account.ts": (BUSINESS_WRITE, *FINANCE_SPECS),
    "tests/e2e/support/order-ledger.ts": (*ORDER_SPECS, FINANCE_WRITE),
    "tests/e2e/support/party-selection.ts": FINANCE_SPECS,
    "tests/e2e/support/write-confirmation.ts": FINANCE_SPECS,
    "backend/app/business/inventory/inventory.py": TRADE_SPECS,
    "backend/app/business/shared/recovered_sale.py": TRADE_SPECS,
    "backend/app/operations/data_center.py": TRADE_SPECS,
    "backend/app/operations/reports/analysis.py": TRADE_SPECS,
    "backend/app/operations/reports/daily_pnl.py": TRADE_SPECS,
    "backend/app/operations/reports/investment.py": TRADE_SPECS,
    "backend/app/operations/reports/monthly_details.py": TRADE_SPECS,
    "backend/app/operations/reports/monthly_pnl.py": TRADE_SPECS,
    "backend/app/operations/reports/period_adjustments.py": TRADE_SPECS,
    "backend/app/operations/reports/personnel_performance.py": TRADE_SPECS,
    "backend/app/operations/schemas.py": TRADE_SPECS,
    "backend/app/workbench/overview/day_schedule.py": CORE_SPECS,
    "backend/app/workbench/overview/day_schedule_images.py": CORE_SPECS,
    "backend/app/workbench/overview/router.py": CORE_SPECS,
    "frontend/H5/business/installments/H5Contracts.css": FINANCE_SPECS,
    "frontend/H5/business/installments/H5Contracts.tsx": FINANCE_SPECS,
    "frontend/src/business/OrdersPage.tsx": ORDER_SPECS,
    "frontend/src/business/businessPanels.ts": TRADE_SPECS,
    "frontend/src/business/shared/ledgerForms.ts": TRADE_SPECS,
    "frontend/src/business/installments/InstallmentsPanel.css": FINANCE_SPECS,
    "frontend/src/business/installments/InstallmentsPanel.tsx": FINANCE_SPECS,
    "frontend/src/business/inventory/InventoryPanel.tsx": ORDER_SPECS,
    "frontend/src/business/shared/businessSearch.ts": ORDER_SPECS,
    **{f"frontend/src/business/{file}": TRADE_SPECS for file in (
        "inventory/InventoryPanel/modals/InventoryModals.tsx", "inventory/InventoryPanel/actions/InventoryRowActions.tsx",
        "inventory/InventoryPanel/actions/useInventoryActions.ts", "inventory/InventoryPanel/useInventoryController.tsx",
        "orders/actions/OrderActionModals.tsx", "orders/actions/useOrderActionModals.ts",
    )},
    **{f"frontend/src/business/{file}": ORDER_SPECS for file in (
        "orders/actions/useOrderOffsale.ts",
        "shared/operations/consignment/OrderConsignmentModal.tsx", "shared/operations/consignment/consignment-logic.ts",
        "shared/operations/consignment/consignmentRequests.ts", "shared/operations/consignment/useConsignmentListings.ts",
        "shared/operations/offsale/useOffsaleTarget.ts", "shared/operations/offsale/offsale-modal.tsx", "shared/operations/offsale/system-offsale.ts",
    )},
    "frontend/src/business/orders/actions/OrderModals.tsx": ORDER_SPECS,
    "frontend/src/workbench/WorkbenchPage.tsx": (SMOKE_SPEC, TRANSFER),
}
MOCK_SOURCES = {
    "frontend/playwright.mock.config.ts", "frontend/scripts/testing/mock-build.mjs",
    "tests/e2e/support/ui-data.ts", "tests/e2e/support/ui-mock.ts", "tests/e2e/support/ui-runtime.ts", "tests/e2e/support/ui-matrix.ts",
}


def needs_ui_smoke(paths: list[str]) -> bool:
    return any(
        (path.startswith(("frontend/src/", "frontend/H5/")) and path.endswith((".tsx", ".css")))
        or (path.startswith("frontend/scripts/ui/") and path.endswith(".mjs"))
        or path == "frontend/src/shared/forms/fixedFormPurposes.json"
        for path in paths
    )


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
        if path in MOCK_SOURCES or (path.startswith("tests/fixtures/shared/ui/") and path.endswith(".json")):
            specs = (SMOKE_SPEC, BUSINESS_WRITE)
        elif path in SOURCE_FILES:
            specs = SOURCE_FILES[path]
        elif path.startswith("tests/e2e/"):
            if path not in CORE_SPECS:
                return "all", []
            specs = (path,)
        else:
            specs = next((group for prefix, group in SOURCE_PREFIXES if path.startswith(prefix)), ())
            if not specs and path.startswith(("frontend/src/", "frontend/H5/", "backend/app/")):
                return "all", []
        for spec in specs:
            if not (ROOT / spec).is_file():
                return "all", []
            if spec not in selected:
                selected.append(spec)
    # 完成原有业务映射后再追加，不能让通用冒烟掩盖未知页面。
    if needs_ui_smoke(paths) and SMOKE_SPEC not in selected:
        if not (ROOT / SMOKE_SPEC).is_file():
            return "all", []
        selected.append(SMOKE_SPEC)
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
