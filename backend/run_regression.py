"""按业务域 / 模块 / 测试类型执行后端分组回归，避免日常开发默认跑全量套件。

三种执行维度（详见 docs/testing/测试规范.md）：
  - 业务域分组（历史）：orders/finance/customer_center/field_definitions/... 保留可用。
  - 模块分组：module A-F/SYS  —— 一个模块的全部后端(UT+IT) + 前端测试。
  - 测试类型：type ut/it/e2e  —— 单元 / 集成 / 端到端。
  - 跨模块：cross            —— FLOW-* 跨模块流程测试（B↔D 等）。
维度可组合：module B --type ut  => 业务中心全部单元测试。

CI（backend-gate）默认按 main-ci-cd 注入的变更路径选测；命中核心/共享路径
自动降级全量，普通业务走 smoke 与受影响分组，纯前端跳过后端，详见 docs/testing/测试规范.md。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
PYTHON = ROOT / ".venv" / "bin" / "python"
LOCAL_TEST_PYTHON = Path("/Users/aries/Applications/Python_3.13/bin/python3")
LOCAL_TEST_DEPENDENCIES = REPO / "dependencies" / "python313-runtime"

from scripts.setup_test_environment import runtime_mismatches  # noqa: E402

# 模块/类型/跨模块筛选统一走共享目录（单一事实源）
sys.path.insert(0, str(REPO / "tests" / "config"))
from change_impact import related_tests  # noqa: E402
from catalog import (  # noqa: E402
    MODULES,
    cross_files,
    frontend_module_files,
    module_files,
    module_type_files,
    type_files,
)

# pyflakes 扫描范围：业务代码 + 测试 + 唯一活动迁移 + 脚本。
LINT_TARGETS = ["app", "../tests/backend", "alembic/squashed_versions", "scripts", "run_regression.py"]
# 基线只记「文件 + 消息」，不含行列号——行号漂移不应判定为新增告警
LINT_BASELINE = ROOT / "lint_baseline.txt"
LINT_LINE_RE = re.compile(r"^(?P<path>.+?):\d+:\d+: (?P<msg>.+)$")


def _pytest_arg(path: str) -> str:
    """GROUPS 里存仓库相对路径（与 git status 同形），pytest 以 backend 为 cwd 运行，
    故补 ../ 前缀。nodeid 不受影响：rootdir 是仓库根（pytest.ini 在根），
    归一化后仍是 tests/backend/<file>.py::<func>。"""
    return path if path.startswith("../") else f"../{path}"


def run_frontend_files(relpaths: list[str]) -> int:
    """用 vitest 运行指定前端测试文件，并把结果写入测试结果库。

    relpaths 是仓库根相对路径；Vitest 的 root 也是仓库根，因此原样传入。

    两个曾踩过的坑：
      1. 旧实现用 `npm run test:fast -- <files>`（即 `--project=fast`），而 fast 项目
         只覆盖 `scripts/testing/test-layers.mjs` 的清单 —— 不属于 fast 的模块文件会被 vitest
         直接过滤掉，表现为「跑了但一条没执行」却仍以 0 退出（假绿）。故这里不指定
         project，让 vitest 按文件自行匹配所属项目。
      2. vitest 结果原本无处可去（执行记录器是 pytest 插件），前端用例在报告里永远
         「未执行」。这里统一走 JSON reporter，再交给 record_frontend_results.py 落库。
    """
    if not relpaths:
        return 0
    files = list(relpaths)
    print(f"[frontend] 运行 {len(files)} 个模块相关前端测试文件：")
    for f in files:
        print(f"  - {f}")
    return _run_frontend_vitest(files)


def run_frontend_full() -> int:
    """前端全量（fast / quick / react / react-deep 四档）+ 写入测试结果库。"""
    print("[frontend] 运行前端全量：fast / quick / react / react-deep")
    return _run_frontend_vitest([])


def _run_frontend_vitest(files: list[str]) -> int:
    """只使用项目安装的 Vitest，每次生成独立报告，避免误读旧结果。"""
    fe_root = REPO / "frontend"
    candidates = (fe_root / "node_modules/.bin/vitest", REPO / "node_modules/.bin/vitest")
    executable = next((path for path in candidates if path.is_file() and os.access(path, os.X_OK)), None)
    if executable is None:
        print("[frontend] 未找到本地 Vitest，请先在仓库根目录运行 npm ci", file=sys.stderr)
        return 1
    with TemporaryDirectory(prefix="heijin-vitest-") as report_dir:
        json_out = Path(report_dir) / "vitest.json"
        cmd = [str(executable), "run", "--reporter=json", f"--outputFile={json_out}", *files]
        try:
            result = subprocess.run(cmd, cwd=fe_root, check=False)
        except OSError as exc:
            print(f"[frontend] 无法启动本地 Vitest：{exc}", file=sys.stderr)
            return 1
        if json_out.is_file() and json_out.stat().st_size:
            record_frontend(json_out)
        elif result.returncode == 0:
            print("[frontend] Vitest 未生成本轮报告，无法确认测试结果", file=sys.stderr)
            return 1
        return result.returncode


def record_frontend(json_out: Path) -> None:
    """把 vitest JSON 报告写入测试结果库（失败只提示，不影响回归结论）。"""
    script = ROOT / "scripts" / "record_frontend_results.py"
    if not json_out.exists() or not script.exists():
        return
    runner = str(PYTHON) if PYTHON.exists() else sys.executable
    try:
        subprocess.run(
            [runner, str(script), "--json", str(json_out), "--transient"],
            cwd=ROOT, check=True,
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"[frontend] 执行结果未写入结果库：{exc}", file=sys.stderr)


def regression_environment() -> dict[str, str]:
    """回归子进程的环境变量：沿用当前环境（含 `.env` 的 DATABASE_URL）。

    历史上这里 `setdefault` 注入一个隔离临时库地址，目的是让回归跑在隔离库上、
    不碰联调库。测试夹具迁到 PostgreSQL 后该做法已无意义——夹具硬性要求
    PostgreSQL 且库名含 test，注入非 PG 地址只会让它直接 exit。
    测试库由 `TEST_DATABASE_URL` 决定，夹具会验证其与开发库隔离。
    """
    return os.environ.copy()


def pytest_runtime() -> tuple[str, dict[str, str]]:
    """本机使用隔离的 Python 3.13 测试环境；CI 保持自身运行环境。"""
    env = regression_environment()
    if (sys.platform == "darwin" and Path.home() == Path("/Users/aries")
            and (not env.get("CI") or env.get("HEIJIN_LOCAL_RELEASE") == "1")):
        if not LOCAL_TEST_PYTHON.is_file() or not LOCAL_TEST_DEPENDENCIES.is_dir():
            raise SystemExit("缺少 Python 3.13 或本项目隔离依赖，请先运行 python3 backend/scripts/setup_test_environment.py")
        mismatches = (runtime_mismatches(ROOT / "requirements.lock.txt", LOCAL_TEST_DEPENDENCIES)
                      + runtime_mismatches(ROOT / "requirements-dev.lock.txt", LOCAL_TEST_DEPENDENCIES))
        if mismatches:
            raise SystemExit("测试依赖与锁文件不一致，请先运行 python3 backend/scripts/setup_test_environment.py：\n" + "\n".join(mismatches))
        existing = env.get("PYTHONPATH")
        env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(LOCAL_TEST_DEPENDENCIES), existing)))
        env.setdefault("TEST_REDIS_URL", "redis://127.0.0.1:6389/0")
        return str(LOCAL_TEST_PYTHON), env
    return (str(PYTHON) if PYTHON.exists() else sys.executable), env

# 三档测试体系（何一裁决）：
#   ① unit    —— 纯逻辑、无 DB/HTTP，秒级，改完即跑；
#   ② <业务域> —— 板块测试，改哪个板块只跑哪个（含 platform 跨域基建板块）；
#   ③ all/ci  —— 全量，发版收口 / 手动 full_suite / 结构性变更降级时用。
# 横切组与业务域组可重叠（同一文件既属 unit 又属某域），但反查「文件→组」时
# 必须排除横切组，否则会把域归属覆盖成横切组导致跑错范围。
CROSSCUT_GROUPS = {"smoke", "p0", "unit"}

GROUPS = {
    "smoke": [
        "tests/backend/unit/system/contracts/test_document_contract.py",
        "tests/backend/integration/finance/cashflow/test_cashflow_proof_attachments.py",
        "tests/backend/unit/system/contracts/test_api_contract.py",
        "tests/backend/unit/system/contracts/test_request_schema_contract.py",
        "tests/backend/unit/system/test_money.py",
        "tests/backend/integration/system/test_numbering.py",
        "tests/backend/unit/system/test_state_machine.py",
        "tests/backend/unit/business/orders/test_order_status_contract.py",
    ],
    # 单元档：不碰数据库与 HTTP，实测 106 passed（空闲机约 2.3s，负载下会延长）。
    # 准入标准（后补须先实测）：单文件 < 1s、不依赖 seeded_db/seeded_client/TestClient。
    "unit": [
        "tests/backend/unit/system/contracts/test_database_governance.py",
        "tests/backend/unit/system/test_money.py",
        "tests/backend/integration/system/test_numbering.py",
        "tests/backend/unit/system/test_state_machine.py",
        "tests/backend/unit/system/contracts/test_api_contract.py",
        "tests/backend/unit/system/contracts/test_request_schema_contract.py",
        "tests/backend/unit/business/shared/cancellation/test_cancellation_model.py",
        "tests/backend/unit/business/orders/test_orders_common.py",
        "tests/backend/unit/finance/shared/test_finance_attributes.py",
        "tests/backend/unit/finance/payroll/test_payroll_calculation.py",
        "tests/backend/unit/finance/rebates/test_rebate_current_contract.py",
        "tests/backend/unit/business/shared/test_product_account_fields.py",
        "tests/backend/unit/workbench/overview/test_day_schedule.py",
        # 列表列「界面↔注册表」守卫：纯静态读前端源码，无 DB/HTTP，0.04s。
        # 曾长期游离在所有分组之外 —— 前端把报表视图拆成 ./reports/*.tsx 后它指错文件、
        # 7 条 RPT_* 一直红着却没人发现，证明「不在分组里的守卫等于没有守卫」。
        "tests/backend/unit/settings/lists/test_list_scope_ui_parity.py",
        # 承诺归属守卫：静态解析当前后端测试文件的 docstring，无 DB/HTTP，0.4s。
        # 它守的是「每个测试文件都能说清自己在保护哪条承诺」，以及清单证据不指向
        # 不存在的文件——没有它，新增测试就是加一个没人知道在测什么的文件。
        "tests/backend/unit/system/testing/test_promise_declaration.py",
        # 快通道守卫：核对 db 标记的派生、声明及离线入口，防止不连库用例访问真实数据库。
        "tests/backend/unit/system/testing/test_db_channel.py",
        # 分组覆盖守卫：断言磁盘上每个 test_*.py 都登记在本表的某个组内。
        # 它守的是「新增测试文件必须进白名单」——曾有一批 13 个文件 68 个用例
        # 因未登记而从未进过 CI，且不报错、不告警。
        "tests/backend/unit/system/testing/test_group_coverage.py",
        # 结构一致性守卫：扫盘核对文件归属与分组覆盖。
        # 它守的是「搬目录后扫描范围仍指向旧路径」——失败表现是结果为空而非报错，
        # 用例会整批从用例库与报告里消失。纯静态，< 0.1s。
        "tests/backend/unit/system/testing/test_manifest_parity.py",
        "tests/backend/unit/finance/shared/test_finance_boundaries.py",
        "tests/backend/unit/business/shared/order_detail/test_order_detail_labels.py",
        "tests/backend/unit/business/installments/test_operation_operators.py",
        "tests/backend/unit/business/orders/test_order_status_contract.py",
    ],
    "p0": [
        "tests/backend/integration/settings/field_definitions/test_order_types_api.py",
        "tests/backend/integration/business/orders/test_orders_contract.py",
        "tests/backend/integration/workbench/overview/test_overview.py",
        "tests/backend/integration/business/orders/creation/test_orders_create_validation.py",
        "tests/backend/integration/business/orders/querying/test_orders_query_contract.py",
        "tests/backend/integration/business/orders/event_processing/test_orders_account_effects.py",
        "tests/backend/integration/business/orders/test_orders_api.py",
        "tests/backend/integration/business/orders/importing/test_order_import.py",
        "tests/backend/integration/business/orders/importing/test_order_import_template.py",
        "tests/backend/integration/business/orders/importing/test_order_import_preview.py",
        "tests/backend/integration/business/orders/importing/test_order_import_history.py",
        "tests/backend/integration/business/orders/importing/test_order_import_roundtrip.py",
        "tests/backend/integration/business/orders/importing/test_order_import_finance.py",
        "tests/backend/integration/business/orders/test_orders.py",
        "tests/backend/integration/business/orders/test_orders_flows.py",
        "tests/backend/integration/business/orders/event_processing/test_order_return_transitions.py",
        "tests/backend/integration/business/orders/event_processing/test_orders_events.py",
        "tests/backend/integration/business/orders/test_orders_roles.py",
        "tests/backend/integration/business/installments/test_installments_contract.py",
        "tests/backend/integration/business/installments/test_installment_receipts.py",
        "tests/backend/integration/business/installments/test_installment_termination.py",
        "tests/backend/integration/business/installments/test_installment_queries.py",
        "tests/backend/integration/business/installments/test_installment_followups.py",
        "tests/backend/integration/business/installments/test_installment_business_dates.py",
        "tests/backend/integration/business/installments/test_installment_operation_history.py",
        "tests/backend/integration/business/installments/creation/test_installments_create.py",
        "tests/backend/integration/business/installments/test_installments_lifecycle.py",
        "tests/backend/integration/business/installments/test_installments_overdue.py",
        "tests/backend/integration/business/installments/test_installments_api_class.py",
        "tests/backend/integration/business/installments/test_installment_sale_api.py",
        "tests/backend/integration/business/installments/test_installment_payment_api.py",
        "tests/backend/integration/business/installments/test_installment_recovery_api.py",
        "tests/backend/integration/operations/reports/test_reporting_contract.py",
        "tests/backend/integration/operations/reports/test_reporting_monthly_contract.py",
        "tests/backend/integration/operations/reports/test_reporting_commission_contract.py",
        "tests/backend/integration/operations/reports/test_reporting_order_profit_contract.py",
        "tests/backend/integration/business/installments/test_installments_finance_integration.py",
        "tests/backend/integration/business/installments/test_installment_totals.py",
        "tests/backend/integration/business/orders/test_orders_guard.py",
        "tests/backend/integration/operations/reports/test_reporting_consistency.py",
    ],
    "foundation": [
        "tests/backend/integration/settings/test_foundation_contract.py",
        "tests/backend/integration/settings/field_definitions/test_foundation_order_types_service.py",
        "tests/backend/integration/settings/field_definitions/test_foundation_pools_service.py",
        "tests/backend/integration/settings/field_definitions/test_order_types_api.py",
        "tests/backend/integration/settings/field_definitions/test_pools_api.py",
        "tests/backend/integration/settings/test_form_extra_scopes.py",
        "tests/backend/integration/settings/field_definitions/test_order_form_fields.py",
        "tests/backend/integration/settings/field_definitions/test_order_form_fields_router.py",
        "tests/backend/integration/settings/field_definitions/test_order_form_fields_guards.py",
        "tests/backend/integration/system/test_numbering.py",
        "tests/backend/unit/system/test_settings.py",
        "tests/backend/integration/settings/field_definitions/test_game_types.py",
        "tests/backend/integration/settings/field_definitions/test_game_types_contract.py",
        "tests/backend/integration/settings/options/test_option_sets_api.py",
        "tests/backend/integration/settings/branding/test_branding.py",
        "tests/backend/integration/settings/options/test_business_dictionary_contract.py",
        "tests/backend/integration/settings/ai_configuration/test_ai_configuration.py",
        "tests/backend/integration/settings/ai_training/test_ai_training.py",
        "tests/backend/integration/settings/ai_configuration/test_openai_network_authorization.py",
        "tests/backend/integration/settings/options/test_option_sets_concurrency.py",
        "tests/backend/unit/business/shared/test_product_account_fields.py",
        "tests/backend/unit/system/contracts/test_core_contract.py",
    ],
    "accounts": [
        "tests/backend/integration/business/inventory/test_accounts_contract.py",
        "tests/backend/integration/business/inventory_ledger/test_inventory_ledger_contract.py",
        "tests/backend/integration/business/inventory/test_account_visibility_contract.py",
        "tests/backend/integration/business/inventory/test_account_execution_contract.py",
        "tests/backend/integration/business/inventory/test_account_stock_no.py",
        "tests/backend/unit/business/inventory/test_account_inventory_age.py",
        "tests/backend/integration/business/inventory/test_inventory_stats.py",
        "tests/backend/integration/business/inventory/test_account_delete.py",
        "tests/backend/integration/business/inventory/test_stock_intake_contract.py",
    ],
    "orders": [
        "tests/backend/integration/operations/reports/test_profit_cashflow_basis.py",
        "tests/backend/integration/business/orders/test_orders_contract.py",
        "tests/backend/integration/workbench/overview/test_overview.py",
        "tests/backend/integration/business/orders/creation/test_orders_create_validation.py",
        "tests/backend/integration/business/orders/querying/test_orders_query_contract.py",
        "tests/backend/integration/business/orders/event_processing/test_orders_account_effects.py",
        "tests/backend/integration/business/orders/test_orders_api.py",
        "tests/backend/integration/business/orders/importing/test_order_import.py",
        "tests/backend/integration/business/orders/importing/test_order_import_template.py",
        "tests/backend/integration/business/orders/importing/test_order_import_preview.py",
        "tests/backend/integration/business/orders/importing/test_order_import_history.py",
        "tests/backend/integration/business/orders/importing/test_order_import_roundtrip.py",
        "tests/backend/integration/business/orders/importing/test_order_import_finance.py",
        "tests/backend/integration/business/orders/test_orders.py",
        "tests/backend/integration/business/orders/test_orders_flows.py",
        "tests/backend/integration/business/orders/event_processing/test_order_return_transitions.py",
        "tests/backend/integration/business/orders/event_processing/test_orders_events.py",
        "tests/backend/integration/business/orders/test_orders_roles.py",
        "tests/backend/unit/business/orders/test_orders_events_service.py",
        "tests/backend/unit/system/test_state_machine.py",
        "tests/backend/unit/system/contracts/test_api_contract.py",
        "tests/backend/unit/system/contracts/test_request_schema_contract.py",
        "tests/backend/unit/business/shared/cancellation/test_cancellation_model.py",
        "tests/backend/unit/business/orders/test_orders_common.py",
        "tests/backend/integration/business/orders/test_orders_guard.py",
        "tests/backend/integration/business/orders/test_orders_router_guard.py",
        "tests/backend/integration/business/shared/order_detail/test_order_execution_edit.py",
        "tests/backend/integration/business/shared/order_detail/test_order_execution_cashflows.py",
        "tests/backend/integration/business/shared/order_detail/test_order_execution_listing.py",
        "tests/backend/integration/customers/profiles/test_order_customer_source_fixtures.py",
        "tests/backend/integration/business/profit_allocation/test_profit_allocation_modes.py",
        "tests/backend/integration/business/profit_allocation/test_profit_allocation_person_mode.py",
        "tests/backend/integration/business/profit_allocation/test_profit_allocation_action_mode.py",
        "tests/backend/integration/business/profit_allocation/test_profit_allocation_rule_report.py",
        "tests/backend/integration/business/shared/test_flow_recycle.py",
        "tests/backend/unit/business/orders/test_order_status_contract.py",
        "tests/backend/integration/business/shared/test_flow_sale.py",
        "tests/backend/integration/business/shared/test_flow_config_driven.py",
        "tests/backend/integration/business/inventory/test_stock_intake_contract.py",
        "tests/backend/integration/business/inventory/test_cancel_inventory_release.py",
        "tests/backend/integration/business/inventory/offsale/test_inventory_offsale_atomic.py",
        "tests/backend/integration/business/inventory/offsale/test_inventory_offsale_concurrency.py",
        "tests/backend/integration/business/orders/creation/test_order_duplicate_account.py",
        "tests/backend/integration/business/orders/event_processing/test_order_event_cancellable_amount.py",
        # 2026-11-12 金额链路
        "tests/backend/integration/business/orders/editing/test_order_financial_date_shift.py",
        "tests/backend/unit/business/shared/order_detail/test_order_detail_labels.py",
        "tests/backend/unit/business/installments/test_operation_operators.py",
    ],
    "installments": [
        "tests/backend/integration/business/installments/test_installment_payment_concurrency.py",
        "tests/backend/integration/business/installments/test_installments_contract.py",
        "tests/backend/integration/business/installments/test_installment_receipts.py",
        "tests/backend/integration/business/installments/test_installment_termination.py",
        "tests/backend/integration/business/installments/test_installment_queries.py",
        "tests/backend/integration/business/installments/test_installment_followups.py",
        "tests/backend/integration/business/installments/test_installment_business_dates.py",
        "tests/backend/integration/business/installments/test_installment_operation_history.py",
        "tests/backend/integration/business/installments/creation/test_installments_create.py",
        "tests/backend/integration/business/installments/test_installments_lifecycle.py",
        "tests/backend/integration/business/installments/test_installments_overdue.py",
        "tests/backend/integration/business/installments/test_installments_api_class.py",
        "tests/backend/integration/business/installments/test_installment_sale_api.py",
        "tests/backend/integration/business/installments/test_installment_payment_api.py",
        "tests/backend/integration/business/installments/test_installment_recovery_api.py",
        "tests/backend/integration/business/installments/test_installments_finance_integration.py",
        "tests/backend/integration/business/installments/test_installments_service.py",
        "tests/backend/integration/business/installments/test_installments_service_write_paths.py",
        "tests/backend/integration/business/installments/test_installments_service_defensive.py",
        "tests/backend/integration/business/installments/test_flow_installment.py",
        "tests/backend/integration/business/installments/test_installment_remaining.py",
        "tests/backend/integration/business/installments/test_installment_totals.py",
    ],
    "finance": [
        "tests/backend/unit/finance/payroll/test_payroll_calculation.py",
        "tests/backend/integration/finance/payroll/test_payroll.py",
        "tests/backend/integration/finance/payroll/test_payroll_payments.py",
        "tests/backend/integration/finance/payroll/test_payroll_items.py",
        "tests/backend/integration/finance/payroll/test_payroll_settlement.py",
        "tests/backend/integration/finance/payroll/test_payroll_import.py",
        "tests/backend/integration/finance/payroll/test_payroll_batches.py",
        "tests/backend/integration/finance/payroll/test_payroll_opening.py",
        "tests/backend/integration/finance/payroll/test_payroll_concurrency.py",
        "tests/backend/integration/system/migrations/test_payroll_migration.py",
        "tests/backend/integration/business/installments/test_installments_finance_integration.py",
        "tests/backend/integration/business/orders/importing/test_order_import.py",
        "tests/backend/integration/business/orders/importing/test_order_import_template.py",
        "tests/backend/integration/business/orders/importing/test_order_import_preview.py",
        "tests/backend/integration/business/orders/importing/test_order_import_history.py",
        "tests/backend/integration/business/orders/importing/test_order_import_roundtrip.py",
        "tests/backend/integration/business/orders/importing/test_order_import_finance.py",
        "tests/backend/integration/finance/shared/test_finance_api.py",
        "tests/backend/integration/finance/order_details/test_order_cashflow_details_api.py",
        "tests/backend/integration/finance/deposits/test_finance_deposits.py",
        "tests/backend/integration/finance/rebates/test_finance_rebates_guards.py",
        "tests/backend/integration/finance/reconciliation/test_finance_reconciliation.py",
        "tests/backend/unit/finance/shared/test_finance_attributes.py",
        "tests/backend/integration/finance/cashflow/test_finance_cashflows_service.py",
        "tests/backend/integration/finance/cashflow/test_cashflow_proof_attachments.py",
        "tests/backend/integration/finance/shared/test_finance_cashflows_deposits.py",
        "tests/backend/integration/finance/cashflow/test_finance_cashflows_guards.py",
        "tests/backend/integration/finance/deposits/test_deposit_remaining.py",
        "tests/backend/integration/finance/rebates/test_finance_rebates_service.py",
        "tests/backend/integration/finance/shared/test_finance_router_contract.py",
        "tests/backend/unit/system/test_money.py",
        "tests/backend/integration/finance/reconciliation/test_finance_reconciliation_service.py",
        "tests/backend/integration/finance/transfers/test_finance_transfers_service.py",
        "tests/backend/unit/finance/rebates/test_rebate_current_contract.py",
        "tests/backend/integration/business/shared/test_flow_distribution.py",
        "tests/backend/integration/finance/cashflow/test_cashflow_totals.py",
        "tests/backend/integration/finance/shared/test_cashflow_write_concurrency.py",
        "tests/backend/integration/finance/shared/test_rebate_reconciliation_concurrency.py",
        "tests/backend/integration/finance/shared/test_pool_transfer_concurrency.py",
        "tests/backend/integration/finance/shared/test_order_finance_date_concurrency.py",
        "tests/backend/integration/finance/overview/test_pool_balances_batch.py",
        "tests/backend/integration/finance/cashflow/test_studio_cashflow_summary.py",
        "tests/backend/integration/finance/studio_import/test_studio_import.py",
        # 2026-11-12 金额链路/裁决批次（资金两方向、金额大类口径）
        "tests/backend/integration/finance/shared/test_finance_direction_and_deposit.py",
        "tests/backend/unit/finance/shared/test_finance_boundaries.py",
        "tests/backend/integration/business/installments/creation/test_installments_create.py",
        "tests/backend/integration/business/orders/test_orders_contract.py",
    ],
    "parties": [
        "tests/backend/integration/business/orders/creation/test_orders_create_validation.py",
        "tests/backend/integration/customers/test_parties.py",
        "tests/backend/integration/customers/test_parties_contract.py",
        "tests/backend/integration/customers/profiles/test_parties_customer_lifecycle.py",
        "tests/backend/integration/customers/counterparty/test_parties_counterparty_api.py",
        "tests/backend/integration/customers/profiles/test_parties_fields_service.py",
        "tests/backend/integration/customers/leads/test_leads_contract.py",
        "tests/backend/integration/customers/leads/test_lead_followups.py",
        "tests/backend/integration/customers/test_parties_policy_guard.py",
        "tests/backend/unit/customers/test_parties_masking.py",
        "tests/backend/unit/customers/wechat/test_wechat_sync_scope.py",
        "tests/backend/unit/customers/wechat/test_wechat_input_fingerprint.py",
        "tests/backend/unit/customers/wechat/test_wechat_analysis_input.py",
        "tests/backend/unit/customers/wechat/test_wechat_image_v2.py",
        "tests/backend/unit/customers/wechat/test_sync_checkpoint.py",
        "tests/backend/unit/customers/wechat/test_auto_sync.py",
        "tests/backend/unit/customers/wechat/test_ensure_wechat_followups.py",
        "tests/backend/unit/customers/wechat/test_wechat_deepseek.py",
        "tests/backend/unit/customers/wechat/test_collector.py",
        "tests/backend/unit/customers/wechat/test_login_session.py",
        "tests/backend/unit/customers/wechat/test_web_bridge.py",
        "tests/backend/unit/customers/wechat/test_openai_network.py",
        "tests/backend/unit/customers/wechat/test_web_controller.py",
        "tests/backend/integration/customers/wechat/test_wechat_ai.py",
        "tests/backend/integration/customers/wechat/test_wechat_batch_ai.py",
        "tests/backend/integration/customers/wechat/test_wechat_lead_rules.py",
        "tests/backend/integration/customers/wechat/test_wechat_followups.py",
        "tests/backend/integration/customers/wechat/test_wechat_collector_bridge.py",
        "tests/backend/integration/customers/wechat/test_wechat_ingestion.py",
        "tests/backend/integration/customers/wechat/test_wechat_customer_links.py",
        "tests/backend/integration/customers/wechat/test_wechat_directory.py",
        "tests/backend/integration/customers/wechat/test_wechat_messages.py",
        "tests/backend/integration/business/orders/test_orders_guard.py",
    ],
    "reporting": [
        "tests/backend/integration/operations/reports/test_reporting_contract.py",
        "tests/backend/integration/operations/reports/test_reporting_monthly_contract.py",
        "tests/backend/integration/operations/reports/test_reporting_commission_contract.py",
        "tests/backend/integration/operations/reports/test_reporting_order_profit_contract.py",
        "tests/backend/unit/operations/reports/test_report_export_columns.py",
        "tests/backend/unit/operations/test_xlsx_sheet_capacity.py",
        "tests/backend/integration/operations/reports/test_reporting_service.py",
        "tests/backend/integration/operations/reports/test_reporting_consistency.py",
        "tests/backend/integration/operations/reports/test_profit_cashflow_basis.py",
        "tests/backend/integration/operations/reports/test_profit_monthly_accounting.py",
        "tests/backend/integration/operations/reports/test_data_center_summary.py",
        "tests/backend/integration/operations/exporting/test_list_export_csv.py",
        "tests/backend/integration/operations/exporting/test_order_export_history_labels.py",
        "tests/backend/integration/operations/exporting/test_order_export_workbook.py",
        "tests/backend/integration/operations/exporting/test_other_list_exports.py",
        "tests/backend/unit/settings/lists/test_list_scope_ui_parity.py",
    ],
    "profit-allocation": [
        "tests/backend/integration/operations/reports/test_profit_cashflow_basis.py",
        "tests/backend/integration/business/profit_allocation/test_profit_allocation.py",
    ],
    "governance": [
        "tests/backend/unit/system/contracts/test_database_governance.py",
        "tests/backend/unit/system/contracts/test_document_contract.py",
        "tests/backend/integration/settings/attachments/test_attachments_contract.py",
        "tests/backend/integration/settings/audit/test_audit_contract.py",
        "tests/backend/integration/settings/attachments/test_attachments_service.py",
        "tests/backend/unit/settings/attachments/test_attachments_ocr.py",
        "tests/backend/integration/workbench/notifications/test_contract_message_visibility.py",
        "tests/backend/integration/workbench/notifications/test_deposit_reminders.py",
        "tests/backend/integration/workbench/notifications/test_installment_reminder_lifecycle.py",
        "tests/backend/integration/workbench/notifications/test_inventory_reminders.py",
        "tests/backend/integration/workbench/notifications/test_notification_inbox.py",
        "tests/backend/integration/workbench/notifications/test_notification_read.py",
        "tests/backend/integration/workbench/notifications/test_notification_tasks.py",
        "tests/backend/integration/workbench/notifications/test_profit_notification_changes.py",
        "tests/backend/integration/workbench/notifications/test_profit_notification_details.py",
        "tests/backend/integration/workbench/notifications/test_profit_notifications.py",
        "tests/backend/integration/workbench/notifications/test_overdue_notifications.py",
        "tests/backend/integration/workbench/notifications/test_profit_notifications_settings.py",
        "tests/backend/integration/workbench/weibo_publisher/test_weibo_products.py",
        "tests/backend/integration/workbench/weibo_publisher/test_weibo_assistant.py",
        "tests/backend/integration/workbench/weibo_publisher/test_weibo_commands.py",
        "tests/backend/integration/workbench/weibo_publisher/test_weibo_state.py",
        "tests/backend/integration/workbench/artwork/test_artwork.py",
        "tests/backend/integration/shared/test_openai_network_transport.py",
        "tests/backend/integration/workbench/ai_finder/test_ai_finder_glossary.py",
        "tests/backend/integration/workbench/ai_finder/test_ai_finder_native_filters.py",
        "tests/backend/integration/workbench/ai_finder/test_ai_finder_detail_review.py",
        "tests/backend/integration/workbench/ai_finder/test_ai_finder_evaluation.py",
        "tests/backend/integration/workbench/ai_finder/test_ai_finder_training.py",
    ],
    "migration": [
        "tests/backend/integration/system/migrations/test_migration.py",
        "tests/backend/integration/system/migrations/test_migration_dictionary_forms.py",
        "tests/backend/integration/system/migrations/test_migration_finance_profit.py",
    ],
    # 跨域基建板块：列表列/导出、部署脚本、覆盖率与迁移基线——改动常横跨多域。
    "platform": [
        "tests/backend/unit/system/contracts/test_core_contract.py",
        "tests/backend/integration/settings/lists/test_list_columns.py",
        "tests/backend/integration/settings/lists/test_list_custom_columns.py",
        "tests/backend/integration/operations/exporting/test_list_export_csv.py",
        "tests/backend/integration/operations/exporting/test_order_export_history_labels.py",
        "tests/backend/integration/operations/exporting/test_order_export_workbook.py",
        "tests/backend/integration/operations/exporting/test_other_list_exports.py",
        "tests/backend/unit/system/release/test_deploy_script_contract.py",
        "tests/backend/unit/system/release/test_release_local_contract.py",
        "tests/backend/unit/system/release/test_release_image_layers.py",
        "tests/backend/unit/system/release/test_image_retention.py",
        "tests/backend/unit/system/release/test_release_gate_cache.py",
        "tests/backend/unit/system/release/test_deploy_migration_contract.py",
        "tests/backend/unit/system/release/test_release_backup_contract.py",
        "tests/backend/unit/system/release/test_backup_scripts.py",
        "tests/backend/integration/business/inventory_ledger/test_inventory_ledger_export.py",
    ],
    "auth": [
        "tests/backend/integration/settings/auth/test_auth_contract.py",
        "tests/backend/integration/settings/users/test_auth_users.py",
        "tests/backend/integration/settings/users/test_auth_teams.py",
        "tests/backend/unit/system/contracts/test_api_contract.py",
        "tests/backend/unit/system/release/test_backup_scripts.py",
        "tests/backend/unit/system/release/test_public_release_security.py",
        "tests/backend/integration/system/test_ratelimit.py",
    ],
}


def unique_paths(groups: list[str]) -> list[str]:
    """保持分组声明顺序，同时去掉跨组复用的测试文件。"""
    seen: set[str] = set()
    paths: list[str] = []
    for group in groups:
        for path in GROUPS[group]:
            if path not in seen:
                seen.add(path)
                paths.append(path)
    return paths


def all_paths() -> list[str]:
    return unique_paths(list(GROUPS))


def changed_paths() -> list[str]:
    result = subprocess.run(
        ["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
        cwd=ROOT.parent,
        check=True,
        capture_output=True,
        text=True,
    )
    entries = iter(result.stdout.split("\0"))
    paths: list[str] = []
    for entry in entries:
        if len(entry) < 4:
            continue
        status = entry[:2]
        paths.append(entry[3:])
        if "R" in status or "C" in status:
            paths.append(next(entries))
    return paths


def _groups_for_source_path(path: str) -> set[str]:
    """源码路径 → 业务域组。规则与历史 groups_for_changes 完全一致，抽出来供
    选测与「结构性变更」判定共用，避免两份 token 规则各自漂移。"""
    selected: set[str] = set()
    if path.startswith(("backend/app/settings/field_definitions/", "backend/app/settings/branding/")) or "foundation" in path \
        or "order_type" in path or "pool" in path or "live_field" in path:
        selected.add("foundation")
    if "account" in path or path.startswith("backend/app/business/inventory"):
        selected.add("accounts")
    if path.startswith("backend/app/trade/") or any(
        t in path for t in ("business/", "order", "state_machine", "request_schema")
    ):
        selected.add("orders")
    if "installment" in path or path == "backend/app/business/shared/recovered_sale.py":
        selected.add("installments")
    if path.startswith("backend/app/finance/") or "finance" in path or "rebate" in path:
        selected.add("finance")
    # 订单日期、事件与详情资金编辑会改同一批资金凭证；资金写入也影响订单和经营报表。
    if (path in (
            "backend/app/business/orders/creation/initial_costs.py",
            "backend/app/business/shared/cancellation/cancellation_model.py",
            "backend/app/business/shared/cancellation/consignment_return_validation.py",
        )
        or path.startswith("backend/app/business/orders/actions/")
        or path.startswith("backend/app/business/orders/event_processing/")
        or path.startswith("backend/app/business/orders/importing/")
        or path.startswith("backend/app/business/orders/editing/")):
        selected.add("finance")
    if path in (
        "backend/app/business/orders/actions/inventory_offsale.py",
        "backend/app/business/orders/editing/mutations.py",
        "backend/app/business/shared/cancellation/consignment_return_validation.py",
        "backend/app/business/orders/editing/system_offsale_metadata.py",
        "backend/app/business/orders/editing/events.py",
        "backend/app/business/orders/editing/orders.py",
        "backend/app/business/orders/editing/system_offsale_time.py",
        "backend/app/business/orders/editing/editor.py",
        "backend/app/business/orders/editing/event_writes.py",
    ):
        selected.add("reporting")
    if path == "backend/app/finance/order_details/order_cashflow_edit.py" or path.startswith((
        "backend/app/finance/cashflow/writes/", "backend/app/finance/deposits/", "backend/app/finance/rebates/",
    )):
        selected.update(("orders", "reporting"))
    if path.startswith("backend/app/finance/cashflow/reads/studio"):
        selected.add("reporting")
    if path.startswith("backend/app/business/inventory/exporting/") or path in (
        "backend/app/business/inventory_ledger/inventory_ledger_router.py",
        "backend/app/business/inventory_ledger/inventory_ledger_export.py",
        "backend/app/business/inventory/router_output.py",
        "backend/app/business/shared/order_detail/view/derived.py",
        "backend/app/business/shared/order_detail/view/finance_rows.py",
        "backend/app/business/shared/order_detail/view/formatting.py",
        "backend/app/business/shared/order_detail/view/events.py",
        "backend/app/business/shared/order_detail/view/extras.py",
        "backend/app/business/shared/order_detail/view/execution.py",
        "backend/app/business/shared/order_detail/view/execution_export.py",
        "backend/app/business/shared/order_detail/view/lifecycle.py",
    ):
        selected.add("platform")
    if path == "desktop/customers/wechat_collector/openai_network.py":
        selected.add("governance")  # 桌面转发同时覆盖共享 TLS 链路
    if path.startswith(("backend/app/workbench/weibo_publisher/", "tests/backend/integration/workbench/weibo_publisher/",
                        "desktop/workbench/weibo_publisher/", "scripts/ops/weibo_publisher/")) or path == "backend/app/domain/weibo.py":
        selected.add("governance")
    # 仅限有作图回归覆盖的文案解析文件，执行器、任务调度及未知模块保留全量兜底。
    if path in {
        "backend/app/workbench/artwork/listing/listing_images.py",
        "backend/app/workbench/artwork/listing/listing_sections.py",
        "backend/app/workbench/artwork/listing/listing_text.py",
    }:
        selected.add("governance")
    if path.startswith("backend/app/workbench/ai_finder/"):
        # 找号解析、搜索、评测与模型设置及样本训练共用配置。
        selected.update(("foundation", "governance"))
    if any(t in path for t in ("customers", "parties", "leads")):
        selected.add("parties")
    if "report" in path:
        selected.add("reporting")
    if path.startswith("backend/app/business/profit_allocation/") or "profit-allocation" in path:
        selected.add("profit-allocation")
    if any(t in path for t in ("notifications", "attachments", "audit")):
        selected.add("governance")
    if any(t in path for t in ("migration", "history")):
        selected.add("migration")
    if any(t in path for t in ("auth", "backup_restore", "main_contract", "settings")):
        selected.add("auth")
    return selected


# 核心 / 共享 / 配置 / 测试基建 / 跨模块取数口：启发式选测不许碰，一律降级全量。
STRUCTURAL_PREFIXES = (
    ".github/workflows/", "scripts/ops/", "tests/manifest.json",
    "backend/app/core/", "backend/app/domain/", "backend/app/shared/", "backend/app/main.py",
    "backend/app/config", "backend/app/settings", "backend/app/db",
    "backend/requirements", "backend/alembic/", "backend/run_regression.py",
    "tests/config/catalog.py", "backend/scripts/promise_catalog.py",
    "conftest.py", "pytest.ini", "tests/conftest.py", "tests/backend/conftest.py",
    "backend/app/business/amounts.py", "backend/app/operations/",
    "backend/app/business/installments/", "backend/app/business/shared/recovered_sale.py",
    "backend/app/business/profit_allocation/", "backend/app/business/shared/",
    "backend/app/auth/", "backend/app/finance/overview/", "backend/app/finance/payroll/items", "backend/app/finance/payroll/projects",
    "backend/app/finance/payroll/settlement", "backend/app/finance/payroll/disbursement",
    "backend/app/finance/payroll/assembly", "backend/app/finance/payroll/periods",
    "backend/app/finance/payroll/order_locks", "backend/app/finance/payroll/commission_orders",
    "frontend/src/settings/auth/", "frontend/H5/settings/auth/",
    "frontend/src/settings/users/", "frontend/H5/settings/users/", "frontend/src/shared/state/session",
    "frontend/src/app/", "frontend/H5/app/", "frontend/src/shared/", "frontend/H5/shared/",
    "frontend/src/business/shared/forms/", "frontend/src/finance/shared/",
    "frontend/H5/business/shared/forms/", "frontend/H5/finance/shared/",
)
FRONTEND_PATHS = ("frontend/src/", "frontend/H5/", "tests/frontend/", "tests/e2e/", "tests/fixtures/")
PR_TEMPLATE = ".github/pull_request_template.md"
DOCUMENT_CONTRACT = "tests/backend/unit/system/contracts/test_document_contract.py"


def _is_document(path: str) -> bool:
    return path.startswith("docs/") or path in {"AGENTS.md", "README.md", "tests/README.md", PR_TEMPLATE}


def structural_change_reason(paths: list[str]) -> str | None:
    """给出首个导致全量的路径和判定，便于补齐关联证据。"""
    for path in paths:
        if ".." in Path(path).parts:
            return f'{path} 路径越界'
        if path.startswith(STRUCTURAL_PREFIXES):
            return f'{path} 命中结构性路径规则'
        if path.startswith(("frontend/src/", "frontend/H5/", "backend/app/")) and re.search(
            r"/(?:auth|permissions?|roles?|security|migrations?)(?:[./_]|$)", path, re.I
        ):
            return f'{path} 命中权限或迁移规则'
        if path.startswith(("frontend/src/", "frontend/H5/")) and path != "frontend/H5/VERSION":
            if path.split("/")[2] not in {"business", "customers", "finance", "operations", "settings", "workbench"}:
                return f'{path} 前端业务域未登记'
        if path.startswith("tests/fixtures/") and not path.endswith((".ts", ".tsx", ".js", ".jsx")):
            return f'{path} 测试夹具类型未登记'
        if path.startswith(FRONTEND_PATHS):
            continue
        if path.startswith("tests/backend/"):
            # 夹具和辅助模块可能被多组引用，不能当作可单独执行的测试。
            if not (REPO / path).is_file() or not Path(path).match("test_*.py"):
                return f'{path} 后端测试不是可独立执行的文件'
            continue
        if path == "VERSION" or _is_document(path):
            continue
        # 发布计划可传入依赖目录。实际资金写入源码始终按高风险处理。
        if path.startswith("backend/app/finance/cashflow/writes/") and not path.endswith("/"):
            return f'{path} 命中资金写入规则'
        if path.startswith("backend/app/") and path.split("/")[2] not in {
            "business", "customers", "finance", "operations", "settings", "workbench", "trade",
        }:
            return f'{path} 后端业务域未登记'
        if not path.startswith(("backend/app/", "desktop/")) or not _groups_for_source_path(path):
            return f'{path} 没有业务分组或路径未登记'
        if not ((REPO / path).is_dir() if path.endswith("/") else (REPO / path).is_file()):
            return f'{path} 文件不存在或目录不匹配'
    return None


def is_structural_change(paths: list[str]) -> bool:
    return structural_change_reason(paths) is not None


# 关联分析只会追踪直接依赖。以下跨域账务不变量和恢复脚本须在收窄后补回。
_RELIABILITY_CASES = {
    "integration/operations/reports/test_reporting_consistency.py": (
        "business/orders/", "business/profit_allocation/", "finance/cashflow/", "finance/deposits/",
        "finance/overview/", "finance/payroll/", "shared/orders/", "operations/reports/",
    ),
    "integration/finance/shared/test_cashflow_write_concurrency.py": (
        "business/orders/event_processing/", "finance/cashflow/writes/", "domain/trade_models/",
    ),
    "integration/finance/cashflow/test_cashflow_totals.py": (
        "finance/cashflow/writes/", "finance/cashflow/cashflows_write_router.py", "shared/idempotency",
    ),
    "integration/workbench/ai_finder/test_ai_finder_evaluation.py": ("workbench/ai_finder/model_client.py",),
}


def reliability_tests(paths: list[str]) -> list[str]:
    """只补充受影响的已登记测试，不缩减原有回归范围。"""
    sources = [p.removeprefix("backend/app/") for p in paths if p.startswith("backend/app/")]
    files = [name for name, prefixes in _RELIABILITY_CASES.items() if any(s.startswith(prefixes) for s in sources)]
    if any(p.startswith(("deploy/scripts/host/recovery-points/", "deploy/scripts/local/pull_recovery_points.py",
                         "deploy/scripts/backup_daily.sh", "deploy/scripts/restore_pg.sh")) for p in paths):
        files.append("unit/system/release/test_backup_scripts.py")
    if any(p in ("backend/scripts/gen_test_case_library.py", "backend/scripts/_case_logic.py",
                 "tests/e2e/support/ui-runtime.ts", "tests/e2e/support/ui-matrix.ts",
                 "tests/ui/system/smoke.spec.ts", "tests/frontend/unit/shared/lib/lists/listColumns.test.ts")
           for p in paths):
        files.append("unit/system/testing/test_manifest_parity.py")
    return ["tests/backend/" + name for name in files]


def groups_for_changes(paths: list[str]) -> list[str]:
    selected: set[str] = set()
    test_groups = {
        test_path: group
        for group, test_paths in GROUPS.items()
        if group not in CROSSCUT_GROUPS
        for test_path in test_paths
    }
    for path in paths:
        if path.startswith(("frontend/", "tests/frontend/", "tests/e2e/", "tests/fixtures/")):
            continue
        if path.startswith("tests/backend/"):
            if path in test_groups:
                selected.add(test_groups[path])
            elif any(path in GROUPS[group] for group in CROSSCUT_GROUPS):
                # 横切守卫可能仅属于 smoke/unit/p0，本身已登记且无需反查业务组。
                continue
            else:
                # 旧行为是「退化成跑全部非横切组」——多跑，不报错，于是 GROUPS 里
                # 写错/漏写的路径永远不会被发现（搬目录时 141 条路径全变，靠这条
                # 退化分支会「看起来一切正常」）。宁可响亮失败。
                raise SystemExit(
                    f"[changed] 测试文件 {path} 不在 GROUPS 任何组内。\n"
                    "把它登记进对应域组后再跑；本次不再退化成跑全量。"
                )
            continue
        if not path.startswith("docs/"):
            selected |= _groups_for_source_path(path)
    return [name for name in GROUPS if name in selected]


def lint_findings(runner: str) -> list[str]:
    """跑 pyflakes 并把结果归一化为「路径 :: 消息」（去掉行列号）。"""
    result = subprocess.run(
        [runner, "-m", "pyflakes", *LINT_TARGETS],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    findings: list[str] = []
    for line in result.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        matched = LINT_LINE_RE.match(line)
        if matched:
            # cwd 是 backend，pyflakes 对 ../tests/backend 会输出带 ../ 的路径；
            # 基线统一用仓库相对路径，故在此归一化。
            clean = matched["path"]
            if clean.startswith("../"):
                clean = clean[3:]
            findings.append(f"{clean} :: {matched['msg']}")
        else:
            findings.append(line)
    return findings


def run_lint(runner: str, *, update_baseline: bool) -> int:
    """静态检查入口：与基线比对，只对新增告警失败。

    存量以 lint_baseline.txt 登记（当前几乎全是 `import app.domain.*` 这类
    为注册 ORM 模型而保留的副作用导入，pyflakes 不认 noqa，故只能白名单）。
    清理存量后用 `lint --update-baseline` 收紧基线。
    """
    try:
        subprocess.run(
            [runner, "-m", "pyflakes", "--version"],
            cwd=ROOT,
            capture_output=True,
            check=True,
        )
    except (subprocess.CalledProcessError, FileNotFoundError):
        print("缺少 pyflakes：请先执行 .venv/bin/python -m pip install -r requirements.txt")
        return 1

    findings = lint_findings(runner)
    if update_baseline:
        LINT_BASELINE.write_text(
            "".join(f"{item}\n" for item in sorted(findings)), encoding="utf-8"
        )
        print(f"已更新 lint 基线：{len(findings)} 条存量告警")
        return 0

    baseline: Counter[str] = Counter()
    if LINT_BASELINE.exists():
        baseline = Counter(
            line.strip()
            for line in LINT_BASELINE.read_text(encoding="utf-8").splitlines()
            if line.strip()
        )
    current = Counter(findings)
    added = current - baseline
    fixed = baseline - current

    if fixed:
        print(f"存量已减少 {sum(fixed.values())} 条，可执行 lint --update-baseline 收紧基线")
    if not added:
        print(f"pyflakes 通过：存量 {sum(current.values())} 条（均在基线内），无新增告警")
        return 0

    print(f"新增 pyflakes 告警 {sum(added.values())} 条：")
    for item, count in sorted(added.items()):
        print(f"  {item}" + (f"  x{count}" if count > 1 else ""))
    return 1


def read_changed_paths_file(path: Path) -> list[str]:
    paths = json.loads(path.read_text(encoding="utf-8"))
    # 发布计划会添加以斜杠结尾的目录范围，交给原有映射完整处理。
    if not isinstance(paths, list) or not paths or any(
        not isinstance(item, str) or "\x00" in item
        or any(part in ("", ".", "..") for part in item.removesuffix("/").split("/"))
        for item in paths
    ):
        raise ValueError("必须是非空的仓库相对路径 JSON 数组")
    return paths


def main() -> int:
    parser = argparse.ArgumentParser(
        description="执行按业务域 / 模块 / 测试类型 / 跨模块拆分的后端回归"
    )
    ci = bool(os.environ.get("CI") or os.environ.get("GITHUB_ACTIONS"))
    parser.add_argument(
        "group", nargs="?", default="ci" if ci else "smoke",
        choices=[*GROUPS, "changed", "all", "ci", "lint", "cross", "fe", *MODULES, "ut", "it", "e2e"],
        help="回归分组：业务域名=板块档；A-F/SYS=模块档；ut/it/e2e=类型档；"
             "cross=跨模块流程；ci/all=全量；fe=前端全量(四档)；lint=静态检查；"
             "changed=按 git 变更或显式变更路径选组",
    )
    parser.add_argument("--type", choices=["ut", "it", "e2e"],
                        help="与模块档组合：仅跑该模块的某类型（如 B --type ut）")
    parser.add_argument("--with-rate-limit", action="store_true",
                        help="云端后端选测包含共享限流验证，整份文件已入选时不重复添加")
    parser.add_argument("--backend-only", action="store_true",
                        help="模块档只跑后端，不跑前端 vitest")
    parser.add_argument("--list", action="store_true", help="仅展示将执行的测试文件")
    parser.add_argument(
        "--update-baseline", action="store_true", help="仅用于 lint：把当前存量告警写入基线"
    )
    change_source = parser.add_mutually_exclusive_group()
    change_source.add_argument(
        "--changed-paths",
        help="逗号分隔的变更路径（CI 由 main-ci-cd 注入原始 push 范围）；"
             "缺省时回退 git status --short（本地开发）",
    )
    change_source.add_argument(
        "--changed-paths-file", type=Path,
        help="UTF-8 JSON 数组文件，包含仓库相对路径（本地发布使用）",
    )
    parser.add_argument(
        "--parallel", action="store_true",
        help="后端 pytest 走 pytest-xdist 多 worker 并行（每个 worker 自动建独立库）。"
             "conftest 已保证默认串行行为不变；仅 -n 时生效，约快 40%。",
    )
    args = parser.parse_args()
    pytest_parallel_args = ["-n", "4", "--dist=loadfile"] if args.parallel else []
    if args.type == "e2e":
        print("暂不支持按模块筛选 E2E；请运行 e2e 执行完整浏览器测试", file=sys.stderr)
        return 2
    if args.group == "e2e":
        if args.backend_only:
            print("E2E 需要前后端联动，不能使用 --backend-only", file=sys.stderr)
            return 2
        specs = sorted((REPO / "tests/e2e").rglob("*.spec.ts"))
        if not specs:
            print("未找到 E2E 测试文件", file=sys.stderr)
            return 1
        if args.list:
            print("# 浏览器 E2E（隔离测试库）")
            for spec in specs:
                print(spec.relative_to(REPO).as_posix())
            return 0
        launcher = REPO / "scripts/ops/test-e2e.sh"
        if not launcher.is_file():
            print("缺少隔离 E2E 启动脚本", file=sys.stderr)
            return 1
        try:
            return subprocess.run(["bash", str(launcher)], cwd=REPO, check=False).returncode
        except OSError as exc:
            print(f"无法启动 E2E：{exc}", file=sys.stderr)
            return 1
    if args.group == "lint":
        return run_lint(
            str(PYTHON) if PYTHON.exists() else sys.executable,
            update_baseline=args.update_baseline,
        )
    if args.group == "fe":
        if args.list:
            print("# 前端全量（fast / quick / react / react-deep）")
            return 0
        return run_frontend_full()
    if args.group == "changed":
        if args.changed_paths_file is not None:
            try:
                paths_changed = read_changed_paths_file(args.changed_paths_file)
            except (OSError, ValueError) as exc:
                parser.error(f"无法读取 --changed-paths-file：{exc}")
            source = "--changed-paths-file 注入"
        elif args.changed_paths is not None:
            paths_changed = args.changed_paths.split(",")
            source = "--changed-paths 注入"
        else:
            paths_changed = changed_paths()
            source = "git status --short"
        frontend_changed = any(x.startswith("frontend/") for x in paths_changed)
        structural_reason = structural_change_reason(paths_changed)
        if (ci and not paths_changed) or structural_reason:
            # 启发式选测看不懂的改动一律全量，绝不靠猜压缩范围。
            selected: list[str] = []
            paths = all_paths()
            label = f"ci（结构性变更降级全量；来源={source}；原因={structural_reason or 'CI 无变更清单'}）"
        else:
            direct = [path for path in paths_changed if path.startswith("tests/backend/")]
            # 按文件选测不经过 smoke，混改文档时需补回契约检查。单改 PR 模板也只查该契约。
            if set(paths_changed) == {PR_TEMPLATE} or (direct and any(map(_is_document, paths_changed))):
                direct.append(DOCUMENT_CONTRACT)
            changed_tests = list(dict.fromkeys(direct))
            # 保留测试文件必须登记分组的守卫，但文件自身变化不再扩展整组。
            groups_for_changes(changed_tests)
            selected = groups_for_changes([
                path for path in paths_changed if not path.startswith("tests/backend/")
            ])
            if changed_tests and not selected:
                paths = changed_tests
                label = f"changed（按文件选测；来源={source}）"
            elif paths_changed and all(path.startswith(FRONTEND_PATHS) for path in paths_changed):
                paths = []
                label = f"changed（纯前端，跳过后端；来源={source}）"
            else:
                selected = ["smoke", *selected]
                paths = unique_paths(selected)
                label = f"changed（{', '.join(selected)}；来源={source}）"
                # 跨组联动、目录注入和结构性变更保留既有范围。
                sources = [p for p in paths_changed if p.startswith("backend/app/")]
                if len(selected) == 2 and not any(p.startswith("desktop/") for p in paths_changed):
                    impact = related_tests(REPO, sources, all_paths())
                    if impact:
                        features, linked = impact
                        paths = list(dict.fromkeys([*unique_paths(["smoke"]), *linked]))
                        label = f"changed（smoke + 关联功能 {', '.join(features)}；来源={source}）"
                paths.extend(path for path in changed_tests if path not in paths)
        extra = [p for p in reliability_tests(paths_changed) if p not in paths]
        if extra:
            paths.extend(extra)
            label += f" + 可靠性专项 {len(extra)} 文件"
        rate_limit = "tests/backend/integration/system/test_ratelimit.py"
        if args.with_rate_limit and rate_limit not in paths:
            paths.append(f"{rate_limit}::TestRateLimiter")
            label += " + 共享限流"
        print(f"按变更自动选择：{label}")
        if args.list:
            if frontend_changed and not args.backend_only:
                print("frontend: npm run check + npm run test:fast")
            print("\n".join(paths))
            return 0
        if paths:
            runner, test_env = pytest_runtime()
            print(f"=== 执行 {label}：{len(paths)} 个后端文件，Python: {runner} ===", flush=True)
            result = subprocess.run(
                [runner, "scripts/ephemeral_test_db.py", "test", "--", runner, "-m", "pytest", "-q", *pytest_parallel_args, *[_pytest_arg(x) for x in paths]],
                cwd=ROOT,
                env=test_env,
                check=False,
            )
            if result.returncode:
                return result.returncode
        if frontend_changed and not args.backend_only:
            fe_root = ROOT.parent / "frontend"
            check_result = subprocess.run(["npm", "run", "check"], cwd=fe_root, check=False)
            if check_result.returncode:
                return check_result.returncode
            return subprocess.run(["npm", "run", "test:fast"], cwd=fe_root, check=False).returncode
        if not ci and source == "git status --short" and any(x.startswith("backend/app/") for x in paths_changed):
            return subprocess.run(
                [sys.executable, "scripts/ops/performance_gate.py", "--postcheck"], cwd=ROOT.parent, check=False,
            ).returncode
        return 0
    fe_paths: list[str] = []
    if args.group == "cross":
        paths = [f"tests/backend/{f}" for f in cross_files()]
        label = "跨模块流程(FLOW-*)"
    elif args.group in MODULES:
        module = args.group
        if args.type:
            paths = [f"tests/backend/{f}" for f in module_type_files(module, args.type)]
            label = f"模块 {module} / 类型 {args.type}"
            if not args.backend_only and args.type == "it":
                fe_paths = frontend_module_files(module)
        else:
            paths = [f"tests/backend/{f}" for f in module_files(module)]
            label = f"模块 {module}（后端 UT+IT）"
            if not args.backend_only:
                fe_paths = frontend_module_files(module)
    elif args.group in ("ut", "it"):
        ttype = args.group
        paths = [f"tests/backend/{f}" for f in type_files(ttype)]
        label = f"类型 {ttype}"
    else:
        paths = all_paths() if args.group in ("all", "ci") else GROUPS[args.group]
        label = args.group
    if args.list:
        print(f"# {label}")
        print("\n".join(paths))
        if fe_paths:
            for f in fe_paths:
                print(f)
        return 0
    if not paths:
        print(f"[{label}] 无匹配后端测试文件")
        return 0
    runner, test_env = pytest_runtime()
    print(f"=== 执行 {label}：{len(paths)} 个后端文件，Python: {runner} ===", flush=True)
    result = subprocess.run(
        [runner, "scripts/ephemeral_test_db.py", "test", "--", runner, "-m", "pytest", "-q", *pytest_parallel_args, *[_pytest_arg(x) for x in paths]],
        cwd=ROOT,
        env=test_env,
        check=False,
    )
    rc = result.returncode
    # 模块档：后端跑完后（如有）再跑前端模块测试（best-effort）
    if fe_paths:
        frc = run_frontend_files(fe_paths)
        rc = rc or frc
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
