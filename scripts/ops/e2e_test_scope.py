#!/usr/bin/env python3
"""Select browser specs for changed sources and specs, or all for shared inputs."""
from __future__ import annotations

import ast
from functools import lru_cache
import os
import runpy
import subprocess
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
FINANCE_ROLE_SPECS = (*FINANCE_SPECS, AUTH_SPECS[1])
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

# 已核对的通知调用方。导入规格不读取工作台通知，也不调用消息规则。
NOTIFICATION_SOURCES = {
    'frontend/src/shared/api/notifications.api.ts': (*ORDER_SPECS, SMOKE_SPEC, TRANSFER, *AUTH_SPECS),
    'backend/app/shared/notification_rules.py': (*TRADE_SPECS, *AUTH_SPECS, SMOKE_SPEC),
}
INBOX_SPECS = (SMOKE_SPEC, TRANSFER, *AUTH_SPECS)
for _name in ('pagination', 'preferences', 'query', 'router', 'schemas'):
    NOTIFICATION_SOURCES[f'backend/app/workbench/notifications/{_name}.py'] = INBOX_SPECS
NOTIFICATION_SOURCES['frontend/H5/settings/config_center/business_rules/H5Reminders.css'] = (SMOKE_SPEC, *AUTH_SPECS)


@lru_cache(maxsize=2)
def notification_consumers_known():
    """A new direct caller outside the reviewed business chains restores the full E2E scope."""
    checked = (
        ('backend/app/', '.py', 'notification_rules',
         ('backend/app/workbench/notifications/', 'backend/app/business/profit_allocation/',
          'backend/app/finance/reconciliation/', 'backend/app/shared/reminder_config.py')),
        ('frontend/', ('.ts', '.tsx'), 'notifications.api',
         ('frontend/src/workbench/', 'frontend/src/business/profit_allocation/')),
    )
    try:
        for directory, suffix, needle, allowed in checked:
            for source in (ROOT / directory).rglob('*'):
                if source.suffix not in (suffix if isinstance(suffix, tuple) else (suffix,)) or source.is_symlink():
                    continue
                path = source.relative_to(ROOT).as_posix()
                if path in ('backend/app/shared/notification_rules.py',
                            'frontend/src/shared/api/notifications.api.ts'):
                    continue
                if needle in source.read_text() and not path.startswith(allowed):
                    return False
    except (OSError, UnicodeError):
        return False
    return True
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
    ("frontend/H5/finance/payroll/", FINANCE_ROLE_SPECS),
    ("frontend/H5/finance/studio/", FINANCE_ROLE_SPECS),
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
    ("frontend/src/finance/payroll/", FINANCE_ROLE_SPECS),
    ("frontend/src/finance/studio/", FINANCE_ROLE_SPECS),
    ("frontend/src/finance/FinancePage.tsx", FINANCE_ROLE_SPECS),
    ("frontend/src/finance/", FINANCE_SPECS),
    ("frontend/src/operations/", TRADE_SPECS),
    ("frontend/src/settings/SettingsPage", (ORDER_IMPORT, SMOKE_SPEC)),
    ("frontend/src/settings/ai_configuration/", CORE_SPECS),
    ("frontend/src/settings/audit/", CORE_SPECS),
    ("frontend/src/settings/auth/", AUTH_SPECS),
    ("frontend/src/settings/business_dictionary/", CORE_SPECS),
    ("frontend/src/settings/configCatalog", (ORDER_IMPORT, SMOKE_SPEC)),
    ("frontend/src/settings/config_center/business_rules/reminders/", (SMOKE_SPEC, *AUTH_SPECS)),
    ("frontend/src/settings/config_center/", CORE_SPECS),
    ("frontend/src/settings/imports/", IMPORT_SPECS),
    ("frontend/src/settings/lists/", CORE_SPECS),
    ("frontend/src/settings/panels/", (ORDER_IMPORT, SMOKE_SPEC)),
    ("frontend/src/settings/shared/OptionDictionarySection", CORE_SPECS),
    ("frontend/src/settings/users/", AUTH_SPECS),
    ("frontend/src/workbench/notifications/", INBOX_SPECS),
    ("frontend/src/workbench/preferences/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/workbench/ai_finder/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/workbench/quick-access/", (SMOKE_SPEC, TRANSFER)),
    ("frontend/src/workbench/weibo_publisher/", CORE_SPECS),
    ("backend/app/business/orders/", ORDER_SPECS),
    ("backend/app/finance/payroll/", FINANCE_ROLE_SPECS),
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


INSTALLMENT_SHARED = 'backend/app/shared/orders/installment_customers.py'
SALE_SHARED = 'backend/app/shared/orders/order_sale.py'
# 仅用于经函数差异证明的售出日期查询调用链。整份分润报表改动仍走完整判定。
SALE_REPORTS = {'backend/app/operations/reports/' + name + '.py'
                for name in ('analysis', 'commission', 'personnel_performance')}


def shared_callers(root, base, commit, shared=INSTALLMENT_SHARED):
    """核验两个 Git 树中的共享查询和导入方。未解析的导入、注册或模块副作用不缩小范围。"""
    stem = Path(shared).stem
    module = 'app.shared.orders.' + stem
    proof = runpy.run_path(str(Path(__file__).with_name('release') / 'backend_evidence.py'))

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=15, stderr=subprocess.DEVNULL)

    def source(rev, path):
        return git('show', f'{rev}:{path}')

    try:
        old, new = (source(rev, shared) for rev in (base, commit))
        changes = proof['changed_functions'](old, new)
        if not changes:
            return None
        changed, bindings = changes
        affected = changed | bindings
        for text in (old, new):
            local = proof['calendar_calls'](ast.parse(text), shared)
            while True:
                extra = {owner for owner, refs in local.items() if refs & affected}
                if '' in extra or any('<dynamic>' in refs for refs in local.values()):
                    return None
                if extra <= affected:
                    break
                affected.update(extra)
        callers = set()
        for rev in (base, commit):
            paths = git('grep', '-lzF', stem, rev, '--', 'backend/app/*.py')
            for row in paths.decode().split('\0'):
                if not row:
                    continue
                path = row.split(':', 1)[1]
                if path == shared:
                    continue
                parsed = ast.parse(source(rev, path))
                imports = [n for n in ast.walk(parsed) if isinstance(n, ast.ImportFrom)
                           and n.module == module and not n.level]
                if not imports or any(a.name == '*' for n in imports for a in n.names):
                    return None
                for n in ast.walk(parsed):
                    if n not in imports and isinstance(n, (ast.Import, ast.ImportFrom, ast.Constant)) and (
                            stem in ast.unparse(n)):
                        return None
                refs = set().union(*proof['calendar_calls'](parsed, path).values())
                if '<dynamic>' in refs:
                    return None
                imported = {a.name for n in imports for a in n.names}
                if imported & affected or any(marker in refs for marker in affected if marker.startswith('!')):
                    callers.add(path)
        return sorted(callers) or None
    except (ValueError, SyntaxError, OSError, RecursionError, subprocess.SubprocessError, IndexError):
        return None


def installment_scope(root, base, commit, paths):
    """只收窄已登记的共享查询与分期读取改动。其他业务输入不能被这个分支覆盖。"""
    if INSTALLMENT_SHARED not in paths or not base or not commit:
        return None
    queries = []
    for path in paths:
        if path == INSTALLMENT_SHARED or path.startswith('docs/') and path.endswith('.md'):
            continue
        if path.startswith('tests/backend/integration/business/installments/test_') and path.endswith('.py'):
            continue
        if path.startswith('backend/app/business/installments/queries/') and path.endswith('.py'):
            queries.append(path)
        else:
            return None
    callers = shared_callers(root, base, commit)
    if not callers:
        return None
    mode, specs = select([*callers, *queries], False)
    if mode != 'selected' or not set(specs) < set(CORE_SPECS):
        return None
    result = {'callers': callers, 'specs': specs}
    # 客户资料的分期明细与分期列表共用同一查询。不将客户模块的其他功能视作该查询的调用方。
    reads = {'backend/app/business/installments/queries/' + name + '.py'
             for name in ('contracts', 'order_context', 'filters')}
    reads.add('backend/app/customers/profiles/customer_ops/detail_installments.py')
    if set(callers + queries) <= reads:
        impact = runpy.run_path(str(Path(__file__).with_name('release') / 'impact_scope.py'))
        proof = runpy.run_path(str(Path(__file__).with_name('release') / 'backend_evidence.py'))
        specs_by_name = {'FINANCE_WRITE': FINANCE_WRITE, 'TRANSFER': TRANSFER}
        functions = {'contracts': 'installment_page', 'order_context': 'installment_order_context',
                     'filters': 'apply_installment_filters'}

        def blob(rev, path):
            return subprocess.check_output(['git', 'show', f'{rev}:{path}'], cwd=root, timeout=15,
                                           stderr=subprocess.DEVNULL)

        try:
            for query in queries:
                change = proof['changed_functions'](blob(base, query), blob(commit, query))
                if change != ({functions[Path(query).stem]}, set()):
                    return result
            if any(blob(commit, spec) != (root / spec).read_bytes() for spec in specs_by_name.values()):
                return result
            cases = impact['finance_case_lines'](root, specs_by_name, {'分期'})
        except (OSError, ValueError, SyntaxError, RecursionError, subprocess.SubprocessError):
            return result
        if cases and all(cases.values()):
            result.update(specs=sorted(cases), cases=cases)
    return result


@lru_cache(maxsize=1)
def associations(root):
    catalog = root / 'tests/config/catalog.py'
    if catalog.is_file():
        return runpy.run_path(str(catalog))['AssociationIndex'](root)


PREVIEW = {'frontend/src/shared/forms/evidence/EvidencePreview.tsx', 'frontend/src/shared/hooks/useImagePreview.ts'}


@lru_cache(maxsize=2)
def preview_specs(training):
    # 仅登记预览入口。凭证参与订单、资金和角色授权，作图与工作台还需覆盖工作台跳转。
    workbench = (SMOKE_SPEC, TRANSFER)
    evidence = (*TRADE_SPECS, AUTH_SPECS[1], SMOKE_SPEC)
    previews = {
        **dict.fromkeys(PREVIEW, evidence),
        'frontend/src/settings/config_center/business_categories/games/CatalogImages.tsx': (SMOKE_SPEC, ORDER_IMPORT),
        'frontend/src/workbench/weibo_publisher/review/WeiboPostPreview.tsx': workbench,
        'frontend/src/workbench/artwork/ArtworkMedia.tsx': workbench,
        'frontend/src/workbench/artwork/ArtworkPage.css': workbench,
        'frontend/src/workbench/artwork/screenshots/ScreenshotEditor.tsx': workbench,
        'frontend/src/customers/wechat/media/WechatMedia.tsx': (SMOKE_SPEC,),
    }
    if training:
        # 样图学习库只经设置页的训练面板加载，保留设置导航和工作台入口验证。
        for name in ('AiTrainingPanel.css', 'TrainingLearningLibrary.tsx'):
            previews['frontend/src/settings/ai_training/' + name] = (SMOKE_SPEC, ORDER_IMPORT)
    return previews


def select(paths: list[str], full: bool, *, legacy=False, training=True,
           legacy_notifications=False) -> tuple[str, list[str]]:
    if full:
        return "all", []
    selected: list[str] = []
    for path in paths:
        parts = PurePosixPath(path).parts
        if not path or path.startswith("/") or ".." in parts or any(ch in path for ch in "\r\n\x00"):
            return "all", []
        if legacy_notifications and path.startswith(('frontend/src/workbench/notifications/',
                                                     'frontend/src/settings/config_center/business_rules/reminders/')):
            specs = CORE_SPECS
        elif not (legacy or legacy_notifications) and path in NOTIFICATION_SOURCES:
            if not notification_consumers_known():
                return "all", []
            specs = NOTIFICATION_SOURCES[path]
        elif not legacy and path in preview_specs(training):
            specs = preview_specs(training)[path]
        elif path in SHARED or (path.startswith(SHARED_PREFIXES) and path not in CUSTOMER_API_FILES):
            return "all", []
        elif path in MOCK_SOURCES or (path.startswith("tests/fixtures/shared/ui/") and path.endswith(".json")):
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
        if specs and path.startswith(('backend/app/', 'frontend/src/', 'frontend/H5/')):
            try:
                index = associations(ROOT)
                if index:
                    codes = index.features_for([path])
                    linked = index.linked('e2e', codes).intersection(CORE_SPECS)
                    specs = (*specs, *sorted(linked))
            except (OSError, KeyError, ValueError):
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
