"""TESTING-06 磁盘测试文件集合、区域归属与分层归属必须与 tests/manifest.json 一致。

背景：本仓库搬过三次测试目录，每次都有一批东西「不报错地消失」——
``catalog.all_backend_test_files()`` 指向已死的 ``backend/tests/v1`` 让
``run_regression.py B`` 打印「无匹配文件」然后 exit 0；``gen_test_case_library.py``
只用 ``os.listdir`` 扫一层，文件一下沉就从用例库里整批消失；``record_frontend_results``
用 ``relative_to(frontend)`` 失败时 ``return None``，记录被静默丢弃。

共同点是**扫描范围写死在旧路径，而失败表现是「结果为空」而不是「报错」**。
空集合上的「磁盘 ⊆ 清单」类断言恒真，守卫看起来全绿。

按实际扫描的文件逐个核对分组和区域归属。
"""

from __future__ import annotations

import json
import csv
import subprocess
import sys
from pathlib import Path

import pytest

# 向上找 pytest.ini 定位仓库根，避免依赖固定目录层数。
def _repo_root() -> Path:
    here = Path(__file__).resolve()
    for candidate in (here, *here.parents):
        if (candidate / "pytest.ini").exists():
            return candidate
    raise RuntimeError("找不到仓库根（没有 pytest.ini）")


REPO = _repo_root()
BE_TESTS = REPO / "tests" / "backend"


@pytest.mark.parametrize(("body", "expected"), [
    ("def test_value(self):\n    self.assertEqual(actual, 3)\n", "断言 self.assertEqual(actual, 3)"),
    ("def test_bad(self):\n    with self.assertRaises(ValueError):\n        parse('bad')\n", "断言 self.assertRaises(ValueError)"),
    ("def test_text(self):\n    text = 'self.assertEqual(a, b)'\n", "未提取到直接断言（需复核辅助函数和失败条件）"),
])
def test_case_library_recognizes_unittest_assertions(body, expected):
    from scripts.gen_test_case_library import extract_criteria

    assert extract_criteria(None, body)[1] == expected


def test_delegated_assertions_are_flagged_for_review():
    """委托检查不能误报为只检查不抛异常。"""
    from scripts.gen_test_case_library import extract_criteria

    _, criteria = extract_criteria(None, "async () => { await verifyWriteCycle(dialog); }", frontend=True)
    assert criteria == "未提取到直接断言（需复核辅助函数和失败条件）"


MANIFEST_PATH = REPO / "tests" / "manifest.json"
BACKEND = REPO / "backend"
KINDS = ("unit", "integration")
GUARD_AREA = {
    "test_manifest_parity.py": "SYS12",
    "test_promise_declaration.py": "SYS12",
    "test_group_coverage.py": "SYS11",
    "test_db_channel.py": "SYS10",
}


def test_label_guard_rejects_new_untranslated_audit_codes(tmp_path):
    from scripts.checks.static_gates import STATIC_GATES

    assert "中文文案" in STATIC_GATES
    from scripts.checks.check_labels import missing_labels

    source = tmp_path / "writes.py"
    source.write_text(
        'CREATE = "EXAMPLE_CREATE"\n'
        'record_audit(db, action=CREATE if mode == "notify" else "EXAMPLE_EDIT", entity_type="example_record")\n'
        'create_cashflow(db, entry_source="EXAMPLE_SOURCE")', encoding="utf-8",
    )
    issues = " ".join(missing_labels(REPO, [source]))
    assert "EXAMPLE_CREATE" in issues and "example_record" in issues
    assert "EXAMPLE_EDIT" in issues and "notify" not in issues
    assert "后端审计对象 缺少中文名称 example_record" in issues
    assert "EXAMPLE_SOURCE" in issues
    assert not missing_labels(REPO)


def test_file_name_guard_rejects_vague_source_names(tmp_path):
    script = BACKEND / "scripts" / "checks" / "check_file_names.py"
    missing = subprocess.run([sys.executable, str(script), "--root", str(tmp_path)], capture_output=True, text=True)
    assert missing.returncode != 0
    assert "backend/app" in missing.stdout
    for directory in ("backend/app", "frontend/src", "frontend/H5", "tests/backend", "tests/frontend", "tests/e2e"):
        (tmp_path / directory).mkdir(parents=True, exist_ok=True)
    source = tmp_path / "frontend" / "src" / "finance"
    source.mkdir(parents=True)
    (source / "PayrollPanel.tsx").write_text("", encoding="utf-8")
    (source / "new_order.ts").write_text("", encoding="utf-8")
    for name in ("new.tsx", "temp.py", "final.css", "misc.ts"):
        (source / name).write_text("", encoding="utf-8")
    backend_source = tmp_path / "backend" / "app" / "finance"
    backend_source.mkdir(parents=True)
    (backend_source / "PayrollReport.py").write_text("", encoding="utf-8")
    script = BACKEND / "scripts" / "checks" / "check_file_names.py"
    result = subprocess.run([sys.executable, str(script), "--root", str(tmp_path)], capture_output=True, text=True)
    assert result.returncode == 1
    assert "backend/app/finance/PayrollReport.py" in result.stdout
    for name in ("new.tsx", "temp.py", "final.css", "misc.ts"):
        assert f"frontend/src/finance/{name}" in result.stdout
        (source / name).unlink()
    (backend_source / "PayrollReport.py").unlink()
    (backend_source / "payroll_report.py").write_text("", encoding="utf-8")
    result = subprocess.run([sys.executable, str(script), "--root", str(tmp_path)], capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr


def test_guard_checks_test_file_placement(tmp_path):
    from scripts.checks.check_file_names import SOURCE_DIRS, misplaced_tests

    for folder in SOURCE_DIRS:
        (tmp_path / folder).mkdir(parents=True)
    source = tmp_path / "frontend/src/settings/config_center/ConfigCenterPanel.tsx"
    test = tmp_path / "tests/frontend/module/settings/ConfigCenterPanel.deep.test.tsx"
    helper = tmp_path / "tests/backend/_order_flow_test_data.py"
    for path in (source, test, helper):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.touch()
    assert set(misplaced_tests(tmp_path)) == {test.relative_to(tmp_path), helper.relative_to(tmp_path)}
    (test.parent / "config_center").mkdir()
    test.rename(test.parent / "config_center" / test.name)
    shared = tmp_path / "tests/backend/integration/shared"
    shared.mkdir(parents=True)
    helper.rename(shared / helper.name)
    (tmp_path / "tests/backend/_repo.py").touch()
    assert not misplaced_tests(tmp_path)




def test_import_contracts_cover_all_application_packages():
    """分层门禁只遍历普通 Python 包，不能漏掉无包入口的业务子目录。"""
    app = BACKEND / "app"
    packages = {parent for source in app.rglob("*.py") for parent in source.parents
                if parent == app or app in parent.parents}
    assert packages
    assert not sorted(str(p.relative_to(app)) for p in packages if not (p / "__init__.py").is_file())


def test_application_import_graph_is_acyclic():
    """后端应用的文件、业务域及各级功能包不得形成循环依赖。"""
    from scripts.checks import check_no_cycles

    assert check_no_cycles.main() == 0


def test_import_cycle_guard_detects_absolute_relative_and_package_imports(tmp_path, monkeypatch, capsys):
    """包入口、相对导入和绝对导入构成的环即使改为函数内导入也必须阻断。"""
    from scripts.checks import check_no_cycles

    app = tmp_path / "app"
    package = app / "orders"
    package.mkdir(parents=True)
    monkeypatch.setattr(check_no_cycles, "APP", app)
    (app / "__init__.py").write_text("")
    (package / "__init__.py").write_text("from . import create\n")
    (package / "create.py").write_text("from .. import rules\n")
    rules = app / "rules.py"
    rules.write_text("import app.orders\n")
    assert check_no_cycles.main() == 1
    failure = capsys.readouterr().out
    for path in ("orders/__init__.py", "orders/create.py", "rules.py"):
        assert path in failure
    rules.write_text("def deferred():\n    import app.orders\n")
    assert check_no_cycles.main() == 1
    rules.write_text("def deferred():\n    import datetime\n")
    assert check_no_cycles.main() == 0


def test_import_cycle_guard_blocks_cross_domain_feedback_without_file_cycle(tmp_path, monkeypatch, capsys):
    """报表只读、通知写入分别在不同文件也不能形成跨业务域回路。"""
    from scripts.checks import check_no_cycles

    app = tmp_path / "app"
    app.mkdir()
    (app / "__init__.py").write_text("")
    monkeypatch.setattr(check_no_cycles, "APP", app)
    for domain in ("business", "workbench", "operations"):
        directory = app / domain
        directory.mkdir()
        (directory / "__init__.py").write_text("")
        (directory / "facts.py").write_text("value = 1\n")
    (app / "operations/report.py").write_text("from app.business.facts import value\n")
    (app / "workbench/panel.py").write_text("from ..operations import facts\n")
    assert check_no_cycles.main() == 0
    (app / "business/save.py").write_text("def send():\n    from app.workbench.facts import value\n")
    assert check_no_cycles.main() == 1
    output = capsys.readouterr().out
    for domain in ("business", "workbench", "operations"):
        assert domain in output


@pytest.mark.parametrize("parent", ["business", "business/orders"])
def test_import_cycle_guard_blocks_feedback_between_features(tmp_path, monkeypatch, capsys, parent):
    """同域功能及其内部子包即使文件不成环，跨包双向引用也应报错。"""
    from scripts.checks import check_no_cycles

    app = tmp_path / "app"
    root = app / parent
    root.mkdir(parents=True)
    monkeypatch.setattr(check_no_cycles, "APP", app)
    for directory in {app, app / "business", root}:
        (directory / "__init__.py").write_text("")
    for name in ("creation", "events"):
        feature = root / name
        feature.mkdir()
        (feature / "__init__.py").write_text("")
        (feature / "rules.py").write_text("value = 1\n")
    (root / "creation/create.py").write_text("from ..events.rules import value\n")
    assert check_no_cycles.main() == 0
    (root / "events/router.py").write_text("from ..creation.rules import value\n")
    assert check_no_cycles.main() == 1
    output = capsys.readouterr().out
    assert f"{parent}/creation" in output and f"{parent}/events" in output


def test_import_cycle_guard_rejects_incomplete_scans(tmp_path, monkeypatch):
    """缺少根目录、解析失败、内部路径失效或同名模块遮挡均要拦截。"""
    from scripts.checks import check_no_cycles

    monkeypatch.setattr(check_no_cycles, "APP", tmp_path / "app")
    assert check_no_cycles.main() == 1
    check_no_cycles.APP.mkdir()
    (check_no_cycles.APP / "__init__.py").write_text("")
    (check_no_cycles.APP / "main.py").write_text("import app\n")
    broken = check_no_cycles.APP / "broken.py"
    broken.write_text("from . import\n")
    assert check_no_cycles.main() == 1
    broken.write_text("from app.retired import something\n")
    assert check_no_cycles.main() == 1
    broken.write_text("import app.main\n")
    assert check_no_cycles.main() == 0
    broken.with_suffix("").mkdir()
    (broken.with_suffix("") / "__init__.py").write_text("")
    assert check_no_cycles.main() == 1


def test_feature_catalog_columns_and_risk_are_aligned():
    path = REPO / "docs" / "testing" / "测试元数据台账.csv"
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        reader.fieldnames = [name.lstrip("\ufeff") for name in reader.fieldnames or []]
        features = [row for row in reader if row["记录类型"] == "FEATURE"]
    assert features
    for row in features:
        assert row["代码域/路由"] and row["说明"], row["功能编号"]
        assert row["风险等级"] in {"高", "中", "低"}, row["功能编号"]
        assert not row.get(None), row["功能编号"]
        assert row["关联旧编号(BIZ)"] not in {"高", "中", "低"}, row["功能编号"]


def test_backend_result_does_not_claim_missing_log(tmp_path, monkeypatch, request):
    recorder = next(
        plugin for plugin in request.config.pluginmanager.get_plugins()
        if getattr(plugin, "__file__", None) == str(BE_TESTS / "conftest.py")
    )

    result = tmp_path / "results.jsonl"
    monkeypatch.setattr(recorder, "_RESULTS_JSONL", result)
    monkeypatch.setattr(recorder, "_RUN_STATE", {
        "run_id": "sample", "rows": {"tests/example.py::test_one": {"status": "PASS"}},
        "case_index": {},
    })
    recorder.pytest_sessionfinish(None, 0)
    record = json.loads(result.read_text(encoding="utf-8"))
    assert record["status"] == "PASS"
    assert record["evidence"] == ""
    recorder._RUN_STATE["rows"] = {}
    report = pytest.TestReport("tests/example.py::test_one", ("tests/example.py", 0, "test_one"), {}, "passed", None, "call", duration=0.5)
    recorder.pytest_runtest_logreport(report)
    assert recorder._RUN_STATE["rows"][report.nodeid]["status"] == "PASS"


def test_report_archive_preserves_same_date_files(tmp_path, monkeypatch):
    """旧归档保留原样，同日期待归档的两份报告按批次放在一起。"""
    from scripts import make_test_report as generator

    current = tmp_path / "testing"
    archive = tmp_path / "archive" / "test-reports" / "local"
    current.mkdir()
    archive.mkdir(parents=True)
    monkeypatch.setattr(generator, "REPORT_DIR", str(current))
    monkeypatch.setattr(generator, "REPORT_ARCHIVE", str(archive))
    (archive / "测试报告_20261101（历史留存）.md").write_text("原归档")
    (current / "测试报告_20261101.md").write_text("补充报告")
    (current / "测试报告_20261101.json").write_text('{"batch": "replacement"}')
    (current / "测试报告_20261102.md").write_text("普通归档报告")
    (current / "测试报告_20261102.json").write_text('{"batch": "ordinary"}')
    (current / "测试报告_20261103.md").write_text("当日报告")

    generator.archive_stale_reports("20261103")

    assert (archive / "测试报告_20261101（历史留存）.md").read_text() == "原归档"
    batches = list(archive.glob("20261101-*"))
    assert len(batches) == 1
    batch = batches[0]
    assert (batch / "测试报告_20261101（历史留存）.md").read_text() == "补充报告"
    assert (batch / "测试报告_20261101（历史留存）.json").read_text() == '{"batch": "replacement"}'
    assert (archive / "测试报告_20261102（历史留存）.md").read_text() == "普通归档报告"
    assert (archive / "测试报告_20261102（历史留存）.json").read_text() == '{"batch": "ordinary"}'
    assert sorted(path.name for path in current.iterdir()) == ["测试报告_20261103.md"]


def test_report_shows_reason_when_skipped_variant_precedes_pass(tmp_path, monkeypatch):
    from scripts import make_test_report as generator

    monkeypatch.setattr(generator, "REPORT_DIR", str(tmp_path))
    monkeypatch.setattr(generator, "REPORT_ARCHIVE", str(tmp_path / "archive"))
    monkeypatch.setattr(generator, "load_cases", lambda: {
        "E2E-001": {"测试编号": "E2E-001", "所属模块": "客户", "测试层级": "E2E"},
    })
    monkeypatch.setattr(generator, "load_results", lambda: [
        {"run_id": "same", "case_no": "E2E-001", "status": "SKIP", "reason": "需要 Mac 图形会话"},
        {"run_id": "same", "case_no": "E2E-001", "status": "PASS"},
    ])
    monkeypatch.setattr(generator, "load_node_index", dict)
    report = tmp_path / "report.md"
    monkeypatch.setattr(generator, "report_paths", lambda _stamp: (str(report), str(tmp_path / "report.json")))

    generator.main()

    assert "E2E-001：需要 Mac 图形会话" in report.read_text(encoding="utf-8")


def test_shared_workflow_preserves_scenarios_and_public_assertions(tmp_path):
    """复用流程仅定义一次，场景保留编号、最高等级和公共断言。"""
    from scripts import _case_logic as logic
    from scripts import gen_test_case_library as generator

    source = 'async function verifyRole(page, role) { expect(role).toBeTruthy(); }'
    scenarios = {}
    for n, role, priority in [(2, "ADMIN", "P1"), (1, "VIEWER", "P0")]:
        callback = f', async (page) => verifyRole(page, "{role}")'
        helper, body = logic.workflow_body(source, callback, generator._skip_balanced)
        no = f"E2E-SYS01-{n:03d}"
        row = {field: "" for field in logic.SCENARIO_FIELDS}
        row.update(测试编号=no, 测试名称=role, 优先级=priority, 测试函数标识=role,
                   自动化测试文件及函数="tests/e2e/settings/auth/example.spec.ts")
        logic.assign_workflow(row, helper, body, generator._criteria_from_expect)
        scenarios[no] = row
    mapping = logic.build_mapping(scenarios.values())
    logic.write_mapping(tmp_path, mapping)
    cases, members = logic.definitions(scenarios, logic.read_mapping(tmp_path))
    assert list(cases) == ["E2E-SYS01-001"]
    assert cases["E2E-SYS01-001"]["优先级"] == "P0"
    assert "expect(role).toBeTruthy()" in cases["E2E-SYS01-001"]["合格标准"]
    assert set(members["E2E-SYS01-001"]) == set(scenarios)
    callback = ', async (page) => { await verifyRole(page, "ADMIN"); expect(page).toBeTruthy(); }'
    assert logic.workflow_body(source, callback, generator._skip_balanced) == ("", "")


def test_shared_report_counts_attempts_once_and_preserves_missing_scenarios():
    """跨流程关联不重复累计重试，未覆盖、跳过和失败场景不能被通过结果覆盖。"""
    from scripts.make_test_report import aggregate_results

    scenarios = dict.fromkeys(["a", "b", "c", "d"])
    members = {"a": ["a", "b"], "b": ["b", "c"], "d": ["b", "d"]}
    results = [
        {"run_id": "first", "case_no": "a", "status": "FAIL"},
        {"run_id": "last", "case_no": "a", "status": "PASS", "executions": 2, "select_checks": 4},
        {"run_id": "last", "case_no": "b", "status": "PASS", "executions": 1},
        {"run_id": "last", "case_no": "c", "status": "SKIP", "executions": 0},
    ]
    latest, _, _, counts = aggregate_results(scenarios, members, results, {})
    assert latest["a"]["status"] == "PASS"
    assert latest["b"]["status"] == "SKIP"
    assert "d" not in latest
    assert (counts["executions"], counts["legacy_records"], counts["select_checks"]) == (3, 1, 4)
    assert counts["scenarios_total"] == 4
    results.append({"run_id": "last", "case_no": "b", "status": "FAIL", "executions": 1})
    latest, _, _, counts = aggregate_results(scenarios, members, results, {})
    assert all(latest[i]["status"] == "FAIL" for i in members)
    assert counts["executions"] == 4


def test_failed_report_generation_leaves_previous_report(tmp_path, monkeypatch):
    """新报告 JSON 写入失败时，上一次报告仍可从现行路径读取。"""
    from scripts import make_test_report as generator

    archive = tmp_path / "archive"
    monkeypatch.setattr(generator, "REPORT_DIR", str(tmp_path))
    monkeypatch.setattr(generator, "REPORT_ARCHIVE", str(archive))
    monkeypatch.setattr(generator, "load_cases", dict)
    monkeypatch.setattr(generator, "load_results", list)
    monkeypatch.setattr(generator, "load_node_index", dict)
    old_md = tmp_path / "测试报告_20000101.md"
    old_json = tmp_path / "测试报告_20000101.json"
    old_md.write_text("上一次报告")
    old_json.write_text('{"batch": "last"}')
    new_md = tmp_path / "最新报告.md"
    new_json = tmp_path / "最新报告.json"
    new_json.mkdir()
    monkeypatch.setattr(generator, "report_paths", lambda _stamp: (str(new_md), str(new_json)))

    with pytest.raises(OSError):
        generator.main()

    assert old_md.is_file()
    assert old_json.is_file()
    assert old_md.read_text() == "上一次报告"
    assert old_json.read_text() == '{"batch": "last"}'
    assert not archive.exists()


def test_case_number_map_uses_published_numbers_when_cache_conflicts(tmp_path, monkeypatch):
    from scripts import gen_test_case_library as generator

    csv_path = tmp_path / "cases.csv"
    cache_path = tmp_path / "map.json"
    csv_path.write_text("\ufeff\ufeff测试编号,功能编号,测试层级,自动化测试文件及函数,测试函数标识\nIT-B01-003,B01,IT,tests/a.test.ts,case a\n", encoding="utf-8")
    cache_path.write_text(json.dumps({"IT|B01|a.test.ts|case a": 8, "IT|B01|old.test.ts|old": 3, "IT|B01|b.test.ts|case b": 9}), encoding="utf-8")
    monkeypatch.setattr(generator, "OUT_CSV", str(csv_path))
    monkeypatch.setattr(generator, "CASE_MAP", str(cache_path))

    numbers = generator._load_number_map()
    assert numbers["IT|B01|a.test.ts|case a"] == 3
    assert "IT|B01|old.test.ts|old" not in numbers
    assert numbers["IT|B01|b.test.ts|case b"] == 9


def test_case_library_rejects_silent_reclassification(tmp_path, monkeypatch):
    from scripts import gen_test_case_library as generator

    csv_path = tmp_path / "cases.csv"
    csv_path.write_text("测试编号,功能编号,测试层级,自动化测试文件及函数,测试函数标识\nIT-B01-003,B01,IT,tests/a.test.ts,case a\n", encoding="utf-8")
    monkeypatch.setattr(generator, "OUT_CSV", str(csv_path))
    case = {"自动化测试文件及函数": "tests/a.test.ts", "测试函数标识": "case a", "测试层级": "IT", "功能编号": "B02"}
    with pytest.raises(ValueError, match="分类发生变化"):
        generator._check_published_classifications([case])
    migrations = tmp_path / "migrations.json"
    migrations.write_text(json.dumps([{"nodeid": "tests/a.test.ts::case a", "old_id": "IT-B01-003", "new_id": "IT-B02-004"}]), encoding="utf-8")
    monkeypatch.setattr(generator, "CASE_MIGRATIONS", str(migrations))
    assert generator._check_published_classifications([case]) == {"tests/a.test.ts::case a": "IT-B02-004"}


def test_case_priority_follows_failure_impact_across_layers():
    from scripts.gen_test_case_library import case_priority, checks_access_denial, checks_critical_result, uses_default_priority

    assert uses_default_priority("IT-X-007", "未归类场景", "scenario")
    assert not uses_default_priority("IT-X-007", "重试后恢复", "scenario")

    for title, expected in (
        ("客户列表关键词搜索", "P2"),
        ("押金退还", "P1"),
        ("押金和对账末页减少时回到有效页", "P2"),
        ("金额与笔数都取服务端，不与当页相加", "P0"),
        ("test_summary_paginates_items_without_changing_totals", "P0"),
        ("test_pending_payment_reserves_capacity_until_cancelled", "P0"),
        ("奖金登记失败后重试沿用同一请求键", "P0"),
        ("test_ten_users_sell_one_stock_only_once", "P0"),
        ("test_sale_and_inventory_offsale_compete_on_same_order", "P0"),
        ("知识库保存重试复用请求键", "P1"),
        ("test_partial_waiver_retry_does_not_reduce_receivable_twice", "P0"),
        ("分润详情连续重试只发一次请求", "P2"),
        ("拖动：超过位移阈值更新位置", "P2"),
        ("员工资料保存时焦点跟随编辑区", "P1"),
        ("撤权后不能返回旧缓存", "P0"),
        ("工资期次不匹配时隐藏错误期次的工资", "P0"),
        ("仅向本机回传一次性授权码", "P0"),
        ("右滑关闭弹窗", "P2"),
        ("亮色模式使用白底容器", "P3"),
        ("用户切换后不显示旧数据", "P1"),
        ("保存失败时显示加载状态", "P1"),
        ("库存加载时先显示表头", "P2"),
        ("按正负自动上色", "P3"),
        ("终态为青", "P3"),
        ("支出合计保留分位精度", "P0"),
        ("下拉刷新时保持滚动位置", "P2"),
        ("空数据渲染空态与自定义文案", "P3"),
        ("客户详情标题层级和金额右对齐", "P3"),
        ("空态文案及筛选交互", "P2"),
        ("客户搜索后提交建档", "P1"),
        ("权限校验失败显示空态文案", "P1"),
        ("列表关键词搜索时账户余额显示", "P0"),
    ):
        assert case_priority("IT-X-007", "C01", title, "scenario") == expected, title
    for assertion in ("expect(posts).toHaveLength(1)", "expect(posts).toEqual([])"):
        assert not checks_critical_result(assertion, javascript=True)
    assert checks_critical_result("assert total_out == 10", javascript=False)
    assert checks_critical_result("assert in_transit_cost_by_entry_date(db) == 42", javascript=False)
    assert checks_critical_result("assert ready\nassert row.amount == 100", javascript=False)
    assert checks_critical_result("assert transition(ORDER_TRANSITIONS, state, action) == expected", javascript=False)
    assert not checks_critical_result("row.amount = 100\nassert row.title == 'ok'", javascript=False)
    assert case_priority("E2E-X-001", "B01", "回执丢失后重试只扣一次款", "retry") == "P0"
    assert case_priority("IT-X-006", "B08", "提前结清", "test_settle_early_collects_remaining") == "P0"
    for feature in ("SYS01", "B01", "D01", "E03", "SYS09"):
        assert case_priority("IT-X-001", feature, "加载逾期合约失败时提示错误且允许重试", "retry") == "P1"
        assert case_priority("IT-X-002", feature, "取消：打开详情失败时提示错误", "detail") == "P2"
        assert case_priority("IT-X-003", feature, "手机提号订单提示缺失的供货方", "hint") == "P2"
        assert case_priority("IT-X-004", feature, "按钮颜色", "appearance") == "P3"
        assert case_priority("IT-X-005", feature, "明细查询", "detail", critical_result=True) == "P0"
    assert case_priority("UT-SYS02-001", "SYS02", "金额精度", "rounding") == "P0"
    assert case_priority("IT-A01-001", "A01", "账户余额显示", "summary") == "P0"
    assert case_priority("IT-C01-001", "C01", "新建客户", "create") == "P1"
    assert case_priority("IT-C01-002", "C01", "客户分页", "list") == "P2"
    assert case_priority("IT-A01-002", "A01", "卡片间距", "spacing") == "P3"
    denied = checks_access_denial("assert total == 1\nassert resp.status_code in (401, 403)", javascript=False)
    assert denied and case_priority("IT-C01-999", "C01", "客户分页", "list", denied) == "P0"
    for example in ("assert total == 403", "assert resp.status_code != 403", "text = 'assert resp.status_code == 403'",
                    "assert resp.status_code in (200, 403)", "# assert resp.status_code == 401"):
        assert not checks_access_denial(example, javascript=False)
    assert checks_access_denial("with pytest.raises(PermissionDenied): read()", javascript=False)
    assert checks_access_denial("expect(response.status()).toBe(403)", javascript=True)
    assert checks_access_denial("expect(response.status).toBe(401)", javascript=True)
    assert not checks_access_denial("expect(response.status).not.toBe(403)", javascript=True)
    assert not checks_access_denial("expect(response.total).toBe(403)", javascript=True)
    assert case_priority("IT-D01-999", "D01", "资金筛选", "test_pool_scope_filter") == "P0"
    assert case_priority("IT-E01-999", "E01", "月报", "TestMonthlyPnl::test_reversal_filters") == "P0"
    assert case_priority("IT-E01-998", "E01", "分润对账翻页", "next_page") == "P2"
    assert case_priority("IT-B01-998", "B01", "取消分期订单遇到分页缺失", "stop") == "P0"
    assert case_priority("E2E-SYS12-9999", "SYS12", "分润消息已读", "read") == "P2"


def test_case_library_grades_new_cases_without_annotations(tmp_path, monkeypatch):
    from scripts import gen_test_case_library as generator

    # 首条样式断言中的转义括号不能让下一条权限断言串入本条分级。
    sample = tmp_path / "boundaries.spec.ts"
    sample.write_text(
        r'test("渐变颜色", () => { expect(css).toMatch(/gradient\(/) });'
        'test("越权", () => { expect(response.status()).toBe(403) });',
        encoding="utf-8",
    )
    visual, denied = generator.scan_ts(str(sample))
    assert not generator.checks_access_denial(visual[2], javascript=True)
    assert generator.checks_access_denial(denied[2], javascript=True)

    frontend = "tests/frontend/module/customers/CustomersPage.test.tsx"
    sources = {
        "tests/backend/unit/system/testing/test_manifest_parity.py": "def test_profit_rounding(): assert True",
        "tests/backend/integration/customers/profiles/test_parties_customer_lifecycle.py": "def test_create_customer(): assert True",
        frontend: 'it("客户列表分页", () => { expect(true).toBe(true) })',
        "tests/e2e/system/example.spec.ts": 'test("卡片间距", async () => { expect(true).toBe(true) })',
    }
    for rel, source in sources.items():
        path = tmp_path / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(source, encoding="utf-8")
    for key, name in (("REPO", "."), ("REPORT_DIR", "reports"), ("OUT_CSV", "cases.csv"),
                      ("OUT_MD", "cases.md"), ("CASE_MAP", "map.json"), ("CASE_INDEX", "index.json")):
        monkeypatch.setattr(generator, key, str(tmp_path / name))
    monkeypatch.setattr(generator, "frontend_test_files", lambda: [frontend])
    md = tmp_path / "cases.md"
    md.write_text(f"{generator.AUTO_BEGIN}\n{generator.AUTO_END}\n", encoding="utf-8")
    generator.main()
    with open(generator.OUT_CSV, encoding="utf-8-sig") as stream:
        rows = list(csv.DictReader(stream))
    assert {r["自动化测试文件及函数"]: r["优先级"] for r in rows} == dict(zip(sources, ("P0", "P1", "P2", "P3")))
    assert all("默认P1待复核" not in row["备注"] for row in rows)
    snapshot = md.read_text(encoding="utf-8")
    for row in rows:
        assert any(row["测试编号"] in line and row["优先级"] in line for line in snapshot.splitlines())
    generator.main()
    assert md.read_text(encoding="utf-8") == snapshot
    with (tmp_path / frontend).open("a", encoding="utf-8") as stream:
        stream.write('\nit("未识别的独立场景", () => { expect(true).toBe(true) })')
    generator.main()
    with open(generator.OUT_CSV, encoding="utf-8-sig") as stream:
        pending = [row for row in csv.DictReader(stream) if "默认P1待复核" in row["备注"]]
    assert [(row["测试名称"], row["优先级"]) for row in pending] == [("未识别的独立场景", "P1")]
    snapshot = md.read_text(encoding="utf-8")
    assert "默认 P1 待复核：1 条" in snapshot
    # 只认可本次复核的编号和内容，同名场景改写后恢复自动判断。
    case_id = pending[0]["测试编号"]
    title, _, body = list(generator.scan_ts(str(tmp_path / frontend)))[-1]
    key = generator.case_review_key(title, body)
    monkeypatch.setattr(generator, "load_case_reviews", lambda: {case_id: (key, "P2", "辅助交互")})
    generator.main()
    with open(generator.OUT_CSV, encoding="utf-8-sig") as stream:
        reviewed = next(row for row in csv.DictReader(stream) if row["测试编号"] == case_id)
    assert reviewed["优先级"] == "P2" and reviewed["备注"] == "已复核（辅助交互）"
    path = tmp_path / frontend
    original = path.read_text(encoding="utf-8")
    for assertion, level in (("expect(2).toBe(2)", "P1"), ("expect(response.status()).toBe(403)", "P0")):
        path.write_text(original.rsplit("expect(true).toBe(true)", 1)[0] + assertion + " })", encoding="utf-8")
        generator.main()
        with open(generator.OUT_CSV, encoding="utf-8-sig") as stream:
            changed = next(row for row in csv.DictReader(stream) if row["测试编号"] == case_id)
        assert changed["优先级"] == level
        assert ("默认P1待复核" in changed["备注"]) == (level == "P1")
    # 后端与 E2E 同样只复用未改写的复核结论。
    reviews = {}
    for rel, source, scanner in (
        ("tests/backend/unit/system/testing/test_manifest_parity.py", "def test_misc_flow(): assert True", generator.scan_py),
        ("tests/e2e/system/example.spec.ts", 'test("独立场景", async () => { expect(true).toBe(true) })', generator.scan_ts),
    ):
        target = tmp_path / rel
        target.write_text(source, encoding="utf-8")
        identifier, _, callback = list(scanner(str(target)))[0]
        generator.main()
        with open(generator.OUT_CSV, encoding="utf-8-sig") as stream:
            row = next(item for item in csv.DictReader(stream) if item["自动化测试文件及函数"] == rel)
        assert "默认P1待复核" in row["备注"]
        reviews[row["测试编号"]] = (generator.case_review_key(identifier, callback), "P1", "业务流程")
    monkeypatch.setattr(generator, "load_case_reviews", lambda: reviews)
    generator.main()
    with open(generator.OUT_CSV, encoding="utf-8-sig") as stream:
        checked = {item["测试编号"]: item["备注"] for item in csv.DictReader(stream) if item["测试编号"] in reviews}
    assert checked == dict.fromkeys(reviews, "已复核（业务流程）")
    snapshot = md.read_text(encoding="utf-8")
    monkeypatch.setattr(generator, "case_priority", lambda *_, **kwargs: "")
    with pytest.raises(ValueError, match="测试优先级"):
        generator.main()
    assert md.read_text(encoding="utf-8") == snapshot


def test_case_library_regenerates_only_automated_section(tmp_path, monkeypatch):
    from scripts import gen_test_case_library as generator

    path = tmp_path / "cases.md"
    manual = "# 测试用例库\n\n## 手工用例\n\nFE-001 检查登录。\n\n"
    path.write_text(
        manual + "<!-- CASE_LIBRARY_AUTO_BEGIN -->\n旧自动化用例\n<!-- CASE_LIBRARY_AUTO_END -->\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(generator, "OUT_MD", str(path))
    case = {"测试编号": "UT-A01-001", "功能编号": "A01", "测试名称": "订单汇总",
            "测试层级": "UT", "优先级": "P2", "合格标准": "按期间统计"}
    generator._write_md([case], {"A01": {"name": "工作台", "module": "A"}})

    updated = path.read_text(encoding="utf-8")
    assert updated.startswith(manual)
    assert updated.count("UT-A01-001") == 1
    assert "旧自动化用例" not in updated
    assert "用例定义数" in updated
    assert "实际运行数量以测试运行器收集结果为准" in updated
    path.write_text(manual, encoding="utf-8")
    with pytest.raises(ValueError, match="自动化区块标记"):
        generator._write_md([], {})
    assert path.read_text(encoding="utf-8") == manual




@pytest.mark.parametrize("body,expected", [
    ('expect.soft(count).toBe(1); expect.soft(ok).toBeTruthy();', 'expect.soft(count).toBe(1)（共 2 处断言）'),
    ('await screen.findByText("保存成功");', 'findByText("保存成功")'),
    ('expectTypeOf(changePassword).parameter(0).toEqualTypeOf<string>();', 'expectTypeOf(changePassword)'),
])
def test_frontend_case_criteria_recognizes_implicit_and_type_assertions(body, expected):
    from scripts import gen_test_case_library as generator

    _, criteria = generator.extract_criteria(None, body, frontend=True)
    assert expected in criteria


def test_e2e_case_method_identifies_disposable_database():
    from scripts import gen_test_case_library as generator

    path = "tests/e2e/example.spec.ts"
    method = generator.extract_method("E2E", path, "", "example")
    precondition = generator.extract_precond(path, "")
    assert "临时" in method
    assert "常驻" not in method
    assert "每轮独立临时库" in precondition
    assert "常驻复用" not in precondition
    mock = ', { tag: ["@core", "@mock-ui"] }, async () => {}'
    assert "固定界面样例" in generator.extract_method("E2E", path, mock, "example")
    assert "无需后端和数据库" in generator.extract_precond(path, mock)
    migrated = "// ERP_OFFLINE_E2E"
    assert "独立临时 E2E 库" in generator.extract_method("E2E", path, migrated, "example")
    assert "每轮独立临时库" in generator.extract_precond(path, migrated)
    local_module = "// LOCAL_MODULE_E2E"
    assert "本机业务模块" in generator.extract_method("E2E", path, local_module, "example")
    assert "仅使用本机模块" in generator.extract_precond(path, local_module)


def _manifest() -> dict:
    assert MANIFEST_PATH.exists(), f"manifest 不存在：{MANIFEST_PATH}"
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def _test_files() -> list[Path]:
    """递归扫盘。用 rglob 而非 glob 是本守卫存在的意义之一。"""
    return sorted(BE_TESTS.rglob("test_*.py"))


sys.path.insert(0, str(REPO / "tests" / "config"))
import catalog as tc  # noqa: E402 — 必须先调整 sys.path


def _area_of(path: Path) -> str:
    """功能编号维持原样；跨域迁移必须匹配登记的完整路径和原功能编号。"""
    func = tc.BACKEND_FILE_TO_FUNC.get(path.name) or GUARD_AREA.get(path.name)
    assert func, f"{path.name} 既不在 BACKEND_FILE_TO_FUNC 也无守卫区域登记"
    relative = path.relative_to(BE_TESTS)
    area = relative.parts[1]
    binding = _manifest()["layers"]["backend"]["featurePaths"].get(path.name)
    if binding:
        assert binding["feature"] == func, path
        assert binding["path"] == relative.as_posix(), path
        assert area in _manifest()["regions"], path
        return area
    if area == "settings" and func in {"SYS01", "SYS05", "SYS06", "SYS08"}:
        return area
    code = func[0] if func[0] in "ABCDEF" else "SYS"
    return _manifest()["regionByCode"][code]


def test_system_feature_in_settings_keeps_its_feature_number_but_uses_directory_area(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """系统功能测试可随代码归入 settings，功能编号仍保持不变。"""
    monkeypatch.setattr(sys.modules[__name__], "BE_TESTS", tmp_path)

    for relative, function in (
        ("auth/test_auth_contract.py", "SYS01"),
        ("field_definitions/test_foundation_pools_service.py", "SYS06"),
        ("attachments/test_attachments_service.py", "SYS08"),
    ):
        test_file = tmp_path / "integration" / "settings" / relative
        test_file.parent.mkdir(parents=True, exist_ok=True)
        test_file.touch()
        assert tc.BACKEND_FILE_TO_FUNC[test_file.name] == function
        assert _area_of(test_file) == "settings"


def test_manifest_has_all_three_layers() -> None:
    """manifest 自带结构完整性：三端齐全、区域与目录声明不空。"""
    m = _manifest()
    assert m["version"] >= 1
    for layer in ("backend", "frontend", "e2e"):
        assert layer in m["layers"], f"manifest 缺 {layer} 层"
        assert m["layers"][layer]["root"].startswith("tests/"), f"{layer}.root 必须指向 tests/"
    for key in ("shared", "system"):
        assert key in m["regions"], f"regions 缺 {key}"


def test_backend_catalog_covers_disk_files_and_regions() -> None:
    """按路径核对发现结果，每个文件都必须有功能编号并归入对应区域。"""
    files = _test_files()
    assert files, "后端测试目录未发现文件"
    bindings = _manifest()["layers"]["backend"]["featurePaths"]
    for name, binding in bindings.items():
        assert Path(binding["path"]).name == name
        assert (BE_TESTS / binding["path"]) in files, name
    assert {path.relative_to(BE_TESTS).as_posix() for path in files} == set(tc.all_backend_test_files())
    for path in files:
        kind, region, *_ = path.relative_to(BE_TESTS).parts
        assert kind in KINDS, path
        assert region == _area_of(path), path


def test_no_stray_backend_files() -> None:
    """tests/backend 根目录不许留 test_*.py，避免遗漏区域归属。"""
    stray = sorted(p.name for p in BE_TESTS.glob("test_*.py"))
    assert not stray, f"分区后根目录仍残留测试文件：{stray}"


def test_guards_declare_area() -> None:
    """三个守卫自身必须有区域归属，否则会落 SYS 兜底并悄悄改变区域分布。"""
    on_disk = {p.name: p for p in BE_TESTS.rglob("test_*.py")}
    for fname in GUARD_AREA:
        assert fname in on_disk, f"守卫文件丢失：{fname}"
        _area_of(on_disk[fname])  # 无区域登记会 AssertionError


def test_case_library_does_not_change_timestamp_without_content_changes(tmp_path, monkeypatch):
    from datetime import datetime, timezone
    from scripts import gen_test_case_library as generator

    path = tmp_path / "cases.md"
    path.write_text("<!-- CASE_LIBRARY_AUTO_BEGIN -->\nold\n<!-- CASE_LIBRARY_AUTO_END -->\n", encoding="utf-8")
    monkeypatch.setattr(generator, "OUT_MD", str(path))

    class FirstTime:
        @classmethod
        def now(cls, tz):
            return datetime(2026, 1, 1, tzinfo=timezone.utc)

    class LaterTime:
        @classmethod
        def now(cls, tz):
            return datetime(2026, 1, 2, tzinfo=timezone.utc)

    monkeypatch.setattr(generator, "datetime", FirstTime)
    generator._write_md([], {})
    first = path.read_text(encoding="utf-8")
    monkeypatch.setattr(generator, "datetime", LaterTime)
    generator._write_md([], {})
    assert path.read_text(encoding="utf-8") == first


def test_delegated_criteria_requires_real_helper_assertion(tmp_path):
    """未调用、注释、字符串、相邻函数及无断言辅助函数均不能消除复核提示。"""
    from scripts.gen_test_case_library import delegated_criteria

    file = tmp_path / "example.test.ts"
    file.write_text('''async function check() {
  // expect(false).toBe(true)
  const note = `
  expect(fake).toBe(true)
  `;
}
async function verify() {
  expect.soft(actual).toBe(1);
}
''', encoding="utf-8")
    assert not delegated_criteria(file, "await check();")
    assert not delegated_criteria(file, "/*\nawait verify();\n*/")
    assert not delegated_criteria(file, "await missing();")
    assert delegated_criteria(file, "await verify();") == "verify → 断言 expect.soft(actual).toBe(1)"


def test_ui_delegated_criteria_follow_current_helper_definitions():
    """分页、写入和跨端检查须能追溯到实际调用的辅助函数断言。"""
    from collections import Counter
    from scripts.gen_test_case_library import E2E_STRUCTURAL, delegated_criteria, scan_ts

    for rel, expected in [
        ("tests/frontend/unit/shared/lib/lists/listColumns.test.ts", {"checkDefaultPagePrefetch": 2}),
        ("tests/ui/system/smoke.spec.ts", {"verifyWriteCycle": 1, "verifyFocus": 1, "verifyNavigation": 1,
                                         "verifyRecovery": 1, "auditSections": 2}),
    ]:
        path = _repo_root() / rel
        hits = Counter()
        for _, _, body in scan_ts(str(path), exclude_methods=E2E_STRUCTURAL):
            if any(name in body for name in expected):
                helper = delegated_criteria(path, body).partition(" → ")[0]
                hits[helper] += 1
        assert hits == expected


def test_regex_quotes_do_not_borrow_assertions_from_following_test(tmp_path):
    """正则中的引号不能导致上一条弱断言借用下一条测试的断言。"""
    from scripts.gen_test_case_library import scan_ts

    path = tmp_path / "regex.test.ts"
    path.write_text(r'''test("first", () => { image.match(/url\("([^"]+)"\)/); });
test("second", () => { expect(flag).toBe(true); });''', encoding="utf-8")
    first, second = scan_ts(str(path))
    assert "expect" not in first[2]
    assert "expect(flag)" in second[2]


def test_backend_broad_exceptions_do_not_silently_discard_failures():
    """不允许宽泛捕获后只跳过或返回空值，合法降级须限定异常或记录诊断。"""
    import ast

    root = _repo_root()
    failures = []
    for path in sorted((root / "backend/app").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for handler in ast.walk(tree):
            if not isinstance(handler, ast.ExceptHandler) or len(handler.body) != 1:
                continue
            if handler.type and not any(isinstance(t, ast.Name) and t.id in {"Exception", "BaseException"}
                                        for t in ast.walk(handler.type)):
                continue
            action = handler.body[0]
            if isinstance(action, (ast.Pass, ast.Continue, ast.Break)) or (
                isinstance(action, ast.Return) and (action.value is None or
                    isinstance(action.value, ast.Constant) and action.value.value is None)
            ):
                failures.append(f"{path.relative_to(root)}:{handler.lineno}")
    assert not failures, f"宽泛捕获后静默丢弃异常：{failures}"
