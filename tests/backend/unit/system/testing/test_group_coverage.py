"""TESTING-02 每个测试文件必须至少登记在一个运行分组内。

背景：``backend/run_regression.py`` 的 ``GROUPS`` 是逐文件手写的白名单，
``all`` / ``ci`` / 各域组 / ``changed`` 四条路径都只从它取值。白名单里没有的
文件不会报错、不会告警，只是永远不执行——13 个文件 68 个用例曾因此从未进过 CI。

本守卫把「人必须记得登记」变成「CI 必须通过」：

1. 磁盘 ⊆ 分组：新增测试文件不登记就跑不过；
2. 分组 ⊆ 磁盘：重命名或删除文件后必须同步白名单，避免死条目；
3. 路径前缀规范：防止旧目录（``backend/tests/v1``）残留；
4. 同一组内无重复路径；
5. ``all`` / ``ci`` 的取值必须覆盖全部分组。

设计约束：本文件不连数据库，属 unit 组；变更范围测试使用临时隔离 Git 仓库。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from _repo import BACKEND_DIR as BACKEND, BE_TESTS, REPO_ROOT as REPO

sys.path.insert(0, str(BACKEND))

import run_regression as rr  # noqa: E402


def test_backend_test_feature_keys_are_unambiguous(tmp_path):
    from catalog import validate_backend_test_names

    first = tmp_path / 'tests/backend/unit/business/test_example.py'
    second = tmp_path / 'tests/backend/integration/business/test_example.py'
    first.parent.mkdir(parents=True)
    first.touch()
    with pytest.raises(ValueError, match='缺少功能归属'):
        validate_backend_test_names(tmp_path)
    second.parent.mkdir(parents=True)
    second.touch()
    with pytest.raises(ValueError, match='文件名重复'):
        validate_backend_test_names(tmp_path)
    validate_backend_test_names(REPO)


def test_structural_selection_reports_first_blocking_path():
    path = 'backend/app/shared/notification_rules.py'
    reason = rr.structural_change_reason([path])
    assert reason and path in reason and '结构性路径' in reason
    assert rr.structural_change_reason(['backend/app/workbench/notifications/query.py']) is None

EXPECTED_PREFIX = "tests/backend/"


def test_macos_regression_uses_isolated_python313(monkeypatch, tmp_path):
    python = tmp_path / "python3"
    python.touch()
    dependencies = tmp_path / "runtime"
    dependencies.mkdir()
    monkeypatch.setattr(rr.sys, "platform", "darwin")
    monkeypatch.setattr(rr.Path, "home", lambda: Path("/Users/aries"))
    monkeypatch.setattr(rr, "LOCAL_TEST_PYTHON", python, raising=False)
    monkeypatch.setattr(rr, "LOCAL_TEST_DEPENDENCIES", dependencies, raising=False)
    monkeypatch.setattr(rr, "runtime_mismatches", lambda _lock, _runtime: [])
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("TEST_REDIS_URL", raising=False)
    monkeypatch.setenv("PYTHONPATH", "/existing")

    runner, env = rr.pytest_runtime()
    assert runner == str(python)
    assert env["PYTHONPATH"] == f"{dependencies}:/existing"
    assert env["TEST_REDIS_URL"] == "redis://127.0.0.1:6389/0"
    monkeypatch.setenv("CI", "true")
    monkeypatch.setenv("HEIJIN_LOCAL_RELEASE", "1")
    assert rr.pytest_runtime()[0] == str(python)
    checked = []
    monkeypatch.setattr(rr, "runtime_mismatches", lambda lock, _runtime: checked.append(lock.name) or [])
    rr.pytest_runtime()
    assert "requirements-dev.lock.txt" in checked
    monkeypatch.setenv("TEST_REDIS_URL", "redis://127.0.0.1:6390/1")
    assert rr.pytest_runtime()[1]["TEST_REDIS_URL"] == "redis://127.0.0.1:6390/1"
    monkeypatch.setattr(rr, "runtime_mismatches", lambda _lock, _runtime: ["redis 版本不符"])
    with pytest.raises(SystemExit, match="锁文件不一致"):
        rr.pytest_runtime()

    dependencies.rmdir()
    with pytest.raises(SystemExit, match="隔离依赖"):
        rr.pytest_runtime()


def test_ci_regression_uses_its_own_python(monkeypatch, tmp_path):
    python = tmp_path / "venv-python"
    python.touch()
    monkeypatch.setattr(rr.sys, "platform", "linux")
    monkeypatch.setattr(rr, "PYTHON", python)
    monkeypatch.setenv("CI", "true")
    monkeypatch.delenv("HEIJIN_LOCAL_RELEASE", raising=False)
    monkeypatch.setenv("PYTHONPATH", "/ci")
    runner, env = rr.pytest_runtime()
    assert runner == str(python)
    assert env["PYTHONPATH"] == "/ci"
    monkeypatch.setattr(rr.sys, "platform", "darwin")
    assert rr.pytest_runtime()[0] == str(python)


def test_changed_and_group_regressions_use_selected_runtime(monkeypatch):
    from types import SimpleNamespace

    calls = []
    monkeypatch.setattr(rr, "pytest_runtime", lambda: ("test-python", {"PYTHONPATH": "isolated"}))
    monkeypatch.setattr(rr.subprocess, "run", lambda command, **kwargs: calls.append((command, kwargs)) or SimpleNamespace(returncode=0))
    monkeypatch.setattr(rr, "is_structural_change", lambda paths: False)
    monkeypatch.setattr(rr, "groups_for_changes", lambda paths: [])
    for args in (["run_regression.py", "changed", "--backend-only", "--changed-paths", "docs/example.md"],
                 ["run_regression.py", "smoke"]):
        monkeypatch.setattr(rr.sys, "argv", args)
        assert rr.main() == 0
    assert len(calls) == 2
    assert all(command[:7] == ["test-python", "scripts/ephemeral_test_db.py", "test", "--", "test-python", "-m", "pytest"] and kwargs["env"]["PYTHONPATH"] == "isolated"
               for command, kwargs in calls)


def test_frontend_module_regression_uses_repository_relative_test_path(monkeypatch, tmp_path):
    repo = tmp_path / "repo"
    (repo / "frontend").mkdir(parents=True)
    relative = "tests/frontend/module/finance/example.test.tsx"
    test_file = repo / relative
    test_file.parent.mkdir(parents=True)
    test_file.write_text("// test fixture\n", encoding="utf-8")
    bin_dir = repo / "node_modules" / ".bin"
    bin_dir.mkdir(parents=True)
    vitest = bin_dir / "vitest"
    vitest.write_text('#!/bin/sh\nfor arg in "$@"; do case "$arg" in --outputFile=*) out=${arg#--outputFile=};; esac; target="$arg"; done\ntest -f "../$target" || exit 2\nprintf "{}" > "$out"\n', encoding="utf-8")
    vitest.chmod(0o755)
    monkeypatch.setattr(rr, "REPO", repo)
    recorded = []
    monkeypatch.setattr(rr, "record_frontend", lambda path: recorded.append((path, path.read_text())))

    assert rr.run_frontend_files([relative]) == 0
    assert len(recorded) == 1
    report, contents = recorded[0]
    assert contents == "{}"
    assert not report.exists()


@pytest.mark.parametrize("full", [False, True])
def test_frontend_regression_rejects_missing_local_vitest(monkeypatch, tmp_path, full):
    repo = tmp_path / "repo"
    (repo / "frontend").mkdir(parents=True)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    npx = bin_dir / "npx"
    npx.write_text('#!/bin/sh\nexit 0\n', encoding="utf-8")
    npx.chmod(0o755)
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.setattr(rr, "REPO", repo)

    result = rr.run_frontend_full() if full else rr.run_frontend_files(["tests/frontend/example.test.ts"])
    assert result != 0


@pytest.mark.parametrize("full", [False, True])
def test_frontend_regression_never_records_stale_report(monkeypatch, tmp_path, full):
    repo = tmp_path / "repo"
    cache = repo / "frontend" / "node_modules" / ".cache"
    cache.mkdir(parents=True)
    old = cache / ("vitest-full.json" if full else "vitest-module.json")
    old.write_text('{"old":true}', encoding="utf-8")
    bin_dir = repo / "node_modules" / ".bin"
    bin_dir.mkdir(parents=True)
    vitest = bin_dir / "vitest"
    vitest.write_text('#!/bin/sh\nexit 17\n', encoding="utf-8")
    vitest.chmod(0o755)
    npx = tmp_path / "npx"
    npx.write_text('#!/bin/sh\nexit 17\n', encoding="utf-8")
    npx.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.setattr(rr, "REPO", repo)
    recorded = []
    monkeypatch.setattr(rr, "record_frontend", lambda path: recorded.append(path.read_text()))

    result = rr.run_frontend_full() if full else rr.run_frontend_files(["tests/frontend/example.test.ts"])
    assert result == 17
    assert recorded == []
    assert old.read_text(encoding="utf-8") == '{"old":true}'


def test_frontend_regression_rejects_success_without_a_report(monkeypatch, tmp_path):
    repo = tmp_path / "repo"
    (repo / "frontend").mkdir(parents=True)
    bin_dir = repo / "node_modules" / ".bin"
    bin_dir.mkdir(parents=True)
    for path in (bin_dir / "vitest", tmp_path / "npx"):
        path.write_text('#!/bin/sh\nexit 0\n', encoding="utf-8")
        path.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.setattr(rr, "REPO", repo)
    recorded = []
    monkeypatch.setattr(rr, "record_frontend", lambda path: recorded.append(path))

    assert rr.run_frontend_files(["tests/frontend/example.test.ts"]) != 0
    assert recorded == []


def test_frontend_failed_run_records_only_its_fresh_report(monkeypatch, tmp_path):
    repo = tmp_path / "repo"
    (repo / "frontend").mkdir(parents=True)
    bin_dir = repo / "node_modules" / ".bin"
    bin_dir.mkdir(parents=True)
    command = '#!/bin/sh\nfor arg in "$@"; do case "$arg" in --outputFile=*) out=${arg#--outputFile=};; esac; done\nprintf "new" > "$out"\nexit 17\n'
    for path in (bin_dir / "vitest", tmp_path / "npx"):
        path.write_text(command, encoding="utf-8")
        path.chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ.get('PATH', '')}")
    monkeypatch.setattr(rr, "REPO", repo)
    recorded = []
    monkeypatch.setattr(rr, "record_frontend", lambda path: recorded.append(path.read_text()))

    assert rr.run_frontend_files(["tests/frontend/example.test.ts"]) == 17
    assert recorded == ["new"]


def test_frontend_result_recorder_uses_published_index_on_clean_checkout(tmp_path):
    import json
    import shutil

    repo = tmp_path / "repo"
    scripts = repo / "backend/scripts"
    scripts.mkdir(parents=True)
    for name in ("record_frontend_results.py", "_git.py", "_result_rank.py", "_case_logic.py"):
        shutil.copy2(BACKEND / "scripts" / name, scripts / name)
    library = repo / "docs/testing/测试用例库.csv"
    library.parent.mkdir(parents=True)
    library.write_text(
        "测试编号,自动化测试文件及函数,测试函数标识\n"
        "IT-D01-001,tests/frontend/module/finance/example.test.tsx,case example\n"
        "IT-D01-002,tests/frontend/module/finance/example.test.tsx,字段 $state 时显示 $label\n",
        encoding="utf-8-sig",
    )
    report = repo / "frontend/report.json"
    report.parent.mkdir(parents=True)
    report.write_text(json.dumps({"testResults": [{
        "name": str(repo / "tests/frontend/module/finance/example.test.tsx"),
        "assertionResults": [
            {"title": "case example", "status": "passed", "duration": 1},
            {"title": "字段 启用 时显示 账号", "status": "passed", "duration": 1},
            {"title": "字段 停用 时显示 占位", "status": "failed", "duration": 1},
        ],
    }]}), encoding="utf-8")

    result = subprocess.run([sys.executable, str(scripts / "record_frontend_results.py"), "--json", str(report), "--transient"],
                            cwd=repo, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    output = repo / "docs/testing/测试结果库/results.jsonl"
    rows = {row["case_no"]: row for row in map(json.loads, output.read_text(encoding="utf-8").splitlines())}
    row = rows["IT-D01-001"]
    assert row["case_no"] == "IT-D01-001" and row["status"] == "PASS"
    assert row["evidence"] == ""
    assert row["executions"] == 1
    assert rows["IT-D01-002"]["executions"] == 2
    assert rows["IT-D01-002"]["status"] == "FAIL"


def test_e2e_result_recorder_preserves_skipped_reason(tmp_path):
    import json
    import shutil

    repo = tmp_path / "repo"
    scripts = repo / "backend/scripts"
    scripts.mkdir(parents=True)
    for name in ("record_e2e_results.py", "_git.py", "_result_rank.py", "_case_logic.py"):
        shutil.copy2(BACKEND / "scripts" / name, scripts / name)
    library = repo / "docs/testing/测试用例库.csv"
    library.parent.mkdir(parents=True)
    library.write_text(
        "测试编号,自动化测试文件及函数,测试函数标识\n"
        "E2E-001,tests/e2e/customers/wechat.spec.ts,图形会话\n",
        encoding="utf-8-sig",
    )
    report = repo / "frontend/report.json"
    report.parent.mkdir(parents=True)
    report.write_text(json.dumps({"suites": [{"specs": [{
        "file": "customers/wechat.spec.ts", "title": "图形会话", "tests": [
            {"status": "flaky", "results": [
                {"status": "failed", "duration": 4},
                {"status": "passed", "duration": 5, "steps": [
                    {"title": "字段", "steps": [{"title": "H5 下拉定位检查"}]}]},
            ]},
            {"status": "skipped", "results": [{"status": "skipped", "duration": 0,
                "annotations": [{"type": "skip", "description": "需要显式启用本机 Mac 图形会话"}]}]},
        ],
    }]}]}), encoding="utf-8")

    result = subprocess.run([sys.executable, str(scripts / "record_e2e_results.py"), "--json", str(report)],
                            cwd=repo, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    row = json.loads((repo / "docs/testing/测试结果库/results.jsonl").read_text(encoding="utf-8"))
    assert row["status"] == "SKIP"
    assert row["reason"] == "需要显式启用本机 Mac 图形会话"
    assert row["executions"] == 2
    assert row["select_checks"] == 1
    assert row["duration"] == 0.009




def test_e2e_runs_isolated_launcher_and_propagates_exit_code(monkeypatch, tmp_path, capsys):
    repo = tmp_path / "repo"
    spec = repo / "tests/e2e/finance/finance.spec.ts"
    spec.parent.mkdir(parents=True)
    spec.touch()
    launcher = repo / "scripts/ops/test-e2e.sh"
    launcher.parent.mkdir(parents=True)
    launcher.write_text('#!/bin/sh\nprintf called > "$E2E_PROBE_LOG"\nexit 23\n', encoding="utf-8")
    marker = tmp_path / "launcher-called"
    monkeypatch.setenv("E2E_PROBE_LOG", str(marker))
    monkeypatch.setattr(rr, "REPO", repo)
    monkeypatch.setattr(rr.sys, "argv", ["run_regression.py", "e2e", "--list"])
    assert rr.main() == 0
    assert "tests/e2e/finance/finance.spec.ts" in capsys.readouterr().out
    assert not marker.exists()
    monkeypatch.setattr(rr.sys, "argv", ["run_regression.py", "e2e"])

    assert rr.main() == 23
    assert marker.read_text() == "called"


@pytest.mark.parametrize("list_only", [False, True])
def test_module_e2e_filter_fails_closed_when_not_supported(monkeypatch, list_only):
    args = ["run_regression.py", "B", "--type", "e2e"]
    if list_only:
        args.append("--list")
    monkeypatch.setattr(rr.sys, "argv", args)
    assert rr.main() != 0


def _ci_scope(repo: Path, **overrides: str) -> dict[str, str]:
    env = {**os.environ, "CI_EVENT_NAME": "push", "CI_FULL_SUITE": "false", "CI_CHANGED_PATHS": "",
           "CI_BASE_SHA": "", "CI_HEAD_SHA": "", **overrides}
    result = subprocess.run([sys.executable, str(REPO / "scripts/ops/ci_test_scope.py")],
                            cwd=repo, env=env, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    return dict(line.split("=", 1) for line in result.stdout.splitlines())


_ORDER_SPECS = "tests/e2e/cross/business-write.spec.ts,tests/e2e/cross/orders-lifecycle.spec.ts"
_FINANCE_SPECS = "tests/e2e/cross/finance-write-ui.spec.ts,tests/e2e/finance/transfer-and-installment.spec.ts"
_AUTH_SPECS = "tests/e2e/settings/auth/auth-login.spec.ts,tests/e2e/settings/auth/role-switch.spec.ts"
_IMPORT_SPEC = "tests/e2e/settings/order-import.spec.ts"
_SMOKE_SPEC = "tests/e2e/system/smoke.spec.ts"
_TRADE_SPECS = f"{_ORDER_SPECS},{_FINANCE_SPECS}"
_CORE_SPECS = f"{_TRADE_SPECS},{_AUTH_SPECS},{_IMPORT_SPEC},{_SMOKE_SPEC}"


@pytest.mark.parametrize(("paths", "full", "mode", "expected"), [
    ("tests/e2e/support/order-ledger.ts", "false", "selected", f"{_ORDER_SPECS},tests/e2e/cross/finance-write-ui.spec.ts"),
    *((path, "false", "none", "") for path in (
        "docs/研发流程.md",
    )),
    *((path, "false", "selected", f"{_FINANCE_SPECS},tests/e2e/settings/auth/role-switch.spec.ts") for path in (
        "backend/app/finance/payroll/payments.py",
        "frontend/src/finance/FinancePage.tsx",
        "frontend/src/finance/studio/CapitalPanel.tsx",
        "frontend/H5/finance/payroll/H5Payroll.css",
        "frontend/H5/finance/payroll/H5Payroll.tsx",
        "frontend/H5/finance/studio/H5StudioTotals.tsx",
        "frontend/src/finance/payroll/PayrollActionModal.tsx",
        "frontend/src/finance/payroll/PayrollPanel.tsx",
        "frontend/src/finance/payroll/usePayrollActions.ts",
        "frontend/src/finance/payroll/usePayrollPeriod.ts",
        "frontend/src/finance/studio/StudioExpensePanel.tsx",
    )),
    *((path, "false", "selected", _FINANCE_SPECS) for path in (
        "backend/app/business/installments/dispositions/cancel.py",
        "backend/app/finance/overview/balances.py",
        "backend/app/finance/overview/calibrations.py",
        "backend/app/finance/overview/deposit_amounts.py",
        "backend/app/finance/overview/finance_overview.py",
        "backend/app/finance/overview/occupied_orders.py",
        "backend/app/finance/overview/overview_router.py",
        "backend/app/finance/overview/overview_schemas.py",
        "frontend/H5/business/installments/H5Contracts.css",
        "frontend/H5/business/installments/H5Contracts.tsx",
        "frontend/H5/finance/cashflow/H5Cashflow.css",
        "frontend/H5/finance/cashflow/H5Cashflow.tsx",
        "frontend/H5/finance/deposits/H5Deposits.css",
        "frontend/H5/finance/deposits/H5Deposits.tsx",
        "frontend/H5/finance/overview/H5FundsAccounts.css",
        "frontend/H5/finance/overview/H5FundsAccounts.tsx",
        "frontend/H5/finance/overview/H5FundsOverview.css",
        "frontend/H5/finance/overview/H5FundsOverview.tsx",
        "frontend/H5/finance/overview/H5FundsPie.css",
        "frontend/H5/finance/overview/H5FundsPie.tsx",
        "frontend/H5/finance/overview/H5FundsWallet.tsx",
        "frontend/H5/finance/reconciliation/H5Reconciliation.css",
        "frontend/H5/finance/reconciliation/H5Reconciliation.tsx",
        "frontend/H5/finance/shared/H5CashflowTotals.tsx",
        "frontend/H5/finance/shared/H5FinanceReport.css",
        "frontend/H5/finance/shared/H5FinanceReport.tsx",
        "frontend/H5/finance/shared/H5FundsShell.css",
        "frontend/H5/finance/transfers/H5TransferPreview.css",
        "frontend/H5/finance/transfers/H5TransferPreview.tsx",
        "frontend/src/business/installments/InstallmentsPanel.css",
        "frontend/src/business/installments/InstallmentsPanel.tsx",
        "frontend/src/business/installments/components/contractColumns.tsx",
        "frontend/src/business/installments/hooks/useContractActions.ts",
        "frontend/src/business/shared/rebate/RebateDetails.tsx,frontend/src/business/installments/modals/PaymentModals.tsx",
        "frontend/src/finance/FinancePage.css",
        "frontend/src/finance/deposits/DepositSection.tsx",
        "frontend/src/finance/overview/AvailableBalanceTrend.tsx",
        "frontend/src/finance/overview/DesktopFundsOverview.css",
        "frontend/src/finance/overview/DesktopFundsOverview.tsx",
        "frontend/src/finance/overview/OverviewTab.tsx",
        "frontend/src/finance/overview/fundsComposition.ts",
        "frontend/src/finance/overview/useOverviewPools.ts",
        "frontend/src/finance/reconciliation/AccountCheckPanel.tsx",
        "frontend/src/finance/reconciliation/ReconciliationTab.tsx",
        "frontend/src/finance/transfers/TransferModal.tsx",
        "frontend/src/finance/transfers/TransferRepairModal.tsx",
        "frontend/src/finance/transfers/useTransferActions.ts",
        "tests/e2e/support/delivery-proof.ts",
        "tests/e2e/support/party-selection.ts",
        "tests/e2e/support/write-confirmation.ts",
    )),
    *((path, "false", "selected", _ORDER_SPECS) for path in (
        "backend/app/business/orders/event_processing/consignment.py",
        "backend/app/business/profit_allocation/router.py",
        "frontend/H5/business/H5Business.css",
        "frontend/H5/business/inventory/InventoryPanel/H5InventoryLedger.css",
        "frontend/H5/business/inventory/InventoryPanel/H5InventoryListRow.tsx",
        "frontend/H5/business/orders/ledger/H5OrdersList.css",
        "frontend/H5/business/orders/ledger/H5OrdersList.tsx",
        "frontend/H5/business/shared/H5AccountCard.tsx",
        "frontend/H5/business/shared/order-create/MobileCreateBusinessModal.css",
        "frontend/src/business/inventory/InventoryPanel/list/InventoryLedger.tsx",
        "frontend/src/business/orders/ledger/actions/OrdersLedgerRowActions.tsx",
        "frontend/src/business/profit_allocation/useProfitAllocation.ts",
        "frontend/src/business/shared/order_detail/OrderDetail.css",
    )),
    *((path, "false", "selected", _ORDER_SPECS) for path in (
        "frontend/src/business/shared/operations/offsale/offsale-modal.tsx",
    )),
    *((path, "false", "selected", _TRADE_SPECS) for path in (
        "frontend/src/business/inventory/InventoryPanel/actions/useInventoryActions.ts",
        "frontend/src/business/orders/actions/useOrderActionModals.ts",
    )),
    *((path, "false", "selected", _CORE_SPECS) for path in (
        "backend/app/settings/lists/definitions/finance.py",
        "frontend/H5/settings/MobileSettings.tsx",
        "frontend/H5/settings/config_center/MobileConfigCenterPanel.tsx",
        "frontend/src/settings/ai_configuration/artwork/ArtworkSettings.tsx",
        "frontend/src/settings/audit/useAuditColumns.tsx",
        "frontend/src/settings/config_center/ConfigCenterPanel.css",
        "frontend/src/settings/config_center/business_categories/fund_accounts/PoolsPanel.tsx",
        "frontend/src/settings/config_center/field_configuration/form_fields/useOrderFormFieldData.ts",
        "frontend/src/settings/config_center/numbering/SequencesPanel.tsx",
        "frontend/src/settings/config_center/useConfigGroups.ts",
        "frontend/src/settings/shared/OptionDictionarySection.tsx",
    )),
    ("frontend/src/settings/config_center/business_rules/reminders/BusinessReminderSettingsPanel.tsx",
     "false", "selected", f"{_SMOKE_SPEC},{_AUTH_SPECS}"),
    *((path, "false", "selected", f"{_IMPORT_SPEC},{_SMOKE_SPEC}") for path in (
        "frontend/src/settings/SettingsPage.tsx",
        "frontend/src/settings/configCatalog.ts",
        "frontend/src/settings/panels/panelRegistry.tsx",
    )),
    ("backend/app/business/orders/importing/router.py", "false", "selected", f"{_ORDER_SPECS},{_IMPORT_SPEC}"),
    *((path, "false", "selected", _TRADE_SPECS) for path in (
        "backend/app/business/inventory/inventory.py",
        "frontend/src/business/businessPanels.ts",
        "backend/app/business/orders/creation/create.py,frontend/src/finance/cashflow/CashflowTab.tsx",
        "backend/app/customers/leads/followups/writes.py",
        "backend/app/customers/shared/wechat_contact_identity.py",
        "backend/app/operations/reports/analysis.py",
        "backend/app/operations/reports/daily_pnl.py",
        "backend/app/operations/schemas.py",
        "frontend/H5/customers/leads/H5LeadDetail.tsx",
        "frontend/H5/customers/shared/H5CustomerDetail.css",
        "frontend/H5/customers/shared/H5CustomerForms.css",
        "frontend/H5/customers/shared/H5CustomerLists.css",
        "frontend/H5/customers/shared/H5PartyList.css",
        "frontend/H5/customers/shared/H5PartyList.tsx",
        "frontend/H5/customers/shared/useH5CustomerNavigation.ts",
        "frontend/H5/customers/wechat/H5WechatRecords.css",
        "frontend/H5/operations/reports/commission/H5Commission.css",
        "frontend/H5/operations/reports/data_center/H5DataCenter.css",
        "frontend/src/business/shared/cancellation/InstallmentRefundFields.tsx",
        "frontend/src/business/shared/order-create/CreateBusinessModal.tsx,backend/app/finance/cashflow/writes/create.py",
        "frontend/src/customers/CustomersPage.tsx",
        "frontend/src/customers/counterparty/CounterpartyDetailDrawer.tsx",
        "frontend/src/customers/counterparty/CounterpartyFormModals.tsx",
        "frontend/src/customers/counterparty/CounterpartyPanel.tsx",
        "frontend/src/customers/leads/CustomerLeadPanel.tsx",
        "frontend/src/customers/leads/LeadFollowupModal.tsx",
        "frontend/src/customers/leads/useCustomerLeadActions.ts",
        "frontend/src/customers/leads/useLeadAssignment.tsx",
        "frontend/src/customers/profiles/CustomerCreateModal.tsx",
        "frontend/src/customers/profiles/CustomerDetailDrawer.tsx",
        "frontend/src/customers/profiles/CustomerEditModal.tsx",
        "frontend/src/customers/profiles/CustomerPanel.tsx",
        "frontend/src/customers/shared/fields/PartyExtraFields.tsx",
        "frontend/src/customers/shared/PartyMergeDialog.tsx",
        "frontend/src/operations/ReportsPage.tsx",
        "frontend/src/operations/reports/AnalysisReport.tsx",
        "frontend/src/operations/reports/DataCenterPanel.tsx",
        "frontend/src/operations/reports/ReportExportButton.tsx",
        "frontend/src/operations/reports/charts/BuyerTrendChart.tsx",
        "frontend/src/operations/reports/charts/CycleTrendChart.tsx",
        "frontend/src/operations/reports/charts/LossTrendChart.tsx",
        "frontend/src/operations/reports/charts/MonthlyAmountTrend.tsx",
        "frontend/src/operations/reports/commission/CommissionRankingReport.tsx",
        "frontend/src/operations/reports/commission/CommissionReport.tsx",
        "frontend/src/operations/reports/daily/DailyPnlReport.tsx",
        "frontend/src/operations/reports/daily/DailyTrendChart.tsx",
        "frontend/src/operations/reports/profit/BusinessPnlReport.tsx",
        "frontend/src/operations/reports/profit/MonthlyCashflowChart.tsx",
        "frontend/src/operations/reports/profit/MonthlyPnlReport.tsx",
        "frontend/src/operations/reports/profit/OperatingPnlReport.tsx",
        "frontend/src/operations/reports/profit/OrderProfitReport.tsx",
        "frontend/src/operations/reports/profit/ProfitTrendChart.tsx",
    )),
    *((path, "false", "selected", f"{_SMOKE_SPEC},tests/e2e/finance/transfer-and-installment.spec.ts") for path in (
        "frontend/src/workbench/preferences/workbenchLayout.ts,frontend/H5/workbench/H5Workbench.css",
        "frontend/src/workbench/quick-access/QuickAccess.tsx",
        "frontend/src/workbench/ai_finder/AiFinderModal.tsx",
    )),
    ("backend/app/settings/auth/service.py", "false", "selected", f"{_AUTH_SPECS},{_IMPORT_SPEC}"),
    *((path, "false", "selected", _AUTH_SPECS) for path in (
        "frontend/src/settings/users/roles/RolesPanel.tsx",
        "tests/e2e/settings/auth/auth-login.spec.ts,frontend/src/settings/auth/LoginPage.tsx",
    )),
    *((path, "false", "all", "") for path in (
        "../tests/e2e/system/smoke.spec.ts",
        "backend/requirements-dev.lock.txt",
        "frontend/H5/shared/ui/charts/H5ReportTrend.css",
        "frontend/src/shared/ui/charts/DesktopTrendChart.css",
        "frontend/src/shared/ui/charts/ReportTrendChart.css",
        "frontend/src/shared/ui/charts/ReportTrendChart.tsx",
        "frontend/src/shared/ui/charts/ReportTrendControls.tsx",
        "frontend/src/shared/ui/charts/ReportTrendEmpty.tsx",
        "frontend/src/workbench/unmapped.tsx,frontend/src/workbench/WorkbenchPage.tsx",
        "tests/e2e/support/api-stub.ts",
        "tests/e2e/support/deleted.ts",
        "tests/e2e/system/deleted.spec.ts",
    )),
    *((path, "false", "selected", _IMPORT_SPEC) for path in (
        "tests/e2e/settings/order-import.spec.ts",
        "tests/e2e/support/import-workbook.ts",
        "tests/e2e/support/modal-workflows.ts",
    )),
    *((path, "false", "selected", f"{_SMOKE_SPEC},tests/e2e/cross/business-write.spec.ts") for path in (
        "tests/e2e/support/ui-mock.ts,tests/fixtures/shared/ui/business.json",
    )),
    *((path, "true", "all", "") for path in (
        "frontend/src/finance/FinancePage.tsx",
    )),
])
def test_ci_selects_changed_e2e_specs(paths, full, mode, expected):
    script = REPO / "scripts/ops/e2e_test_scope.py"
    assert script.exists(), "E2E 变更需要可执行的选测入口"
    result = subprocess.run([sys.executable, str(script)], cwd=REPO, check=True, capture_output=True, text=True,
                            env={**os.environ, "E2E_CHANGED_PATHS": paths, "E2E_FULL_SUITE": full})
    output = dict(line.split("=", 1) for line in result.stdout.splitlines())
    if mode == "selected" and any(path.startswith(("frontend/src/", "frontend/H5/"))
                                  and path.endswith((".tsx", ".css")) for path in paths.split(",")):
        expected = ",".join(dict.fromkeys([*expected.split(","), _SMOKE_SPEC]))
    assert output == {"e2e_mode": mode, "e2e_paths": expected}


def test_customer_api_scope_keeps_cross_domain_consumers_and_unknown_fallback():
    import runpy
    select = runpy.run_path(str(REPO / "scripts/ops/e2e_test_scope.py"))["select"]
    notification_rules = set(select(["backend/app/shared/notification_rules.py"], False)[1])
    assert set(_FINANCE_SPECS.split(",")) <= notification_rules
    assert set(_ORDER_SPECS.split(",")) <= notification_rules
    assert select(["backend/app/shared/unmapped.py"], False) == ("all", [])
    files = {p.relative_to(REPO).as_posix() for p in (REPO / "tests/e2e").rglob("*.spec.ts")}
    assert files == set(_CORE_SPECS.split(","))
    for path in files:
        assert select([path], False) == ("selected", [path])
    assert select(["frontend/src/business/shared/sale/SaleModal.tsx"], False) == ("selected", [*_TRADE_SPECS.split(","), _SMOKE_SPEC])
    assert select(["frontend/scripts/ui/form_guard.mjs"], False) == ("selected", [_SMOKE_SPEC])
    assert select(["frontend/scripts/ui/ux-accessibility.mjs"], False) == ("selected", [_SMOKE_SPEC])
    assert select(["frontend/src/customers/CustomersPage.css", "frontend/src/customers/CustomersPage.tsx"], False)[1].count(_SMOKE_SPEC) == 1
    for name in ("customers.api", "counterparties.api", "partyRequests", "leads.api"):
        path = f"frontend/src/shared/api/{name}.ts"
        mode, specs = select([path], False)
        assert mode == "selected"
        assert set(_ORDER_SPECS.split(",")) <= set(specs)
        if name != "leads.api":
            assert set(_FINANCE_SPECS.split(",")) | {_IMPORT_SPEC} <= set(specs)
        assert select([path, "frontend/src/shared/api/client.ts"], False) == ("all", [])
        assert select([path], True) == ("all", [])


def test_ci_scope_includes_all_commits_and_both_sides_of_renames(tmp_path):
    def git(*args):
        return subprocess.run(["git", *args], cwd=tmp_path, check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q")
    git("config", "user.name", "CI Test")
    git("config", "user.email", "ci-test@example.invalid")
    git("config", "commit.gpgsign", "false")
    (tmp_path / "backend").mkdir()
    (tmp_path / "backend/original.py").write_text("original\n")
    git("add", "backend/original.py")
    git("commit", "-qm", "test: base")
    base = git("rev-parse", "HEAD")
    (tmp_path / "frontend").mkdir()
    git("mv", "backend/original.py", "frontend/moved.py")
    git("commit", "-qm", "test: rename")
    (tmp_path / "notes.md").write_text("changed\n")
    git("add", "notes.md")
    git("commit", "-qm", "test: second change")
    head = git("rev-parse", "HEAD")

    scope = _ci_scope(tmp_path, CI_BASE_SHA=base, CI_HEAD_SHA=head)
    assert scope["mode"] == "changed" and scope["full_suite"] == "false"
    assert set(scope["changed_paths"].split(",")) == {"backend/original.py", "frontend/moved.py", "notes.md"}
    pr_scope = _ci_scope(tmp_path, CI_EVENT_NAME="pull_request", CI_BASE_SHA=base, CI_HEAD_SHA=head)
    assert pr_scope == scope
    git("commit", "--allow-empty", "-qm", "test: empty")
    empty_scope = _ci_scope(tmp_path, CI_BASE_SHA=head, CI_HEAD_SHA=git("rev-parse", "HEAD"))
    assert empty_scope["mode"] == "changed" and empty_scope["changed_paths"] == "VERSION"
    (tmp_path / "unsafe,name.py").write_text("changed\n")
    git("add", "unsafe,name.py")
    git("commit", "-qm", "test: unsafe path")
    unsafe = _ci_scope(tmp_path, CI_BASE_SHA=head, CI_HEAD_SHA=git("rev-parse", "HEAD"))
    assert unsafe["mode"] == "full" and unsafe["full_suite"] == "true"


@pytest.mark.parametrize(("event", "full", "paths", "expected_mode"), [
    ("push", "false", "backend/app/finance/overview/balances.py", "changed"),
    ("workflow_dispatch", "false", "backend/app/finance/overview/balances.py", "changed"),
    ("workflow_dispatch", "false", "", "full"),
    ("push", "true", "backend/app/finance/overview/balances.py", "full"),
    ("push", "false", "", "full"),
    ("pull_request", "false", "", "full"),
    ("push", "false", "bad\npath", "full"),
])
def test_ci_scope_requires_full_suite_when_change_range_is_unknown(tmp_path, event, full, paths, expected_mode):
    scope = _ci_scope(tmp_path, CI_EVENT_NAME=event, CI_FULL_SUITE=full, CI_CHANGED_PATHS=paths)
    assert scope["mode"] == expected_mode
    assert scope["full_suite"] == ("true" if expected_mode == "full" else "false")
    if expected_mode == "changed":
        assert scope["changed_paths"] == paths
    else:
        assert scope["groups"] == "ci"


@pytest.mark.parametrize("path", [
    ".github/workflows/main-ci-cd.yml",
    "scripts/ops/auto_release.sh",
    "tests/manifest.json",
    "tests/backend/conftest.py",
    "backend/app/shared/orders/order_amounts.py",
    "backend/app/shared/orders/order_profit_recognition.py",
])
def test_ci_and_shared_accounting_changes_require_full_regression(path):
    """持续集成及共享金额口径变更必须全量回归。"""
    assert rr.is_structural_change([path])


def test_backend_daily_default_and_frontend_skip(monkeypatch, capsys):
    """日常默认只运行核心冒烟，纯页面改动不能用空列表启动 pytest。"""
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setattr(rr.sys, "argv", ["run_regression.py", "--list"])
    assert rr.main() == 0
    assert capsys.readouterr().out.splitlines()[1:] == rr.GROUPS["smoke"]
    monkeypatch.setattr(rr, "pytest_runtime", lambda: pytest.fail("纯前端不应启动 pytest"))
    monkeypatch.setattr(rr.sys, "argv", ["run_regression.py", "changed", "--backend-only",
                                        "--changed-paths", "frontend/src/finance/FinancePage.tsx"])
    assert rr.main() == 0
    assert "跳过后端" in capsys.readouterr().out


def test_backend_mixed_unknown_or_critical_changes_run_full(monkeypatch, capsys):
    """已知业务路径不能掩盖权限、迁移、接口契约或未知变更。"""
    source = "backend/app/customers/shared/list_filters.py"
    ordinary = _list_changed_tests(monkeypatch, capsys, [source])
    assert ordinary[1:] == rr.unique_paths(["smoke", "parties"])
    for risk in ("backend/alembic/versions/new.py", "backend/app/settings/auth/router.py",
                 "backend/app/finance/cashflow/writes/create.py", "frontend/src/shared/api/customers.api.ts",
                 "backend/app/customers/deleted.py", "unknown/new.py", "frontend/src/unmapped/view.tsx"):
        assert _list_changed_tests(monkeypatch, capsys, [source, risk])[1:] == rr.all_paths(), risk


def test_changed_paths_includes_renamed_and_untracked_test_files(tmp_path, monkeypatch):
    def git(*args):
        return subprocess.run(["git", *args], cwd=tmp_path, check=True, capture_output=True, text=True)

    git("init", "-q")
    git("config", "user.name", "Regression Test")
    git("config", "user.email", "regression-test@example.invalid")
    git("config", "commit.gpgsign", "false")
    old = Path("tests/backend/integration/finance/test_moved.py")
    new = Path("tests/backend/integration/finance/deposits/test_moved.py")
    extra = Path("tests/backend/integration/finance/deposits/test_new.py")
    (tmp_path / old).parent.mkdir(parents=True)
    (tmp_path / old).write_text("def test_moved(): pass\n", encoding="utf-8")
    (tmp_path / "backend").mkdir()
    git("add", str(old))
    git("commit", "-qm", "test: initial file")
    (tmp_path / new).parent.mkdir(parents=True)
    git("mv", str(old), str(new))
    (tmp_path / extra).write_text("def test_new(): pass\n", encoding="utf-8")
    monkeypatch.setattr(rr, "ROOT", tmp_path / "backend")

    assert set(rr.changed_paths()) == {str(old), str(new), str(extra)}


def test_removed_test_path_uses_full_regression_but_new_unregistered_file_still_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(rr, "REPO", tmp_path)
    old = "tests/backend/integration/finance/test_moved.py"
    new = "tests/backend/integration/finance/deposits/test_new_unregistered.py"
    (tmp_path / new).parent.mkdir(parents=True)
    (tmp_path / new).write_text("def test_new(): pass\n", encoding="utf-8")

    assert rr.is_structural_change([old, new])
    assert not rr.is_structural_change([new])
    with pytest.raises(SystemExit, match="不在 GROUPS"):
        rr.groups_for_changes([new])


def test_ci_includes_rate_limit_once_for_selected_and_full_regression(monkeypatch, capsys):
    """CI 选测必须包含限流验证，命中整份文件或全量时只执行一次。"""
    rate = "tests/backend/integration/system/test_ratelimit.py"
    assert rr.all_paths().count(rate) == 1
    for change, expected in [("frontend/src/finance/FinancePage.tsx", rate + "::TestRateLimiter"),
                             ("frontend/src/app/App.tsx", rate),
                             (rate, rate), ("backend/run_regression.py", rate)]:
        monkeypatch.setattr(rr.sys, "argv", [
            "run_regression.py", "changed", "--backend-only", "--list", "--with-rate-limit",
            "--changed-paths", change,
        ])
        assert rr.main() == 0
        assert [line for line in capsys.readouterr().out.splitlines() if line.startswith(rate)] == [expected]


def _list_changed_tests(monkeypatch, capsys, paths):
    monkeypatch.setattr(rr.sys, "argv", [
        "run_regression.py", "changed", "--backend-only", "--list", "--changed-paths", ",".join(paths),
    ])
    assert rr.main() == 0
    return capsys.readouterr().out.splitlines()


@pytest.mark.parametrize("target", [
    "tests/backend/integration/finance/shared/test_finance_api.py",
    "tests/backend/unit/system/testing/test_db_channel.py",
])
def test_changed_backend_test_runs_only_its_file_locally(monkeypatch, capsys, target):
    """本地单文件变更只选择对应业务测试或共享守卫。"""
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    selected = _list_changed_tests(monkeypatch, capsys, [target])
    assert [path for path in selected if path.startswith("tests/backend/")] == [target]


def test_changed_docs_keep_direct_tests_and_one_document_contract(monkeypatch, capsys):
    """混改文档和后端测试时必须保留直接用例，文档契约只运行一次。"""
    target = "tests/backend/unit/system/contracts/test_api_contract.py"
    contract = "tests/backend/unit/system/contracts/test_document_contract.py"
    docs = ["docs/数据字典.md", "docs/代码审查规范.md"]
    assert _list_changed_tests(monkeypatch, capsys, [*docs, target])[1:] == [target, contract]
    assert _list_changed_tests(monkeypatch, capsys, [*docs, contract, contract])[1:] == [contract]
    assert _list_changed_tests(monkeypatch, capsys, docs)[1:] == rr.GROUPS["smoke"]


def test_changed_pr_template_selects_document_contract(monkeypatch, capsys):
    """单改 PR 模板仅检查文档契约，混改时保留其他测试和业务组。"""
    template = ".github/pull_request_template.md"
    contract = "tests/backend/unit/system/contracts/test_document_contract.py"
    target = "tests/backend/unit/system/testing/test_db_channel.py"
    assert _list_changed_tests(monkeypatch, capsys, [template])[1:] == [contract]
    assert _list_changed_tests(monkeypatch, capsys, [template, target])[1:] == [target, contract]
    source = "backend/app/customers/shared/list_filters.py"
    assert _list_changed_tests(monkeypatch, capsys, [template, source])[1:] == rr.unique_paths(["smoke", "parties"])


def test_changed_pr_template_does_not_hide_structural_changes(monkeypatch, capsys):
    """PR 模板与工作流、迁移或未知文件同时改动时必须全量回归。"""
    for path in (".github/workflows/backend-gate.yml", "backend/alembic/env.py", ".github/other.md"):
        paths = [".github/pull_request_template.md", path]
        assert _list_changed_tests(monkeypatch, capsys, paths)[1:] == rr.all_paths(), path


def test_changed_paths_file_selects_tail_of_large_list_without_splitting_paths(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    target = "tests/backend/integration/finance/shared/test_finance_api.py"
    paths = [f"docs/{'release-' * 16}{index}.md" for index in range(2500)]
    paths.extend(["docs/发布,\nbackend/app/domain/example.py", target])
    listing = tmp_path / "changed paths.json"
    listing.write_text(json.dumps(paths, ensure_ascii=False), encoding="utf-8")
    assert listing.stat().st_size > 256_000
    monkeypatch.setattr(rr.sys, "argv", [
        "run_regression.py", "changed", "--backend-only", "--list", "--changed-paths-file", str(listing),
    ])
    assert rr.main() == 0
    selected = capsys.readouterr().out.splitlines()
    assert selected[1:] == [target, "tests/backend/unit/system/contracts/test_document_contract.py"]

    listing.write_text(json.dumps([target, "backend/app/finance/"]), encoding="utf-8")
    assert rr.main() == 0
    selected = capsys.readouterr().out
    assert "结构性变更降级全量" not in selected
    assert target in selected


def test_changed_paths_file_rejects_bad_input_and_competing_sources(tmp_path, monkeypatch, capsys):
    listing = tmp_path / "changed paths.json"
    argv = ["run_regression.py", "changed", "--backend-only", "--list", "--changed-paths-file", str(listing)]
    for invalid in ("[]", "[123]", '[""]', '["../outside.py"]', '["/absolute.py"]', "not json"):
        listing.write_text(invalid, encoding="utf-8")
        monkeypatch.setattr(rr.sys, "argv", argv)
        with pytest.raises(SystemExit) as exc:
            rr.main()
        assert exc.value.code == 2
        assert "无法读取 --changed-paths-file" in capsys.readouterr().err

    listing.write_text('["VERSION"]', encoding="utf-8")
    monkeypatch.setattr(rr.sys, "argv", [*argv, "--changed-paths", "VERSION"])
    with pytest.raises(SystemExit) as exc:
        rr.main()
    assert exc.value.code == 2
    assert "not allowed with argument" in capsys.readouterr().err


def test_shared_fixture_changes_use_structural_selection():
    assert rr.is_structural_change(["tests/backend/integration/shared/deposit_test_data.py"])
    assert rr.is_structural_change(["tests/backend/integration/business/orders/order_flow_test_data.py"])
    assert not rr.is_structural_change(["tests/backend/integration/shared/test_openai_network_transport.py"])


def test_changed_backend_test_keeps_shared_guards_in_ci(monkeypatch, capsys):
    monkeypatch.setenv("CI", "true")
    target = "tests/backend/integration/finance/shared/test_finance_api.py"
    selected = _list_changed_tests(monkeypatch, capsys, [target])
    assert [path for path in selected if path.startswith("tests/backend/")] == [target]
    shared = _list_changed_tests(monkeypatch, capsys, [target, "tests/backend/conftest.py"])
    assert set(rr.all_paths()).issubset(shared)


def test_changed_backend_source_and_other_domain_test_keep_both_scopes(monkeypatch, capsys):
    target = "tests/backend/integration/finance/shared/test_finance_api.py"
    selected = _list_changed_tests(monkeypatch, capsys, ["backend/app/business/orders/creation/create.py", target])
    assert set(rr.GROUPS["smoke"]).issubset(selected)
    assert "tests/backend/unit/system/testing/test_group_coverage.py" not in selected
    assert "tests/backend/integration/business/orders/test_orders.py" in selected
    assert target in selected
    # 资金并发测试直接调用 create_order，其他无关资金用例仍不扩组。
    assert "tests/backend/integration/finance/shared/test_cashflow_write_concurrency.py" in selected
    assert "tests/backend/integration/finance/studio_import/test_studio_import.py" not in selected


@pytest.mark.parametrize("path", [
    "tests/frontend/module/finance/FinancePage.test.tsx",
    "tests/e2e/finance/transfer-and-installment.spec.ts",
    "tests/fixtures/finance/financePageSetup.tsx",
])
def test_changed_frontend_test_does_not_expand_backend_business_groups(monkeypatch, capsys, path):
    selected = _list_changed_tests(monkeypatch, capsys, [path])
    assert not any(item.startswith("tests/backend/") for item in selected)
    assert "跳过后端" in selected[0]


def test_profit_allocation_changes_select_rules_and_cashflow_regressions():
    for module in ("rules/matching", "writes/person", "write"):
        groups = rr.groups_for_changes([f"backend/app/business/profit_allocation/{module}.py"])
        selected = {Path(path).name for group in groups for path in rr.GROUPS[group]}
        assert {"test_profit_allocation.py", "test_profit_allocation_rule_report.py",
                "test_profit_cashflow_basis.py"} <= selected, module


def test_artwork_listing_changes_select_artwork_and_keep_unknown_full():
    for name in ("listing_images", "listing_text", "listing_sections"):
        paths = [f"backend/app/workbench/artwork/listing/{name}.py"]
        groups = rr.groups_for_changes(paths)
        assert any("tests/backend/integration/workbench/artwork/test_artwork.py" in rr.GROUPS[g] for g in groups)
        assert not rr.is_structural_change(paths)
    assert rr.is_structural_change(["backend/app/workbench/artwork/listing/unknown.py"])
    assert rr.is_structural_change(["backend/app/workbench/artwork/executor_router.py"])


def test_finder_changes_select_model_configuration_and_search_regressions():
    for name in ("model_client", "requirements", "service"):
        groups = rr.groups_for_changes([f"backend/app/workbench/ai_finder/{name}.py"])
        selected = {Path(path).name for group in groups for path in rr.GROUPS[group]}
        assert {"test_ai_configuration.py", "test_ai_finder_evaluation.py",
                "test_ai_finder_glossary.py"} <= selected


@pytest.mark.parametrize("path", [
    "backend/app/business/orders/editing/dates/shift.py",
    "backend/app/business/orders/event_processing/delivery.py",
    "backend/app/business/orders/creation/initial_costs.py",
    "backend/app/business/orders/actions/stock_sale.py",
    "backend/app/business/orders/event_processing/events.py",
    "backend/app/business/orders/event_processing/events_validation.py",
    "backend/app/business/orders/event_processing/events_funding.py",
    "backend/app/business/orders/event_processing/events_form.py",
    "backend/app/business/orders/importing/writes/cashflows.py",
    "backend/app/business/orders/editing/cashflows.py",
    "backend/app/business/orders/editing/amounts/linked.py",
    "backend/app/business/shared/cancellation/cancellation_model.py",
])
def test_order_financial_changes_select_order_and_funds_regressions(path):
    assert {"orders", "finance"}.issubset(rr.groups_for_changes([path]))


@pytest.mark.parametrize("path", [
    "backend/app/business/orders/editing/system_offsale_time.py",
    "backend/app/business/orders/editing/editor.py",
    "backend/app/business/orders/editing/event_writes.py",
    "backend/app/business/orders/actions/inventory_offsale.py",
    "backend/app/business/orders/editing/mutations.py",
    "backend/app/business/shared/cancellation/consignment_return_validation.py",
    "backend/app/business/orders/editing/events.py",
    "backend/app/business/orders/editing/orders.py",
    "backend/app/business/orders/editing/system_offsale_metadata.py",
    "backend/app/finance/order_details/order_cashflow_edit.py",
    "backend/app/finance/deposits/writes.py",
    "backend/app/finance/rebates/rebates.py",
    "backend/app/finance/rebates/rebate_access.py",
])
def test_offsale_and_funds_changes_select_orders_finance_and_reporting(path):
    """下架及资金写入变更均联动订单、资金和报表。"""
    assert {"orders", "finance", "reporting"}.issubset(rr.groups_for_changes([path]))


def test_funds_regressions_include_cross_domain_import_and_installment_flows():
    assert {
        "tests/backend/integration/business/orders/importing/test_order_import.py",
        "tests/backend/integration/business/installments/test_installments_finance_integration.py",
    }.issubset(rr.GROUPS["finance"])


def test_studio_summary_changes_select_finance_and_reporting_regressions():
    for module in ("studio", "studio_reporting", "studio_scope", "studio_comparison"):
        path = f"backend/app/finance/cashflow/reads/{module}.py"
        assert {"finance", "reporting"}.issubset(rr.groups_for_changes([path])), path


@pytest.mark.parametrize("path", [
    "backend/app/business/inventory_ledger/inventory_ledger_export.py",
    "backend/app/business/inventory_ledger/inventory_ledger_router.py",
    "backend/app/business/inventory/exporting/export_rows.py",
    "backend/app/business/inventory/router_output.py",
    "backend/app/business/shared/order_detail/view/derived.py",
    "backend/app/business/shared/order_detail/view/finance_rows.py",
    "backend/app/business/shared/order_detail/view/formatting.py",
    "backend/app/business/shared/order_detail/view/events.py",
    "backend/app/business/shared/order_detail/view/extras.py",
    "backend/app/business/shared/order_detail/view/execution.py",
    "backend/app/business/shared/order_detail/view/execution_export.py",
    "backend/app/business/shared/order_detail/view/lifecycle.py",
])
def test_inventory_export_changes_select_export_regressions(path):
    assert "platform" in rr.groups_for_changes([path])
    if path.startswith("backend/app/business/inventory_ledger/"):
        assert "accounts" in rr.groups_for_changes([path])


def test_recovered_sale_selects_both_order_and_installment_tests():
    groups = rr.groups_for_changes(["backend/app/business/shared/recovered_sale.py"])
    assert {"orders", "installments"}.issubset(groups)


def test_runtime_check_detects_missing_and_stale_locked_dependencies(tmp_path):
    from scripts.setup_test_environment import runtime_mismatches

    lock = tmp_path / "requirements.lock.txt"
    lock.write_text("redis==5.2.1\nsqlalchemy==2.1.9\n", encoding="utf-8")
    target = tmp_path / "runtime"
    target.mkdir()
    dist = target / "redis-5.2.0.dist-info"
    dist.mkdir()
    (dist / "METADATA").write_text("Name: redis\nVersion: 5.2.0\n", encoding="utf-8")
    assert runtime_mismatches(lock, target) == ["redis: 5.2.0 != 5.2.1", "sqlalchemy: 未安装 != 2.1.9"]
    (dist / "METADATA").write_text("Name: redis\nVersion: 5.2.1\n", encoding="utf-8")
    dist2 = target / "sqlalchemy-2.1.9.dist-info"
    dist2.mkdir()
    (dist2 / "METADATA").write_text("Name: SQLAlchemy\nVersion: 2.1.9\n", encoding="utf-8")
    assert runtime_mismatches(lock, target) == []
    dev = tmp_path / "requirements-dev.lock.txt"
    dev.write_text("pytest==9.1.1\npytest-xdist==3.8.0\nhttpcore==1.0.9\n", encoding="utf-8")
    assert len(runtime_mismatches(dev, target)) == 3
    for name, version in (("pytest", "9.1.1"), ("pytest-xdist", "3.8.0"), ("httpcore", "1.0.9")):
        package = target / f"{name}-{version}.dist-info"
        package.mkdir()
        (package / "METADATA").write_text(f"Name: {name}\nVersion: {version}\n", encoding="utf-8")
    assert runtime_mismatches(dev, target) == []
    (target / "httpcore-1.0.9.dist-info" / "METADATA").write_text("Name: httpcore\nVersion: 1.0.8\n", encoding="utf-8")
    assert runtime_mismatches(dev, target) == ["httpcore: 1.0.8 != 1.0.9"]


def test_failed_runtime_install_keeps_existing_dependencies(monkeypatch, tmp_path):
    import subprocess
    from scripts import setup_test_environment as setup

    runtime = tmp_path / "runtime"
    runtime.mkdir()
    (runtime / "existing").write_text("keep", encoding="utf-8")
    python = tmp_path / "python3"
    python.touch()
    monkeypatch.setattr(setup, "RUNTIME", runtime)
    monkeypatch.setattr(setup, "PYTHON", python)
    monkeypatch.setattr(setup, "runtime_mismatches", lambda _lock, _runtime: ["not ready"])
    def fail(command, **_kwargs):
        if "venv" in command:
            return
        assert "installer" in command[0]
        assert "--ignore-installed" in command
        raise subprocess.CalledProcessError(1, "pip")
    monkeypatch.setattr(setup.subprocess, "run", fail)
    with pytest.raises(subprocess.CalledProcessError):
        setup.prepare_runtime()
    assert (runtime / "existing").read_text(encoding="utf-8") == "keep"


def test_setup_rejects_redis_with_nonlocal_port(monkeypatch):
    import json
    from types import SimpleNamespace
    from scripts import setup_test_environment as setup

    calls = []
    container = [{"HostConfig": {"PortBindings": {"6379/tcp": [{"HostIp": "0.0.0.0", "HostPort": "6389"}]}},
                  "Config": {"Image": "redis:7-alpine"}, "State": {"Running": True}}]
    def fake_run(command, **_kwargs):
        calls.append(command)
        return SimpleNamespace(returncode=0, stdout=json.dumps(container))
    monkeypatch.setattr(setup.subprocess, "run", fake_run)
    with pytest.raises(RuntimeError, match="不是预期的独立本机 Redis"):
        setup.ensure_redis()
    assert len(calls) == 1


def _disk_names() -> set[str]:
    """磁盘上实际存在的测试文件名。"""
    paths = sorted(BE_TESTS.rglob("test_*.py"))
    assert paths, "rglob 扫不到任何测试文件：扫描根写错了（空集合会让下面的断言恒真）"
    return {path.name for path in paths}


def _grouped_names() -> dict[str, list[str]]:
    """文件名 -> 所属分组列表。"""
    names: dict[str, list[str]] = {}
    for group, items in rr.GROUPS.items():
        for item in items:
            names.setdefault(Path(item).name, []).append(group)
    return names


def _all_group_items() -> list[str]:
    """所有分组里的路径条目（含重复）。"""
    return [item for items in rr.GROUPS.values() for item in items]


def test_every_test_file_is_grouped() -> None:
    """磁盘上的每个测试文件都必须出现在至少一个分组里。"""
    grouped = set(_grouped_names())
    orphans = sorted(_disk_names() - grouped)
    assert not orphans, (
        "以下测试文件不在 run_regression.GROUPS 的任何组内，永远不会被执行：\n"
        + "\n".join(f"  - {name}" for name in orphans)
        + "\n请把它加入对应域组（orders / finance / accounts / installments 等）。"
    )


def test_groups_have_no_dead_entries() -> None:
    """分组里的每个路径都必须指向真实存在的文件。"""
    dead = sorted({item for item in _all_group_items() if not (REPO / item).exists()})
    assert not dead, "GROUPS 指向了不存在的文件（重命名或删除后未同步白名单）：\n" + "\n".join(
        f"  - {item}" for item in dead
    )


def test_group_paths_use_tests_backend_prefix() -> None:
    """分组路径必须统一使用 tests/backend/ 前缀。"""
    bad = sorted({item for item in _all_group_items() if not item.startswith(EXPECTED_PREFIX)})
    assert not bad, "GROUPS 路径必须以 " + EXPECTED_PREFIX + " 开头：\n" + "\n".join(
        f"  - {item}" for item in bad
    )


def test_no_duplicate_paths_within_a_group() -> None:
    """同一组内不允许重复登记同一路径。"""
    dupes = {
        group: sorted({item for item in items if items.count(item) > 1})
        for group, items in rr.GROUPS.items()
        if len(items) != len(set(items))
    }
    assert not dupes, f"同一组内出现重复路径：{dupes}"


def test_all_paths_cover_every_group() -> None:
    """all / ci 的取值必须覆盖所有已登记路径。"""
    covered = set(rr.all_paths())
    missing = sorted(set(_all_group_items()) - covered)
    assert not missing, "all / ci 未覆盖以下已登记路径：\n" + "\n".join(
        f"  - {item}" for item in missing
    )


def test_e2e_shards_cover_every_spec_once_and_balance_slow_files():
    import importlib.util
    spec = importlib.util.spec_from_file_location('e2e_parallel', REPO / 'scripts/ops/test-e2e-parallel.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    files = ['a.spec.ts', 'b.spec.ts', 'c.spec.ts', 'new.spec.ts']
    weights = {'a.spec.ts': 100, 'b.spec.ts': 80, 'c.spec.ts': 20}
    shards = module.balance_specs(files, weights, default_seconds=10)
    assert sorted(path for shard in shards for path in shard) == sorted(files)
    assert len(set(shards[0]) & set(shards[1])) == 0
    assert sorted(sum(weights.get(path, 10) for path in shard) for shard in shards) == [100, 110]
    assert module.balance_specs(list(reversed(files)), weights, default_seconds=10) == shards
    three = module.balance_specs(files, weights, default_seconds=10, count=3)
    assert len(three) == 3
    assert sorted(path for shard in three for path in shard) == sorted(files)
    assert all(three)
    four = module.balance_specs(files, weights, count=4)
    assert len(four) == 4 and all(four)
    assert sorted(path for shard in four for path in shard) == sorted(files)
    with pytest.raises(ValueError):
        module.balance_specs(files, weights, count=5)


def test_xdist_scheduler_splits_only_isolated_deploy_contracts(request, monkeypatch):
    plugin = request.config.pluginmanager.get_plugin(str((REPO / 'tests/backend/conftest.py').resolve()))
    assert plugin is not None
    monkeypatch.setattr(request.config.option, 'dist', 'loadfile')
    monkeypatch.setattr(request.config.option, 'tx', ['popen', 'popen'])
    scheduler = plugin.pytest_xdist_make_scheduler(request.config, None)
    a = 'tests/backend/unit/system/release/test_deploy_migration_contract.py::test_example[first]'
    b = 'tests/backend/unit/system/release/test_deploy_migration_contract.py::test_example[second]'
    assert scheduler._split_scope(a) != scheduler._split_scope(b)
    backup = 'tests/backend/unit/system/release/test_release_backup_contract.py'
    assert scheduler._split_scope(backup + '::test_first') != scheduler._split_scope(backup + '::test_second')
    local = 'tests/backend/unit/system/release/test_release_local_contract.py'
    assert scheduler._split_scope(local + '::test_first') != scheduler._split_scope(local + '::test_second')
    for name in ('test_migration.py', 'test_migration_dictionary_forms.py', 'test_migration_finance_profit.py'):
        migration = 'tests/backend/integration/system/migrations/' + name
        assert scheduler._split_scope(migration + '::test_first') != scheduler._split_scope(migration + '::test_second')
    other = 'tests/backend/integration/business/orders/test_orders.py'
    assert scheduler._split_scope(other + '::test_first') == scheduler._split_scope(other + '::test_second') == other
    monkeypatch.setattr(request.config.option, 'dist', 'load')
    assert plugin.pytest_xdist_make_scheduler(request.config, None) is None


def test_e2e_default_shards_fit_cpu_and_explicit_override(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('e2e_parallel_defaults', REPO / 'scripts/ops/test-e2e-parallel.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.delenv('HEIJIN_E2E_SHARDS', raising=False)
    monkeypatch.setattr(module.os, 'cpu_count', lambda: 8)
    monkeypatch.setattr(module.os, 'getloadavg', lambda: (2, 2, 2))
    monkeypatch.setattr(module.sys, 'platform', 'darwin')
    monkeypatch.setattr(module.subprocess, 'check_output', lambda *_a, **_kw: 'AC Power 7%; charging')
    assert module.concurrent_shards(3) == 1
    monkeypatch.setattr(module.subprocess, 'check_output', lambda *_a, **_kw: 'AC Power 75%; charging')
    monkeypatch.setenv('HEIJIN_E2E_CONCURRENCY', '3')
    assert module.concurrent_shards(3) == 3
    monkeypatch.setattr(module.os, 'getloadavg', lambda: (10, 2, 2))
    assert module.concurrent_shards(3) == 2
    monkeypatch.setattr(module.os, 'getloadavg', lambda: (25, 2, 2))
    assert module.concurrent_shards(3) == 1
    for cpus, expected in [(None, 2), (2, 2), (4, 2), (6, 3), (8, 3), (12, 3), (32, 3)]:
        monkeypatch.setattr(module.os, 'cpu_count', lambda: cpus)
        assert module.shard_count(23) == expected
    monkeypatch.setenv('HEIJIN_E2E_SHARDS', '3')
    assert module.shard_count(23) == 3
    monkeypatch.setenv('HEIJIN_E2E_SHARDS', '9')
    with pytest.raises(ValueError, match='分片'):
        module.shard_count(23)


def test_e2e_weights_accept_only_complete_successful_report(tmp_path):
    import importlib.util
    import json
    spec = importlib.util.spec_from_file_location('e2e_parallel_weights', REPO / 'scripts/ops/test-e2e-parallel.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    report = tmp_path / 'report.json'
    paths = ['a.spec.ts', 'b.spec.ts']
    data = {'stats': {'expected': 2, 'unexpected': 0, 'flaky': 0}, 'suites': [
        {'file': path, 'specs': [{'tests': [{'results': [{'status': 'passed', 'duration': ms}]}]}]}
        for path, ms in zip(paths, [12000, 35000])
    ]}
    report.write_text(json.dumps(data))
    assert module.spec_weights(report, paths) == {'a.spec.ts': 12, 'b.spec.ts': 35}
    assert module.spec_weights(report, paths + ['new.spec.ts']) == module.SPEC_SECONDS
    data['stats']['unexpected'] = 1
    report.write_text(json.dumps(data))
    assert module.spec_weights(report, paths) == module.SPEC_SECONDS
    report.write_text('{broken')
    assert module.spec_weights(report, paths) == module.SPEC_SECONDS


def test_e2e_cancel_requests_graceful_browser_cleanup():
    import importlib.util
    spec = importlib.util.spec_from_file_location('e2e_parallel_cancel', REPO / 'scripts/ops/test-e2e-parallel.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    events = []
    class Shard:
        def poll(self):
            return None
        def send_signal(self, sig):
            events.append(('signal', sig))
        def wait(self, timeout=None):
            events.append(('wait', timeout))
            return 0
    module.stop_shards([Shard(), Shard()])
    assert events[:2] == [('signal', module.signal.SIGINT)] * 2
    assert all(timeout is not None and 0 < timeout <= 30 for op, timeout in events[2:] if op == 'wait')


def test_daily_browser_risk_and_mock_partition(monkeypatch):
    """按发布规则选择浏览器用例，权限与未知范围全量，纯 Mock 不启动数据库。"""
    import runpy

    module = runpy.run_path(str(REPO / "scripts/ops/test_e2e_changed.py"))
    planner = module["plan_for_worktree"]
    scope = ["frontend/src/workbench/WorkbenchPage.tsx"]

    def git(*args):
        if args[0] == "rev-parse":
            return "a" * 40
        return "\0".join(scope) + "\0" if args[0] == "diff" else ""

    monkeypatch.setitem(planner.__globals__, "git", git)
    plan = planner("HEAD")
    assert plan["severity"] == "P1" and plan["e2e_core"]
    with monkeypatch.context() as patch:
        selected = dict(plan, severity="P0")
        patch.setattr(runpy, "run_path", lambda *_: {"classify_test_paths": lambda *a, **kw: selected})
        assert planner("HEAD") == selected
    scope[:] = ["backend/app/settings/auth/session.py"]
    assert planner("HEAD")["mode"] == "full"
    scope[:] = ["unknown-deleted.ts"]
    assert planner("HEAD")["severity"] == "P0"
    scope[:] = ["tests/frontend/unit/business/orders/orderpage-helpers.test.ts"]
    assert planner("HEAD")["severity"] == "P2"
    assert module["commands"](planner("HEAD")) == []
    scope[:] = ["docs/数据字典.md"]
    assert planner("HEAD")["severity"] == "P3"
    assert module["commands"](planner("HEAD")) == []
    specs = [{"tags": ["mock-ui"]}]
    monkeypatch.setattr(subprocess, "check_output", lambda *a, **k: json.dumps({"suites": [{"specs": specs}]}))
    assert [job[2] for job in module["commands"](plan)] == ["test:e2e:mock"]
    specs.append({"tags": ["core"]})
    mock, real = module["commands"](plan)
    assert mock[2] == "test:e2e:mock" and real[2] == "test:e2e:full"
    assert mock[-3:-1] == real[-2:] == ["--grep", plan["e2e_grep"]]
    assert "--grep-invert" in real and "--grep-invert" not in mock


def test_changed_reconciliation_links_mirrored_tests_features_and_flows(monkeypatch, capsys):
    lines = _list_changed_tests(monkeypatch, capsys, ["backend/app/finance/reconciliation/queries.py"])
    assert "D03" in lines[0]
    assert set(rr.unique_paths(["smoke"])) <= set(lines[1:])
    names = {Path(path).name for path in lines[1:]}
    assert {"test_finance_reconciliation.py", "test_rebate_reconciliation_concurrency.py",
            "test_flow_sale.py"} <= names
    assert "test_studio_import.py" not in names
    assert "test_public_release_security.py" not in names

    from catalog import AssociationIndex
    index = AssociationIndex(REPO)
    source = 'backend/app/finance/cashflow/writes/create.py'
    ids = index.features_for([source])
    assert 'D02' in ids
    assert 'tests/e2e/finance/transfer-and-installment.spec.ts' in index.linked('e2e', ids)
    assert any(p.endswith('test_flow_sale.py') for p in index.linked('backend', ids))
    assert not index.features_for([source.replace('/writes/', '/writes_extra/')])
    assert not index.features_for(['tests/frontend/unit/not_registered.test.ts'])
    assert not index.linked('e2e', set())
    assert any(p.endswith('FinancePage.reconciliation.test.tsx') for p in
               index.mirrors(['frontend/src/finance/FinancePage.tsx']))
    assert not index.mirrors(['frontend/src/customers/FinancePage.tsx'])
    page = 'frontend/src/finance/FinancePage.tsx'
    targets = index.mirrors([page])
    assert index.mirror_dependencies([page, source], targets) == {test: {page} for test in targets}


def test_reverse_imports_follow_relative_imports_and_cycles(tmp_path):
    from change_impact import consumers

    files = {
        "backend/app/a/logic.py": "from . import router",
        "backend/app/a/router.py": "from .logic import run",
        "backend/app/b/service.py": "from ..a import router",
        "tests/backend/unit/test_api.py": "import app.b.service as service",
    }
    for name, code in files.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(code)
    assert consumers(tmp_path, [next(iter(files))], list(files)[-1:]) == set(files)


def test_selection_script_changes_reuse_business_tests_only_without_business_edits():
    import runpy

    coverage = runpy.run_path(str(REPO / "scripts/ops/release/impact_scope.py"))["backend_specialties"]
    paths = ["backend/run_regression.py", "tests/config/change_impact.py",
             "tests/backend/unit/system/testing/test_group_coverage.py"]
    plan = coverage(paths)
    assert plan and not plan["web"] and "tests/backend/unit/system/testing" in plan["tests"]
    assert coverage(paths + ["backend/app/finance/reconciliation/queries.py"]) is None


@pytest.mark.parametrize("source, expected", [
    ("backend/app/business/orders/event_processing/events.py",
     {"test_cashflow_write_concurrency.py", "test_reporting_consistency.py"}),
    ("backend/app/finance/cashflow/writes/create.py",
     {"test_cashflow_write_concurrency.py", "test_reporting_consistency.py", "test_cashflow_totals.py"}),
    ("backend/app/finance/payroll/reading.py", {"test_reporting_consistency.py"}),
    ("deploy/scripts/local/pull_recovery_points.py", {"test_backup_scripts.py"}),
    ("deploy/scripts/host/recovery-points/recovery_points.py", {"test_backup_scripts.py"}),
    ("backend/app/workbench/ai_finder/model_client.py", {"test_ai_finder_evaluation.py"}),
    ("tests/e2e/support/ui-runtime.ts", {"test_manifest_parity.py"}),
    ("frontend/src/unrelated.ts", set()),
])
def test_reliability_selection_adds_registered_cases_once(monkeypatch, capsys, source, expected):
    """跨域关联按影响补回，不扩大无关界面变更。"""
    selected = rr.reliability_tests([source, source])
    assert {Path(path).name for path in selected} == expected
    assert set(selected) <= set(rr.all_paths())
    result = _list_changed_tests(monkeypatch, capsys, [source])
    assert all(result.count(path) == 1 for path in selected)
