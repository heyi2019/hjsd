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
    ("def test_text(self):\n    text = 'self.assertEqual(a, b)'\n", "正常执行不抛异常（用例无显式断言）"),
])
def test_case_library_recognizes_unittest_assertions(body, expected):
    from scripts.gen_test_case_library import extract_criteria

    assert extract_criteria(None, body)[1] == expected
MANIFEST_PATH = REPO / "tests" / "manifest.json"
BACKEND = REPO / "backend"
KINDS = ("unit", "integration")
GUARD_AREA = {
    "test_manifest_parity.py": "SYS12",
    "test_promise_declaration.py": "SYS12",
    "test_group_coverage.py": "SYS11",
    "test_db_channel.py": "SYS10",
}


def test_file_name_guard_rejects_vague_source_names(tmp_path):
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
    script = BACKEND / "scripts" / "check_file_names.py"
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


def test_file_name_guard_rejects_missing_scan_roots(tmp_path):
    script = BACKEND / "scripts" / "check_file_names.py"
    result = subprocess.run([sys.executable, str(script), "--root", str(tmp_path)], capture_output=True, text=True)
    assert result.returncode != 0
    assert "backend/app" in result.stdout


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


def test_case_library_refuses_to_overwrite_markdown_without_markers(tmp_path, monkeypatch):
    from scripts import gen_test_case_library as generator

    path = tmp_path / "cases.md"
    manual = "## 手工用例\n\nFE-001 检查登录。\n"
    path.write_text(manual, encoding="utf-8")
    monkeypatch.setattr(generator, "OUT_MD", str(path))

    with pytest.raises(ValueError, match="自动化区块标记"):
        generator._write_md([], {})
    assert path.read_text(encoding="utf-8") == manual


@pytest.mark.parametrize("body,expected", [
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
