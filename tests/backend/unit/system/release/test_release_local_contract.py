"""DEPLOY-01 发布脚本的首次部署与健康检查退出码守卫。"""


from __future__ import annotations


import os




import sys






import subprocess




import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]


import pytest


PROJECT_ROOT = _repo.REPO_ROOT


@pytest.fixture(autouse=True)
def isolated_release_cache(tmp_path, monkeypatch):
    """模拟发布不能覆盖开发机真实预热的阶段诊断和通过记录。"""
    monkeypatch.setenv('HEIJIN_RELEASE_GATE_CACHE_DIR', str(tmp_path / 'gate-cache'))


SOURCE_SCRIPT = PROJECT_ROOT / "deploy" / "scripts" / "deploy.sh"


COMPOSE_FILE = PROJECT_ROOT / "deploy" / "docker-compose.yml"


def test_0006_audit_rejects_changed_config_or_wrong_revision(monkeypatch):
    import importlib.util
    import json

    path = PROJECT_ROOT / "scripts/ops/release/audit_0006_form_config.py"
    spec = importlib.util.spec_from_file_location("audit_0006", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    result = {"digest": "a" * 64, "revision": ["0005"], "matches": True, "history_matches": False}
    commands = []
    def fake_ssh(args, **kwargs):
        commands.append(args)
        return json.dumps(result)
    monkeypatch.setattr(module.subprocess, "check_output", fake_ssh)
    assert module.audit_0006_form_config("0005", ssh_prefix=["ssh", "-b", "192.168.3.10"]) == "a" * 64
    assert commands[-1][:3] == ["ssh", "-b", "192.168.3.10"]
    result["matches"] = False
    with pytest.raises(ValueError, match="配置"):
        module.audit_0006_form_config("0005")
    result["matches"] = True
    result["history_matches"] = True
    with pytest.raises(ValueError, match="历史"):
        module.audit_0006_form_config("0005")
    result["history_matches"] = False
    result["revision"] = ["0004"]
    with pytest.raises(ValueError, match="版本"):
        module.audit_0006_form_config("0005")


def test_local_release_requires_review_digest_only_when_crossing_0006():
    import importlib.util
    path = PROJECT_ROOT / "scripts/ops/local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_form_review", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.crosses_form_cleanup("0005") is True
    assert module.crosses_form_cleanup("0006") is False
    assert module.crosses_form_cleanup("0007") is False
    with pytest.raises(ValueError):
        module.crosses_form_cleanup("unknown")
    with pytest.raises(ValueError, match="摘要"):
        module.validate_form_review("0005", None)
    module.validate_form_review("0005", "a" * 64)
    module.validate_form_review("0007", None)
    with pytest.raises(ValueError, match="摘要"):
        module.validate_form_review("0005", "bad")


def test_local_prepare_automatically_binds_audited_snapshot(monkeypatch, tmp_path):
    import importlib.util
    path = PROJECT_ROOT / "scripts/ops/local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_review_prepare", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    production = {"version": "1.0.0", "revision": "0005"}
    events = []
    monkeypatch.setattr(module.sys, "argv", ["local_release.py", "prepare", "--ssh-route", "tun"])
    monkeypatch.setattr(module, "verify_tun_route", lambda: None)
    monkeypatch.setattr(module, "remote_state", lambda: production)
    monkeypatch.setattr(module, "candidate_state", lambda _: ("a" * 40, "1.0.1"))
    monkeypatch.setattr(module, "audit_production_form_cleanup", lambda rev: events.append(("audit", rev)) or "d" * 64)
    monkeypatch.setattr(module, "run_gates", lambda *_: events.append(("gates",)) or ([], "b" * 64))
    monkeypatch.setattr(module, "release_versions", lambda *_: {'pc_before': '1.0.0', 'pc_after': '1.0.1', 'h5_before': None, 'h5_after': '1.0.0'})
    monkeypatch.setattr(module, "build_package", lambda *args: events.append(("package", args[-3])) or tmp_path)
    assert module.main() == 0
    assert events == [("audit", "0005"), ("gates",), ("package", "d" * 64)]


def test_local_release_uses_locked_alembic_without_pythonpath():
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    code = """
import importlib.util
from pathlib import Path
spec=importlib.util.spec_from_file_location('local_release', 'scripts/ops/local_release.py')
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
assert module.crosses_form_cleanup('0005')
runtime = Path('dependencies/python313-runtime').resolve()
if runtime.is_dir():
    # 本机发布：必须加载隔离 runtime 的锁定依赖
    import alembic, sqlalchemy
    for package in (alembic, sqlalchemy):
        assert Path(package.__file__).resolve().is_relative_to(runtime)
# CI 无本机 runtime 目录，解释器已按 requirements.lock.txt 装好同版本依赖，只校验迁移链判定。
"""
    result = subprocess.run([sys.executable, "-c", code], cwd=PROJECT_ROOT, env=env, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_release_form_field_impact_tracks_only_crossed_migrations(tmp_path):
    """迁移只允许声明范围内的字段删除，未来版本和重试均按真实迁移链判定。"""
    import importlib.util
    from alembic.config import Config

    path = PROJECT_ROOT / "backend/scripts/release_form_field_impact.py"
    spec = importlib.util.spec_from_file_location("release_form_field_impact", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    versions = tmp_path / "versions"
    versions.mkdir()
    for rev, parent, declaration in [
        ("a", None, ""),
        ("b", "a", "RELEASE_FORM_FIELD_REMOVALS = (('RETIRED', None),)"),
        ("c", "b", "RELEASE_FORM_FIELD_REMOVALS = (('LIVE', 'obsolete'),)"),
    ]:
        (versions / f"{rev}.py").write_text(
            f"revision = {rev!r}\ndown_revision = {parent!r}\n{declaration}\n", encoding="utf-8"
        )
    config = Config()
    config.set_main_option("script_location", str(tmp_path))
    before = [(1, "LIVE", "keep"), (2, "RETIRED", "old"), (3, "LIVE", "obsolete")]
    module.verify_migration_fields("a", "c", before, [(1, "LIVE", "keep")], config)
    module.verify_migration_fields("b", "c", before, [(1, "LIVE", "keep"), (2, "RETIRED", "old")], config)
    module.verify_migration_fields("c", "c", before, before, config)
    with pytest.raises(ValueError, match="字段"):
        module.verify_migration_fields("c", "c", before, before[:1], config)
    with pytest.raises(ValueError, match="字段"):
        module.verify_migration_fields("a", "c", before, [(4, "LIVE", "keep")], config)
    with pytest.raises(ValueError, match="字段"):
        module.verify_migration_fields("a", "c", before, [(1, "LIVE", "keep"), (2, "RETIRED", "old")], config)
    with pytest.raises(ValueError, match="字段"):
        module.verify_migration_fields("a", "c", before, [(1, "LIVE", "keep"), (4, "RETIRED", "old")], config)
    with pytest.raises(ValueError):
        module.verify_migration_fields("c", "a", before, before, config)
    with pytest.raises(ValueError, match="字段"):
        module.verify_migration_fields("a", "c", before, [(1, "LIVE", "changed")], config)
    with pytest.raises(ValueError, match="字段快照"):
        module.verify_migration_fields("a", "c", before, [(1, "LIVE", "keep"), (1, "LIVE", "keep")], config)
    (versions / "d.py").write_text("revision='d'\ndown_revision='c'\nRELEASE_FORM_FIELD_ADDITIONS=(('RETIRED', 'old'),)\n", encoding="utf-8")
    module.verify_migration_fields("a", "d", before, [(1, "LIVE", "keep"), (4, "RETIRED", "old")], config)
    (versions / "f.py").write_text(
        "revision='f'\ndown_revision='d'\n"
        "RELEASE_BUILTIN_FORM_FIELD_REMOVALS=(('LIVE', 'obsolete'),)\n"
        "RELEASE_BUILTIN_FORM_FIELD_RENAMES=(('LIVE','base_amount','amount'),)\n", encoding="utf-8")
    current = [(1, "LIVE", "obsolete", False), (2, "LIVE", "obsolete", True),
               (3, "LIVE", "base_amount", False), (4, "LIVE", "keep", False)]
    migrated = [(2, "LIVE", "obsolete", True), (3, "LIVE", "amount", False), (4, "LIVE", "keep", False)]
    module.verify_migration_fields("d", "f", current, migrated, config)
    with pytest.raises(ValueError, match="未声明"):
        module.verify_migration_fields("d", "f", current, migrated[1:], config)
    with pytest.raises(ValueError, match="标识"):
        module.verify_migration_fields("d", "f", current, [(3, "LIVE", "other", False), *migrated[::2]], config)
    (versions / "e.py").write_text("revision='e'\ndown_revision='d'\nRELEASE_FORM_FIELD_REMOVALS=[('*', None)]\n", encoding="utf-8")
    with pytest.raises(ValueError, match="声明"):
        module.verify_migration_fields("c", "e", before, before, config)


def test_local_release_rejects_same_version_or_different_commit():
    import importlib.util

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_candidate", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    commit = "a" * 40
    module.validate_candidate("dev", commit, commit, False, "1.0.1", "1.0.0")
    with pytest.raises(ValueError, match="版本"):
        module.validate_candidate("dev", commit, commit, False, "1.0.0", "1.0.0")
    with pytest.raises(ValueError, match="远端"):
        module.validate_candidate("dev", commit, "b" * 40, False, "1.0.1", "1.0.0")
    with pytest.raises(ValueError, match="未提交"):
        module.validate_candidate("dev", commit, commit, True, "1.0.1", "1.0.0")


@pytest.mark.parametrize("fail_e2e", [False, True])
def test_local_full_release_retains_versioned_report(tmp_path, monkeypatch, fail_e2e):
    """全量门禁成功或失败，均按批次保留含 ERP 版本、候选提交与阶段状态的报告。"""
    import importlib.util
    import re

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_report", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    backend_gate = next(args for name, _, args in module.gate_commands() if name == "后端全量")
    assert "--parallel" in backend_gate
    commit = "a" * 40
    monkeypatch.setattr(module, "ROOT", tmp_path)
    monkeypatch.setenv("HEIJIN_RELEASE_PARALLEL", "0")
    monkeypatch.setenv("HEIJIN_E2E_SHARDS", "3")
    monkeypatch.setattr(module, "start_parallel_gate", lambda *_: pytest.fail("串行模式不得启动并行阶段"))
    monkeypatch.setattr(module, "check_locks", lambda _env: None)
    monkeypatch.setattr(module, "check_production_schema", lambda _env: "b" * 64)
    monkeypatch.setattr(module, "git", lambda operation, *_: commit if operation == "rev-parse" else "")

    def call_gate(_cwd, args, _env):
        assert "HEIJIN_E2E_SHARDS" not in _env
        if fail_e2e and "test:e2e:parallel" in args:
            error = subprocess.CalledProcessError(7, args)
            error.safe_locations = ["tests/backend/unit/test_example.py:2"]
            raise error
        return []

    monkeypatch.setattr(module, "run_serial_gate", call_gate)
    source = tmp_path / "tests/backend/unit/test_example.py"
    source.parent.mkdir(parents=True)
    source.write_text('def test_example():\n    assert result == "private"\n', encoding="utf-8")
    monkeypatch.setattr(module.sys, "argv", ["local_release.py", "prepare", "--ssh-route", "tun"])
    monkeypatch.setattr(module, "verify_tun_route", lambda: None)
    monkeypatch.setattr(module, "remote_state", lambda: {"version": "1.0.0", "revision": "0007"})
    monkeypatch.setattr(module, "crosses_form_cleanup", lambda _revision: False)
    monkeypatch.setattr(module, "candidate_state", lambda _production: (commit, "1.0.1"))
    versions = {'pc_before': '1.0.0', 'pc_after': '1.0.1', 'h5_before': None, 'h5_after': '1.0.0'}
    monkeypatch.setattr(module, "release_versions", lambda *_: versions)
    bundles = []

    def build_package(*args):
        bundles.append(args)
        return tmp_path / "bundle"

    monkeypatch.setattr(module, "build_package", build_package)
    for _ in range(2):
        if fail_e2e:
            with pytest.raises(subprocess.CalledProcessError) as error:
                module.main()
            assert error.value.returncode == 7
        else:
            assert module.main() == 0

    expected_bundle = (commit, "1.0.1", {"version": "1.0.0", "revision": "0007"}, module.required_gates()[:-1], "b" * 64, None, {'mode': 'full', 'severity': 'P0', 'base': None, 'paths': [], 'reason': '线上提交无法确认'}, versions)
    assert len(bundles) == (0 if fail_e2e else 2)
    for bundle in bundles:
        assert bundle[:6] == expected_bundle[:6] and bundle[-1] == versions
        assert {key: value for key, value in bundle[-2].items() if key != 'stage_cache'} == expected_bundle[-2]

    reports = sorted((tmp_path / "outputs/local-release/reports").glob("1.0.1-aaaaaaaaaaaa-*/release-test-report.md"))
    assert len(reports) == 2
    for path in reports:
        report = path.read_text(encoding="utf-8")
        assert "ERP 版本 | `1.0.1`" in report
        assert f"候选提交 | `{commit}`" in report
        assert "PC 版本变化 | 1.0.0 → 1.0.1" in report
        assert "H5 版本变化 | 线上版本无法确认 → 1.0.0" in report
        assert any(f"| 后端全量 | {status} |" in report for status in ("通过", "复用通过"))
        assert any(f"| 前端全量 | {status} |" in report for status in ("通过", "复用通过"))
        assert "| 门禁运行方式 | 串行 |" in report
        assert re.search(r"\| 门禁总耗时 \| \d+\.\d 秒 \|", report)
        assert "| 阶段耗时 | 秒 |" in report
        assert re.search(r"\| 后端全量 \| \d+\.\d \|", report)
        assert re.search(r"\| 前端全量 \| \d+\.\d \|", report)
        if fail_e2e:
            assert "| 结果 | 失败 |" in report
            assert "| 浏览器 E2E | 失败 |" in report
            assert "| 浏览器 E2E | 命令退出码 7 |" in report
            assert "tests/backend/unit/test_example.py:2" in report
            assert "assert result ==" in report and "private" not in report
            assert "| 前端生产构建 | 未执行 |" in report
            assert not re.search(r"\| 前端生产构建 \| \d+\.\d \|", report)
        else:
            assert "| 结果 | 通过 |" in report
            assert any(f"| 浏览器 E2E | {status} |" in report for status in ("通过", "复用通过"))
            assert "| 线上结构恢复演练 | 通过 |" in report


def test_release_overlaps_backend_with_browser_but_waits_before_build(tmp_path, monkeypatch):
    """后端与浏览器门禁可重叠，生产构建及线上演练必须等两边都完成。"""
    import importlib.util
    import sys

    spec = importlib.util.spec_from_file_location("local_release_overlap", PROJECT_ROOT / "scripts/ops/local_release.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    commit = "a" * 40
    original_commands = module.gate_commands()
    script = """
import pathlib, sys, time
root, role = pathlib.Path(sys.argv[1]), sys.argv[2]
if role == 'backend':
    (root / 'backend-started').touch()
    deadline = time.monotonic() + 5
    while not (root / 'browser-started').exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    if not (root / 'browser-started').exists():
        sys.exit(9)
    (root / 'backend-done').touch()
elif role == 'browser':
    deadline = time.monotonic() + 5
    while not (root / 'backend-started').exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    if not (root / 'backend-started').exists():
        sys.exit(8)
    (root / 'browser-started').touch()
    (root / 'browser-done').touch()
elif role == 'build':
    if not (root / 'backend-done').exists() or not (root / 'browser-done').exists():
        sys.exit(7)
    (root / 'build-done').touch()
"""
    roles = {"后端全量": "backend", "浏览器 E2E": "browser", "前端生产构建": "build"}
    monkeypatch.setattr(module, "ROOT", tmp_path)
    monkeypatch.setenv("HEIJIN_RELEASE_PARALLEL", "1")
    monkeypatch.setattr(module, "gate_commands", lambda: [
        (title, tmp_path, [sys.executable, "-c", script, str(tmp_path), roles.get(title, "other")])
        for title, _, _ in original_commands
    ])
    monkeypatch.setattr(module, "check_locks", lambda _env: None)
    monkeypatch.setattr(module, "git", lambda operation, *_: commit if operation == "rev-parse" else "")

    def drill(_env):
        assert (tmp_path / "build-done").exists()
        return "b" * 64

    monkeypatch.setattr(module, "check_production_schema", drill)
    completed, digest = module.run_gates(commit, "1.0.1")
    assert completed == module.required_gates()[:-1]
    assert digest == "b" * 64
    report = next((tmp_path / "outputs/local-release/reports").glob("*/release-test-report.md"))
    assert "| 门禁运行方式 | 前后端并行 |" in report.read_text(encoding="utf-8")


def test_release_failure_stops_parallel_gate_and_blocks_build(tmp_path, monkeypatch):
    """一条门禁失败后中止另一条正在运行的门禁，并在报告中区分中断和未执行。"""
    import importlib.util
    import signal
    import sys

    spec = importlib.util.spec_from_file_location("local_release_cancel", PROJECT_ROOT / "scripts/ops/local_release.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    commit = "a" * 40
    original_commands = module.gate_commands()
    script = """
import pathlib, signal, subprocess, sys, time
root, role = pathlib.Path(sys.argv[1]), sys.argv[2]
if role == 'backend':
    def stop(*_):
        (root / 'backend-stopped').touch()
        sys.exit(0)
    signal.signal(signal.SIGTERM, stop)
    (root / 'backend-started').touch()
    time.sleep(5)
    sys.exit(9)
elif role == 'browser':
    deadline = time.monotonic() + 4
    while not (root / 'backend-started').exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    child = '''
import os, pathlib, signal, sys, time
root = pathlib.Path(sys.argv[1])
def stop(*_):
    (root / 'browser-child-stopped').touch()
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
(root / 'browser-child-pid').write_text(str(os.getpid()))
while True:
    time.sleep(0.05)
'''
    subprocess.Popen([sys.executable, '-c', child, str(root)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.monotonic() + 4
    while not (root / 'browser-child-pid').exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    print('FAILED tests/backend/unit/example.py::test_one[secret] - AssertionError: private', flush=True)
    print('tests/backend/unit/example.py:42: AssertionError', flush=True)
    sys.exit(7 if (root / 'backend-started').exists() else 8)
elif role == 'build':
    (root / 'build-ran').touch()
"""
    roles = {"后端全量": "backend", "浏览器 E2E": "browser", "前端生产构建": "build"}
    monkeypatch.setattr(module, "ROOT", tmp_path)
    monkeypatch.setenv("HEIJIN_RELEASE_PARALLEL", "1")
    monkeypatch.setattr(module, "gate_commands", lambda: [
        (title, tmp_path, [sys.executable, "-c", script, str(tmp_path), roles.get(title, "other")])
        for title, _, _ in original_commands
    ])
    monkeypatch.setattr(module, "check_locks", lambda _env: None)
    monkeypatch.setattr(module, "git", lambda operation, *_: commit if operation == "rev-parse" else "")
    monkeypatch.setattr(module, "check_production_schema", lambda _env: pytest.fail("不应执行线上演练"))

    try:
        with pytest.raises(subprocess.CalledProcessError) as error:
            module.run_gates(commit, "1.0.1")
        assert error.value.returncode == 7
        assert (tmp_path / "backend-stopped").exists()
        assert (tmp_path / "browser-child-stopped").exists()
        assert not (tmp_path / "build-ran").exists()
        report = next((tmp_path / "outputs/local-release/reports").glob("*/release-test-report.md")).read_text()
        assert "| 浏览器 E2E | 失败 |" in report
        assert "| 浏览器 E2E | 命令退出码 7 |" in report
        assert "tests/backend/unit/example.py::test_one" in report
        assert "tests/backend/unit/example.py:42" in report
        assert "secret" not in report and "private" not in report
        assert "| 后端全量 | 中断 |" in report
        assert "| 前端生产构建 | 未执行 |" in report
    finally:
        pid = tmp_path / "browser-child-pid"
        if pid.exists() and not (tmp_path / "browser-child-stopped").exists():
            try:
                os.kill(int(pid.read_text()), signal.SIGTERM)
            except ProcessLookupError:
                pass


def test_release_interrupt_terminates_both_process_groups(tmp_path):
    """发布进程收到终止信号时，不留下运行中的测试子进程。"""
    import signal
    import sys
    import time

    controller = """
import importlib.util, pathlib, sys
root, project, python = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.executable
spec = importlib.util.spec_from_file_location('release_interrupt', project / 'scripts/ops/local_release.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
commands = module.gate_commands()
worker = '''
import os, pathlib, signal, sys, time
root, role = pathlib.Path(sys.argv[1]), sys.argv[2]
if role != 'other':
    def stop(*_):
        (root / (role + '-stopping')).touch()
        time.sleep(0.4)
        (root / (role + '-stopped')).touch()
        sys.exit(0)
    signal.signal(signal.SIGTERM, stop)
    (root / (role + '-pid')).write_text(str(os.getpid()))
    while True:
        time.sleep(0.05)
'''
roles = {'后端全量': 'backend', '浏览器 E2E': 'browser'}
module.ROOT = root
import os
os.environ['HEIJIN_RELEASE_PARALLEL'] = '1'
module.gate_commands = lambda: [(name, root, [python, '-c', worker, str(root), roles.get(name, 'other')]) for name, _, _ in commands]
module.check_locks = lambda _env: None
module.git = lambda operation, *_: 'a' * 40 if operation == 'rev-parse' else ''
module.check_production_schema = lambda _env: (_ for _ in ()).throw(AssertionError('unexpected drill'))
original_rows = module.stage_rows
def report_rows(*args):
    import time
    (root / 'writing-report').touch()
    deadline = time.monotonic() + 10
    while not (root / 'continue-report').exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    return original_rows(*args)
module.stage_rows = report_rows
module.run_gates('a' * 40, '1.0.1')
"""
    process = subprocess.Popen([sys.executable, "-c", controller, str(tmp_path), str(PROJECT_ROOT)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    try:
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not all((tmp_path / f"{role}-pid").exists() for role in ("backend", "browser")):
            assert process.poll() is None
            time.sleep(0.02)
        assert all((tmp_path / f"{role}-pid").exists() for role in ("backend", "browser"))
        process.terminate()
        deadline = time.monotonic() + 5
        while not (tmp_path / "backend-stopping").exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert (tmp_path / "backend-stopping").exists()
        os.kill(process.pid, signal.SIGINT)
        while not (tmp_path / 'writing-report').exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert (tmp_path / 'writing-report').exists()
        os.kill(process.pid, signal.SIGINT)
        (tmp_path / 'continue-report').touch()
        process.wait(timeout=10)
        assert process.returncode == 143, process.stderr.read()
        assert all((tmp_path / f"{role}-stopped").exists() for role in ("backend", "browser"))
        report = next((tmp_path / "outputs/local-release/reports").glob("*/release-test-report.md")).read_text()
        assert "| 后端全量 | 中断 |" in report
        assert "| 浏览器 E2E | 中断 |" in report
        assert "| 前端生产构建 | 未执行 |" in report
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
        for role in ("backend", "browser"):
            pid = tmp_path / f"{role}-pid"
            if pid.exists() and not (tmp_path / f"{role}-stopped").exists():
                try:
                    os.killpg(int(pid.read_text()), signal.SIGTERM)
                except ProcessLookupError:
                    pass


def test_income_options_drill_allows_only_declared_0012_creation():
    from scripts.release_form_field_impact import verify_0012_income_options

    defaults = [{"value": "studio_income_item_01", "label": "货款"}, {"value": "studio_income_item_02", "label": "其他"}]
    custom = [{"value": "custom", "label": "既有配置"}]
    verify_0012_income_options(None, defaults, migration_applied=True)
    verify_0012_income_options(custom, custom, migration_applied=True)
    verify_0012_income_options(None, None, migration_applied=False)
    for before, after, applied in [(None, defaults, False), (custom, defaults, True), (None, defaults[:1], True), (custom, None, True)]:
        with pytest.raises(ValueError):
            verify_0012_income_options(before, after, migration_applied=applied)
    drill = (PROJECT_ROOT / "scripts/ops/production_drill_remote.sh").read_text(encoding="utf-8")
    assert "verify_0012_income_options(before_income[0] if before_income else None" in drill
    assert "migration_applied=crossed_0012" in drill


@pytest.mark.parametrize(("after", "success"), [
    ([[{"value": "studio_income_item_01", "label": "货款"}, {"value": "studio_income_item_02", "label": "其他"}]], True),
    ([], False),
    ([[{"value": "unexpected", "label": "异常"}]], False),
])
def test_deploy_checks_0012_income_dictionary(after, success):
    import json
    data = {"before_revision": "0011", "after_revision": "0012", "before": [], "after": after}
    result = subprocess.run([sys.executable, "scripts/release_form_field_impact.py", "--income-options"], cwd=PROJECT_ROOT / "backend", input=json.dumps(data), text=True, capture_output=True)
    assert (result.returncode == 0) is success, result.stderr


def test_local_cd_accepts_intact_bundle_then_rejects_tampering(tmp_path, monkeypatch):
    import hashlib
    import importlib.util
    import io
    import json
    import tarfile

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_valid_bundle", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    versions = {'pc_before': '1.0.0', 'pc_after': '1.0.1', 'h5_before': None, 'h5_after': '1.0.0'}
    monkeypatch.setattr(module, 'release_versions', lambda *_: versions)
    images = tmp_path / "images.tar.gz"
    images.write_bytes(b"images")
    source = tmp_path / "deployment.tar.gz"
    with tarfile.open(source, "w:gz") as data:
        for name in ("VERSION", "deploy/docker-compose.yml", "deploy/scripts/deploy.sh",
                     "deploy/scripts/backup_daily.sh", "deploy/scripts/publish_release_receipt.py", "frontend/nginx.conf"):
            body = b"1.0.1\n" if name == "VERSION" else b"contents\n"
            entry = tarfile.TarInfo(name)
            entry.size = len(body)
            data.addfile(entry, io.BytesIO(body))
    manifest = {
        "version": "1.0.1", "commit": "a" * 40,
        "production": {"version": "1.0.0", "revision": "0007", "backend_image": "sha256:" + "b" * 64,
                       "frontend_image": "sha256:" + "c" * 64},
        "images": ["heijin-local-backend:1.0.1-aaaaaaaaaaaa", "heijin-local-frontend:1.0.1-aaaaaaaaaaaa"],
        "gates": module.required_gates(), "schema_sha256": "d" * 64, "form_config_sha256": None,
        "test_plan": {"mode": "full", "severity": "P0", "base": None, "paths": [], "reason": "线上提交无法确认"},
        "versions": versions,
        "sha256": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (images, source)},
    }
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    assert module.validate_bundle(tmp_path)["commit"] == "a" * 40
    manifest['versions'] = {**versions, 'h5_after': '9.9.9'}
    (tmp_path / 'manifest.json').write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match='版本'):
        module.validate_bundle(tmp_path)
    manifest['versions'] = versions
    manifest['production']['commit'] = 'b' * 40
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: ['frontend/src/workbench/WorkbenchPage.tsx'])
    monkeypatch.setattr(module, 'backend_selection_understood', lambda _: True)
    selected = module.release_test_plan('a' * 40, manifest['production'])
    manifest['test_plan'] = selected
    manifest['gates'] = module.required_gates(selected)
    (tmp_path / 'manifest.json').write_text(json.dumps(manifest))
    assert module.validate_bundle(tmp_path)['test_plan'] == selected

    # 同一份已验包镜像必须有独立的本机凭据，且原包未被修改。
    import shutil
    monkeypatch.setenv('HEIJIN_RELEASE_GATE_CACHE_DIR', str(tmp_path / 'local-cache'))
    folder = tmp_path / '1.0.1-aaaaaaaaaaaa-first'
    folder.mkdir()
    for artifact in (images, source):
        shutil.copyfile(artifact, folder / artifact.name)
    bound = dict(manifest, image_member_sizes=[images.stat().st_size], drill_completed_at=module.time.time())
    (folder / 'manifest.json').write_text(json.dumps(bound))
    lookup = (tmp_path, bound['commit'], bound['version'], bound['production'])
    assert module.reusable_images(*lookup, selected) is None
    cache = module.gate_cache_module()
    cache.atomic_json(module.bundle_receipt(bound), {'context': module.resume_context(bound['production'])})
    assert module.reusable_images(*lookup, selected) == (folder, bound)
    assert module.reusable_images(*lookup, dict(selected, fresh_checks=True)) is None
    assert module.reusable_images(*lookup[:-1], dict(bound['production'], revision='0008'), selected) is None
    (folder / images.name).write_bytes(b'changed')
    assert module.reusable_images(*lookup, selected) is None
    manifest['test_plan'] = {**selected, 'paths': []}
    (tmp_path / 'manifest.json').write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match='测试计划'):
        module.validate_bundle(tmp_path)
    del manifest['production']['commit']
    manifest['gates'] = module.required_gates()
    del manifest["test_plan"]
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    with pytest.raises(ValueError):
        module.validate_bundle(tmp_path)
    manifest["test_plan"] = {"mode": "full", "severity": "P0", "base": None, "paths": [], "reason": "线上提交无法确认"}
    manifest["production"]["revision"] = "0005"
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match="摘要"):
        module.validate_bundle(tmp_path)
    manifest["form_config_sha256"] = "e" * 64
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    assert module.validate_bundle(tmp_path)["form_config_sha256"] == "e" * 64
    images.write_bytes(b"altered")
    with pytest.raises(ValueError, match="校验"):
        module.validate_bundle(tmp_path)


def test_local_release_requires_a_pending_version_record():
    import importlib.util

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_record", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    record = "## 版本发布记录\n\n### V1.0.1\n**版本号：** V1.0.1\n**发布日期：** 待发布\n**发布时间：** 待发布\n**发布状态：** 待发布\n#### 本次更新内容\n- 修复登录页面\n"
    module.validate_pending_record(record, "1.0.1")
    with pytest.raises(ValueError, match="待发布"):
        module.validate_pending_record(record.replace("待发布", "已发布"), "1.0.1")
    with pytest.raises(ValueError, match="更新内容"):
        module.validate_pending_record(record.replace("- 修复登录页面", ""), "1.0.1")
    with pytest.raises(ValueError, match="版本号"):
        module.validate_pending_record(record.replace("**版本号：** V1.0.1", "**版本号：** V1.0.2"), "1.0.1")


def test_local_cd_rejects_archive_path_escape(tmp_path):
    import importlib.util
    import io
    import tarfile

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release_apply.py"
    spec = importlib.util.spec_from_file_location("local_release_apply", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    archive = tmp_path / "deployment.tar.gz"
    with tarfile.open(archive, "w:gz") as data:
        entry = tarfile.TarInfo("deploy/scripts/../../.env")
        entry.size = 1
        data.addfile(entry, io.BytesIO(b"x"))
    with pytest.raises(ValueError, match="发布包"):
        module.verify_source_archive(archive, "1.0.1")
    with tarfile.open(archive, "w:gz") as data:
        for name in ("VERSION", "deploy/docker-compose.yml", "deploy/scripts/deploy.sh",
                     "deploy/scripts/backup_daily.sh", "frontend/nginx.conf"):
            content = b"1.0.1\n" if name == "VERSION" else b"content\n"
            entry = tarfile.TarInfo(name)
            entry.size = len(content)
            data.addfile(entry, io.BytesIO(content))
    with pytest.raises(ValueError, match="缺少必需文件"):
        module.verify_source_archive(archive, "1.0.1", require_receipt=True)


def test_schema_fingerprint_ignores_dump_tokens_but_detects_schema_changes():
    import importlib.util

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release.py"
    spec = importlib.util.spec_from_file_location("local_release_schema", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    first = b"\\restrict random_a\nCREATE TABLE t (id int);\n\\unrestrict random_a\n"
    second = b"\\restrict random_b\nCREATE TABLE t (id int);\n\\unrestrict random_b\n"
    changed = b"\\restrict random_c\nCREATE TABLE t (id bigint);\n\\unrestrict random_c\n"
    assert module.schema_digest_bytes(first) == module.schema_digest_bytes(second)
    assert module.schema_digest_bytes(first) != module.schema_digest_bytes(changed)
    apply_spec = importlib.util.spec_from_file_location("local_release_apply_schema", PROJECT_ROOT / "scripts" / "ops" / "local_release_apply.py")
    assert apply_spec and apply_spec.loader
    apply_module = importlib.util.module_from_spec(apply_spec)
    apply_spec.loader.exec_module(apply_module)
    assert module.schema_digest_bytes(first) == apply_module.schema_digest_bytes(first)


def test_release_failure_detail_excludes_sensitive_exception_text():
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_failure_detail', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    error = subprocess.CalledProcessError(7, ['secret-password'])
    assert module.failure_detail(error) == '命令退出码 7'
    assert 'secret' not in module.failure_detail(RuntimeError('secret-password'))


def test_release_ssh_route_hint_only_for_tunnel():
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_route_hint', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert 'TUN' in module.ssh_route_hint('    interface: utun1024\n')
    assert module.ssh_route_hint('    interface: en0\n') == ''


def test_release_ssh_route_selects_system_or_direct(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_ssh_route', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.delenv('HEIJIN_RELEASE_SSH_BIND_IP', raising=False)
    monkeypatch.delenv('HEIJIN_RELEASE_USE_TUN', raising=False)
    assert module.ssh_command() == ['ssh']
    checks = []
    monkeypatch.setattr(module, 'verify_tun_route', lambda: checks.append(True))
    monkeypatch.setenv('HEIJIN_RELEASE_USE_TUN', '1')
    assert module.ssh_command() == ['ssh', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none']
    assert checks == [True]
    monkeypatch.delenv('HEIJIN_RELEASE_USE_TUN')
    monkeypatch.setenv('HEIJIN_RELEASE_SSH_BIND_IP', '192.168.3.10')
    assert module.ssh_command() == ['ssh', '-b', '192.168.3.10', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none']
    monkeypatch.setenv('HEIJIN_RELEASE_SSH_BIND_IP', 'invalid')
    with pytest.raises(ValueError):
        module.ssh_command()


def test_release_extracts_safe_failure_locations_without_values():
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_safe_failure', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    output = 'FAILED tests/backend/unit/example.py::test_access[secret] - AssertionError: token=private\ntests/backend/unit/example.py:42: AssertionError\n'
    result = module.safe_test_failures(output)
    assert 'tests/backend/unit/example.py::test_access' in result
    assert 'tests/backend/unit/example.py:42' in result
    assert 'private' not in result and 'secret' not in result
    assert module.safe_test_failures(' FAIL tests/frontend/unit/example.test.tsx > secret') == 'tests/frontend/unit/example.test.tsx'
    diagnostics = 'PASS tests/frontend/unit/other.test.ts:9\nwarning tests/backend/unit/test_other.py:12\ntests/backend/unit/test_real.py:45: AssertionError\n'
    assert module.safe_test_failures(diagnostics) == 'tests/backend/unit/test_real.py:45'


def test_release_captures_failure_from_real_gate_without_storing_values(tmp_path):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_stream_capture', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    message = 'FAILED tests/backend/unit/example.py::test_access[secret] - AssertionError: private\ntests/backend/unit/example.py:42: AssertionError'
    args = [sys.executable, '-c', 'import sys; print(sys.argv[1]); sys.exit(3)', message]
    with pytest.raises(subprocess.CalledProcessError) as error:
        module.run_serial_gate(tmp_path, args, dict(os.environ))
    assert error.value.safe_locations == ['tests/backend/unit/example.py::test_access', 'tests/backend/unit/example.py:42']
    process = module.start_parallel_gate(tmp_path, args, dict(os.environ))
    assert process.wait() == 3
    assert module.finish_gate_output(process) == error.value.safe_locations


def test_release_assertion_source_redacts_literal_values(tmp_path, monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_assert_source', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    path = tmp_path / 'tests/backend/unit/test_example.py'
    path.parent.mkdir(parents=True)
    path.write_text('def test_example():\n    assert result == "secret-value"\n', encoding='utf-8')
    result = module.safe_assertion_source('tests/backend/unit/test_example.py:2')
    assert result and 'assert result ==' in result
    assert 'secret-value' not in result
    assert module.safe_assertion_source('tests/backend/../../../secret.py:1') is None


def test_release_tun_route_requires_tunnel(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_tun_route', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module.subprocess, 'check_output', lambda *args, **kwargs: '    interface: utun1024\n')
    assert module.ensure_tun_route('example.org') is None
    monkeypatch.setattr(module.subprocess, 'check_output', lambda *args, **kwargs: '    interface: en0\n')
    with pytest.raises(ValueError, match='TUN'):
        module.ensure_tun_route('example.org')


def test_release_auto_falls_back_to_direct_when_tun_fails(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_auto_route', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.delenv('HEIJIN_RELEASE_USE_TUN', raising=False)
    monkeypatch.delenv('HEIJIN_RELEASE_SSH_BIND_IP', raising=False)
    monkeypatch.setattr(module, 'verify_tun_route', lambda: None)
    monkeypatch.setattr(module, 'available_direct_addresses', lambda _interface: ['192.168.3.10'])
    attempts = []
    def remote():
        attempts.append(module.ssh_command())
        if len(attempts) == 1:
            raise RuntimeError('TUN failed')
        return {'version': '1.0.0'}
    monkeypatch.setattr(module, 'remote_state', remote)
    assert module.select_production_route('auto', 'en0') == {'version': '1.0.0'}
    assert len(attempts) == 2
    assert attempts[1][1:3] == ['-b', '192.168.3.10']
    assert module.os.environ.get('HEIJIN_RELEASE_USE_TUN') is None


@pytest.mark.parametrize('tun_works', [True, False])
def test_release_auto_keeps_tun_or_fails_when_no_route(monkeypatch, tun_works):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_auto_cases', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.delenv('HEIJIN_RELEASE_USE_TUN', raising=False)
    monkeypatch.delenv('HEIJIN_RELEASE_SSH_BIND_IP', raising=False)
    monkeypatch.setattr(module, 'verify_tun_route', lambda: None)
    monkeypatch.setattr(module, 'available_direct_addresses', lambda _: [])
    def remote():
        if not tun_works:
            raise RuntimeError('unavailable')
        return {'version': '1.0.0'}
    monkeypatch.setattr(module, 'remote_state', remote)
    if tun_works:
        assert module.select_production_route('auto', 'en0') == {'version': '1.0.0'}
        assert module.os.environ.get('HEIJIN_RELEASE_USE_TUN') == '1'
    else:
        with pytest.raises(RuntimeError, match='均无法'):
            module.select_production_route('auto', 'en0')




def test_release_audit_labels_allow_only_declared_system_updates():
    from scripts.release_form_field_impact import verify_audit_action_options

    before = [{"value": "POOL_CREATE", "label": "旧名称", "extra": "保留"},
              {"value": "CUSTOM", "label": "未知动作"}]
    labels = {"POOL_CREATE": "新建资金账户"}
    expected = [{"value": "POOL_CREATE", "label": "新建资金账户", "extra": "保留"}, before[1]]
    verify_audit_action_options(before, expected, labels, migration_applied=True)
    for invalid in (expected[:1], [expected[1], expected[0]],
                    [{**expected[0], "extra": "丢失"}, expected[1]],
                    [expected[0], {**expected[1], "label": "被改写"}]):
        with pytest.raises(ValueError):
            verify_audit_action_options(before, invalid, labels, migration_applied=True)
    with pytest.raises(ValueError):
        verify_audit_action_options(before, expected, labels, migration_applied=False)
    verify_audit_action_options(None, None, labels, migration_applied=True)
    upgraded = before + [{"value": "COUNTERPARTY_MERGE", "label": "合并合作方"},
                         {"value": "CALIBRATION_CORRECT", "label": "更正校准余额"}]
    verify_audit_action_options(before, upgraded, labels, migration_applied=False, crossed_0017=True)
    with pytest.raises(ValueError):
        verify_audit_action_options(before, upgraded, labels, migration_applied=False)
    with pytest.raises(ValueError):
        verify_audit_action_options(before, upgraded[:-1], labels, migration_applied=False, crossed_0017=True)


def test_lead_status_migration_only_changes_the_legacy_open_label():
    from scripts.release_form_field_impact import verify_lead_status_options

    before = [{"value": "OPEN", "label": "未结算"}, {"value": "CLOSED", "label": "已关闭"}]
    expected = [{"value": "OPEN", "label": "待跟进"}, before[1]]
    verify_lead_status_options(before, expected, migration_applied=True)
    verify_lead_status_options(before, before, migration_applied=False)
    custom = [{"value": "OPEN", "label": "自定义"}]
    verify_lead_status_options(custom, custom, migration_applied=True)
    for invalid in (before, [expected[0], {"value": "CLOSED", "label": "其他"}], None):
        with pytest.raises(ValueError):
            verify_lead_status_options(before, invalid, migration_applied=True)
    with pytest.raises(ValueError):
        verify_lead_status_options(before, expected, migration_applied=False)


def test_consolidated_0011_only_allows_declared_dictionary_changes():
    from scripts.release_form_field_impact import verify_0011_options

    before = {
        "STUDIO_EXPENSE_POOL": [{"value": "OLD", "label": "旧账户"}],
        "REFUND_RESPONSIBILITY": [{"value": "OLD", "label": "旧责任方"}],
        "QUALITY_SEVERITY": [{"value": "OLD", "label": "旧等级"}],
        "POOL_STATUS": [{"value": "ACTIVE", "label": "进行中", "extra": 1}, {"value": "CUSTOM", "label": "保留"}],
        "FUND_FLOW_ACCOUNTING_ATTRIBUTE": [{"value": "REFUND", "label": "退款"}, {"value": "SERVICE_REVENUE", "label": "增值服务收入"}, {"value": "EXTERNAL_FUNDING", "label": "外部资金"}],
    }
    expected = {"POOL_STATUS": [{"value": "ACTIVE", "label": "启用", "extra": 1}, {"value": "CUSTOM", "label": "保留"}],
                "FUND_FLOW_ACCOUNTING_ATTRIBUTE": [{"value": "REFUND", "label": "退款"}]}
    verify_0011_options(before, expected, migration_applied=True)
    verify_0011_options(before, before, migration_applied=False)
    for invalid in ({**expected, "POOL_STATUS": [{"value": "ACTIVE", "label": "启用"}]},
                    {**expected, "FUND_FLOW_ACCOUNTING_ATTRIBUTE": []},
                    {**expected, "QUALITY_SEVERITY": before["QUALITY_SEVERITY"]}):
        with pytest.raises(ValueError):
            verify_0011_options(before, invalid, migration_applied=True)


def test_release_plan_falls_back_without_trusted_ancestor_and_tracks_complete_diff(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_scope', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    candidate, base = 'a' * 40, 'b' * 40
    assert module.release_test_plan(candidate, {}) == {'mode': 'full', 'severity': 'P0', 'base': None, 'paths': [], 'reason': '线上提交无法确认'}
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['frontend/src/workbench/WorkbenchPage.tsx', 'VERSION'])
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['mode'] == 'selected' and plan['severity'] == 'P1'
    assert plan['base'] == base and plan['paths'] == ['frontend/src/workbench/WorkbenchPage.tsx', 'VERSION']
    assert plan['e2e_core'] and plan['e2e_grep'].startswith('@core|')
    assert dict((title, cmd) for title, _, cmd in module.gate_commands(plan))['浏览器 E2E'][-2:] == ['--grep', plan['e2e_grep']]
    assert module.release_test_plan(candidate, {'commit': base}, browser_only=True) == plan
    for path in ('frontend/src/workbench/unmapped.tsx', 'frontend/src/settings/users/Users.tsx',
                 'frontend/src/settings/auth/LoginPage.tsx', 'frontend/src/shared/ui/Button.tsx'):
        monkeypatch.setattr(module, 'release_diff_paths', lambda *_, p=path: ['frontend/src/workbench/WorkbenchPage.tsx', p])
        assert module.release_test_plan(candidate, {'commit': base}, browser_only=True)['mode'] == 'full'
    assert len(plan['e2e_paths']) == len(set(plan['e2e_paths']))
    assert 'VERSION' not in plan['frontend_paths']
    monkeypatch.setattr(module, 'backend_selection_understood', lambda paths: True)
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: [
        'tests/backend/integration/business/orders/test_example.py',
        'tests/frontend/module/operations/example.test.tsx', 'frontend/VERSION', 'frontend/H5/VERSION'])
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['severity'] == 'P1'
    assert 'backend/app/business/orders/' in plan['backend_paths']
    assert 'frontend/src/operations/' in plan['frontend_paths']
    assert 'frontend/H5/VERSION' not in plan['frontend_paths']
    assert 'frontend/VERSION' not in plan['frontend_paths']
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['docs/example.md', 'VERSION'])
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['mode'] == 'static' and plan['severity'] == 'P3'
    gates = module.required_gates(plan)
    assert '前端类型检查' in gates and '迁移基线' in gates and '线上结构恢复演练' in gates
    assert '浏览器 E2E' not in gates and not any('单元测试' in gate for gate in gates)
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: ['tests/backend/unit/customers/test_search.py'])
    assert module.release_test_plan(candidate, {'commit': base})['mode'] == 'unit'
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: ['frontend/src/customers/shared/list/CustomerListSearch.tsx'])
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['mode'] == 'selected' and plan['severity'] == 'P2'
    assert set(plan['e2e_paths']) == {
        'tests/e2e/system/smoke.spec.ts',
        'tests/e2e/cross/business-write.spec.ts', 'tests/e2e/cross/orders-lifecycle.spec.ts',
        'tests/e2e/finance/transfer-and-installment.spec.ts', 'tests/e2e/cross/finance-write-ui.spec.ts',
    }
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['frontend/nginx.conf'])
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['mode'] == 'full' and plan['severity'] == 'P0'
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: None)
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['mode'] == 'full' and plan['base'] == base
    assert plan['reason'] == '无法确认祖先关系或完整变更范围'
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['backend/alembic/versions/0012.py'])
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['base'] == base and plan['paths'] == ['backend/alembic/versions/0012.py']
    assert plan['reason'].startswith('P0 全站或关键基础设施变更：')
    for name in ('inventory_ledger_router.py', 'inventory_ledger_export.py'):
        monkeypatch.setattr(module, 'release_diff_paths', lambda *_: [f'backend/app/business/inventory_ledger/{name}'])
        assert module.release_test_plan(candidate, {'commit': base})['reason'].startswith('P0 全站或关键基础设施变更：')
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['tests/frontend/unmapped.test.ts'])
    assert module.release_test_plan(candidate, {'commit': base})['reason'] == '前端测试路径无法归类'
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['backend/app/business/orders/example.py'])
    monkeypatch.setattr(module, 'backend_selection_understood', lambda paths: False)
    assert module.release_test_plan(candidate, {'commit': base})['severity'] == 'P0'
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: ['backend/app/customers/unknown.py'])
    assert module.release_test_plan(candidate, {'commit': base})['reason'] == '后端测试归属无法确认'


def test_release_browser_ci_uses_candidate_diff_and_full_fallback(tmp_path):
    """正式发布从候选提交计算浏览器范围，不能用外部路径缩小范围。"""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=tmp_path, text=True).strip()

    git('init', '-q')
    git('config', 'user.name', 'Release Test')
    git('config', 'user.email', 'release@example.invalid')
    git('config', 'commit.gpgsign', 'false')
    git('commit', '--allow-empty', '-qm', 'base')
    script = PROJECT_ROOT / 'scripts/ops/e2e_test_scope.py'
    for path, mode, core in (
        ('frontend/src/workbench/WorkbenchPage.tsx', 'selected', True),
        ('frontend/src/customers/CustomersPage.css', 'selected', False),
        ('backend/app/customers/shared/list_filters.py', 'selected', False),
        ('frontend/src/settings/auth/LoginPage.tsx', 'all', False),
        ('frontend/src/workbench/unmapped.tsx', 'all', False),
    ):
        base = git('rev-parse', 'HEAD')
        target = tmp_path / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text('changed')
        git('add', '--', path)
        git('commit', '-qm', 'candidate')
        env = dict(os.environ, GIT_DIR=str(tmp_path / '.git'), GIT_WORK_TREE=str(tmp_path),
                   CI_BASE_SHA=base, E2E_RELEASE_SHA=git('rev-parse', 'HEAD'),
                   E2E_CHANGED_PATHS='VERSION', E2E_FULL_SUITE='false')
        raw = subprocess.check_output([sys.executable, str(script)], env=env, text=True)
        result = dict(line.split('=', 1) for line in raw.splitlines())
        assert result['e2e_mode'] == mode
        assert ('@core' in result['e2e_grep']) == core
        assert bool(result['e2e_paths']) == (mode == 'selected')


def test_release_presentation_requires_only_literal_changes(monkeypatch):
    import importlib.util
    from types import SimpleNamespace

    spec = importlib.util.spec_from_file_location('release_style', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    base, commit = 'b' * 40, 'a' * 40
    monkeypatch.setattr(module, 'backend_selection_understood', lambda _: True)
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: ['backend/app/customers/shared/list_filters.py'])
    def git_result(args, **kwargs):
        if args[:3] == ['git', 'diff', '--raw']:
            return SimpleNamespace(stdout=b'', returncode=0)
        assert args[:2] == ['git', 'show']
        rev, name = args[2].split(':', 1)
        assert name == module.release_diff_paths()[0]
        return SimpleNamespace(stdout={base: before, commit: after}[rev].encode(), returncode=0)

    monkeypatch.setattr(module.subprocess, 'run', git_result)
    before = '# 旧注释'
    for after, expected in (('# 新注释', 'P3'), ('limit = 1', 'P2')):
        assert module.release_test_plan(commit, {'commit': base})['severity'] == expected
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: ['docs/说明.md', 'backend/app/finance/overview/balances.py'])
    assert module.release_test_plan(commit, {'commit': base})['severity'] == 'P0'
    for path, before, after, expected in (
        ('Title.tsx', '<h2>资金</h2>', '<h2>资金中心</h2>', 'P3'),
        ('Title.tsx', '<h2>资金</h2>', '<h2>{amount}</h2>', 'P0'),
        ('Card.css', 'gap: 8px;', 'gap: 12px;', 'P3'),
        ('Card.css', 'gap: 8px;', 'display: none;', 'P0'),
        ('Card.css', 'gap: 8px;', 'gap: 9px;\ndisplay: none;', 'P0'),
    ):
        monkeypatch.setattr(module, 'release_diff_paths', lambda *_, name=path: ['frontend/src/finance/' + name])
        plan = module.release_test_plan(commit, {'commit': base})
        assert plan['severity'] == expected
        if expected == 'P3':
            assert not plan['e2e_core'] and '@core' not in plan['e2e_grep']
            assert 'tests/e2e/system/smoke.spec.ts' in plan['e2e_paths']
            assert '浏览器 E2E' in module.required_gates(plan)


def test_release_plan_rejects_changed_manifest(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_plan_check', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['frontend/src/workbench/WorkbenchPage.tsx'])
    production = {'commit': 'b' * 40}
    plan = module.release_test_plan('a' * 40, production)
    module.validate_test_plan(plan, 'a' * 40, production)
    with pytest.raises(ValueError):
        module.validate_test_plan({**plan, 'paths': []}, 'a' * 40, production)
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['backend/alembic/versions/0013.py'])
    full = module.release_test_plan('a' * 40, production)
    module.validate_test_plan(full, 'a' * 40, production)
    with pytest.raises(ValueError):
        module.validate_test_plan({**full, 'reason': '线上提交无法确认'}, 'a' * 40, production)


def test_release_report_keeps_full_fallback_reason_and_known_base(tmp_path, monkeypatch):
    import importlib.util
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    spec = importlib.util.spec_from_file_location('release_full_reason', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    monkeypatch.setattr(module, 'check_locks', lambda _env: None)
    monkeypatch.setattr(module, 'check_production_schema', lambda _env: 'c' * 64)
    monkeypatch.setattr(module, 'run_serial_gate', lambda *_: [])
    monkeypatch.setattr(module, 'git', lambda operation, *_: 'a' * 40 if operation == 'rev-parse' else '')
    plan = {'mode': 'full', 'base': 'b' * 40, 'paths': ['backend/alembic/0013.py'], 'reason': '包含不支持选测的路径'}
    module.run_gates('a' * 40, '1.0.1', plan)
    report = next((tmp_path / 'outputs/local-release/reports').glob('*/release-test-report.md')).read_text()
    assert f"| 基准提交 | `{'b' * 40}` |" in report
    assert '| 全量原因 | 包含不支持选测的路径 |' in report
    assert '| 变更文件 | backend/alembic/0013.py |' in report
    static = {'mode': 'static', 'severity': 'P3', 'base': 'b' * 40, 'paths': ['docs/example.md']}
    assert module.run_gates('a' * 40, '1.0.2', static)[0] == module.required_gates(static)[:-1]


def test_selected_release_gates_use_same_complete_diff(tmp_path, monkeypatch):
    import importlib.util
    import json
    from pathlib import Path

    spec = importlib.util.spec_from_file_location('release_selected_gates', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    commit = 'a' * 40
    paths = [f"frontend/src/workbench/preferences/{'目录' * 24}/{index},记录.tsx" for index in range(2100)]
    plan = {'mode': 'selected', 'base': 'b' * 40, 'paths': paths,
            'backend_paths': [*paths, 'backend/app/workbench/'],
            'frontend_paths': [*paths, 'frontend/src/workbench/']}
    gates = {name: args for name, _, args in module.gate_commands(plan, selection_dir=tmp_path)}
    assert gates['后端选测'][-2:] == ['--changed-paths-file', str(tmp_path / 'backend-paths.json')]
    assert 'CI=true' in gates['后端选测']
    assert 'HEIJIN_LOCAL_RELEASE=1' in gates['后端选测']
    assert f'TEST_CHANGED_PATHS_FILE={tmp_path / "frontend-paths.json"}' in gates['前端选测']
    assert gates['前端选测'][-2:] == ['run', 'test:changed']
    assert 'test:e2e:parallel' in gates['浏览器 E2E']
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    monkeypatch.setenv('TEST_CHANGED_PATHS', '过期输入')
    monkeypatch.setenv('TEST_CHANGED_PATHS_FILE', '过期路径')
    monkeypatch.setattr(module, 'git', lambda operation, *_: commit if operation == 'rev-parse' else '')
    monkeypatch.setattr(module, 'check_locks', lambda _env: None)
    monkeypatch.setattr(module, 'check_production_schema', lambda _env: 'c' * 64)
    executed = []

    def run_gate(_cwd, args, env):
        assert 'TEST_CHANGED_PATHS' not in env and 'TEST_CHANGED_PATHS_FILE' not in env
        if '--changed-paths-file' in args:
            path_file = Path(args[-1])
            assert json.loads(path_file.read_text(encoding='utf-8')) == plan['backend_paths']
            executed.append('backend')
        if args[-1] == 'test:changed':
            assert 'ERP_RELEASE_GATE=1' in args
            [path_file] = [Path(arg.removeprefix('TEST_CHANGED_PATHS_FILE='))
                           for arg in args if arg.startswith('TEST_CHANGED_PATHS_FILE=')]
            assert json.loads(path_file.read_text(encoding='utf-8')) == plan['frontend_paths']
            executed.append('frontend')
        return []

    monkeypatch.setattr(module, 'run_serial_gate', run_gate)
    assert module.run_gates(commit, '1.0.2', plan)[0] == module.required_gates(plan)[:-1]
    assert executed == ['backend', 'frontend']

    unit_gates = {name: args for name, _, args in module.gate_commands({'mode': 'unit', 'severity': 'P2', 'base': 'b' * 40, 'paths': ['docs/example.md']})}
    assert 'test:unit' in unit_gates['前端单元测试']
    assert 'tests/backend/unit' in unit_gates['后端单元测试']
    assert '浏览器 E2E' not in unit_gates


def test_release_diff_keeps_large_git_path_list_and_applies_risk_rules(monkeypatch):
    import importlib.util
    import json
    from pathlib import Path

    spec = importlib.util.spec_from_file_location('release_large_diff', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    base, candidate = 'b' * 40, 'a' * 40
    paths = sorted(f"frontend/src/workbench/preferences/{'报表' * 20}/{index:04d},统计.ts" for index in range(2200))
    assert len('\0'.join(paths).encode('utf-8')) > 131072

    def git_or_dry_run(args, **kwargs):
        if args[1] == 'merge-base':
            assert args[-2:] == [base, candidate]
            return subprocess.CompletedProcess(args, 0)
        if args[1] == 'diff':
            return subprocess.CompletedProcess(args, 0, ('\0'.join(paths) + '\0').encode('utf-8'))
        path_file = Path(args[-1])
        assert args[-2] == '--changed-paths-file'
        assert json.loads(path_file.read_text(encoding='utf-8')) == paths
        return subprocess.CompletedProcess(args, 0, '选测：workbench')

    monkeypatch.setattr(module.subprocess, 'run', git_or_dry_run)
    assert module.release_diff_paths(base, candidate) == paths
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['mode'] == 'selected'
    assert plan['paths'] == paths
    module.validate_test_plan(plan, candidate, {'commit': base})

    paths.insert(0, 'backend/alembic/versions/0001_baseline.py')
    plan = module.release_test_plan(candidate, {'commit': base})
    assert plan['severity'] == 'P0'
    assert 'backend/alembic/' in plan['reason']


def test_release_resume_reuses_only_passed_stages_and_retests_failed_scopes(tmp_path, monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_resume_contract', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    base, previous, current = 'b' * 40, 'c' * 40, 'a' * 40
    report = tmp_path / 'release-test-report.md'
    report.write_text(f'''| ERP 版本 | `1.4.3` |
| 风险等级 | P0 |
| 候选提交 | `{previous}` |
| 基准提交 | `{base}` |
| 后端全量 | 通过 |
| 前端全量 | 通过 |
| 浏览器 E2E | 失败 |
''')
    log = tmp_path / 'release.log'
    log.write_text(f'''线上版本: 1.4.2；候选版本: 1.4.3；提交: {previous}
==> 后端全量
3617 passed in 200s
==> 前端全量
      Tests  262 passed (262)
      Tests  297 passed (297)
 Test Files  87 passed (87)
      Tests  1695 passed (1695)
 Test Files  16 passed (16)
      Tests  178 passed (178)
==> 浏览器 E2E
Running 2 tests using 1 worker
[1/2] [chromium] › ../tests/e2e/cross/orders-lifecycle.spec.ts:1:1 › a
[2/2] [chromium] › ../tests/e2e/cross/orders-lifecycle.spec.ts:2:1 › b
  1 failed
    [chromium] › ../tests/e2e/cross/orders-lifecycle.spec.ts:1:1 › a
  1 did not run
  0 passed
Running 1 test using 1 worker
[1/1] [chromium] › ../tests/e2e/system/smoke.spec.ts:1:1 › c
  1 passed
Running 3 tests using 2 workers
  1 failed
    [chromium] › ../tests/e2e/cross/orders-lifecycle.spec.ts:1:1 › a
  1 did not run
  1 passed
全量测试报告：{report.resolve()}
''')
    paths = ['tests/e2e/system/smoke.spec.ts', 'tests/e2e/cross/orders-lifecycle.spec.ts', 'scripts/ops/local_release.py']
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: paths)
    plan = {'mode': 'full', 'severity': 'P0', 'base': base, 'paths': ['scripts/ops/local_release.py'], 'reason': '关键路径'}
    production = {'commit': base, 'version': '1.4.2'}
    evidence = module.resume_evidence(report, log, current, '1.4.3', production)
    original_log = log.read_text()
    skipped_log = original_log.replace('Running 3 tests', 'Running 4 tests').replace(
        '  1 passed\n全量测试报告', '  1 skipped\n  1 passed\n全量测试报告')
    log.write_text(skipped_log)
    with pytest.raises(ValueError, match='不允许跳过'):
        module.resume_evidence(report, log, current, '1.4.3', production)
    with monkeypatch.context() as mocked:
        live = {**production, "backend_image": "image-1"}
        same_run = original_log.replace("  1 did not run\n  1 passed", "  2 passed")
        log.write_text(f"续跑环境 SHA256: {module.resume_context(live)}\n" + same_run)
        retry = module.resume_evidence(report, log, previous, '1.4.3', live)
        assert retry["e2e_paths"] == ["tests/e2e/cross/orders-lifecycle.spec.ts:1"]
        with pytest.raises(ValueError, match="环境"):
            module.resume_evidence(report, log, previous, '1.4.3', {**live, "backend_image": "image-2"})
        mocked.setattr(module, "release_diff_paths", lambda *_: ["tests/e2e/system/smoke.spec.ts"])
        assert module.resume_evidence(report, log, current, '1.4.3', live)["e2e_paths"] == [
            "tests/e2e/cross/orders-lifecycle.spec.ts", "tests/e2e/system/smoke.spec.ts"]
        mocked.setattr(module, "release_diff_paths", lambda *_: ["backend/app/main.py"])
        with pytest.raises(ValueError, match="影响已通过阶段"):
            module.resume_evidence(report, log, current, '1.4.3', live)
    log.write_text(original_log.replace("3617 passed in", "3617 passed, 36 subtests passed in"))
    assert module.resume_evidence(report, log, current, '1.4.3', production)['commit'] == previous
    log.write_text(original_log.replace("3617 passed in", "3617 passed, 1 subtest failed in"))
    with pytest.raises(ValueError, match="缺少完整前后端测试结果"):
        module.resume_evidence(report, log, current, '1.4.3', production)
    log.write_text(original_log)
    with monkeypatch.context() as mocked:
        mocked.setattr(module, 'ROOT', tmp_path)
        saved = tmp_path / 'outputs/local-release/reports' / '1.4.3-candidate-20261218T100000Z-run'
        saved.mkdir(parents=True)
        saved_report = saved / report.name
        saved_log = saved / 'gate.log'
        saved_report.write_text(report.read_text().replace('| 浏览器 E2E | 失败 |', '| 浏览器 E2E | 通过 |'))
        saved_log.write_text(
            original_log.split('==> 浏览器 E2E')[0]
            + f'==> 浏览器 E2E\nRunning 3 tests using 2 workers\n  3 passed\n全量测试报告：{saved_report}\n'
        )
        mocked.setattr(module, 'release_diff_paths', lambda *_: [])
        reused_all = module.find_resume_evidence(current, '1.4.3', production)
        assert reused_all is not None
        assert reused_all['e2e_paths'] == []
        assert module.find_resume_evidence(current, '1.4.3', {**production, 'commit': 'd' * 40}) is None
    assert evidence['commit'] == previous
    assert evidence['e2e_paths'] == ['tests/e2e/cross/orders-lifecycle.spec.ts', 'tests/e2e/system/smoke.spec.ts']
    resumed = {**plan, 'resume': evidence}
    commands = {name: args for name, _, args in module.gate_commands(resumed)}
    assert 'test:e2e:parallel' not in commands['浏览器 E2E']
    assert 'cross/orders-lifecycle.spec.ts' in commands['浏览器 E2E']
    module.validate_resume_evidence(resumed, current, '1.4.3', production)
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    monkeypatch.delenv('HEIJIN_RELEASE_PARALLEL', raising=False)
    monkeypatch.setattr(module, 'check_locks', lambda _: None)
    monkeypatch.setattr(module, 'check_production_schema', lambda _: 'd' * 64)
    monkeypatch.setattr(module, 'git', lambda operation, *_: current if operation == 'rev-parse' else '')
    executed = []
    monkeypatch.setattr(module, 'run_serial_gate', lambda cwd, args, env: executed.append(args) or [])
    passed, _ = module.run_gates(current, '1.4.3', resumed, production_version='1.4.2')
    assert '后端全量' in passed and '前端全量' in passed and '浏览器 E2E' in passed
    assert not any('test:full:all' in command or 'ci' in command for command in executed)
    assert any('test:e2e' in command for command in executed)
    generated_path = next((tmp_path / 'outputs/local-release/reports').glob(f'1.4.3-{current[:12]}-*/release-test-report.md'))
    captured = generated_path.with_name('gate.log').read_text()
    assert f'提交: {current}' in captured and f'全量测试报告：{generated_path}' in captured
    generated = generated_path.read_text()
    assert '| 后端全量 | 复用通过 |' in generated
    assert '| 前端全量 | 复用通过 |' in generated
    assert '| 浏览器 E2E | 通过 |' in generated
    log.write_text(log.read_text() + 'tampered')
    with pytest.raises(ValueError):
        module.validate_resume_evidence(resumed, current, '1.4.3', production)
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: None)
    with pytest.raises(ValueError, match='差异'):
        module.resume_evidence(report, log, current, '1.4.3', production)
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['tests/e2e/support/party-selection.ts'])
    with pytest.raises(ValueError, match='公共代码'):
        module.resume_evidence(report, log, current, '1.4.3', production)
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['backend/app/finance/unsafe.py'])
    with pytest.raises(ValueError):
        module.resume_evidence(report, log, current, '1.4.3', production)


def test_browser_resume_binds_previous_scope_and_retests_failed_specs(tmp_path, monkeypatch):
    import importlib.util
    import json
    spec = importlib.util.spec_from_file_location('release_browser_resume_contract', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    previous, current, base = 'c' * 40, 'a' * 40, 'b' * 40
    original = {'commit': 'd' * 40, 'report_sha256': 'e' * 64, 'log_sha256': 'f' * 64,
                'e2e_paths': ['tests/e2e/cross/orders-lifecycle.spec.ts', 'tests/e2e/system/smoke.spec.ts']}
    report = tmp_path / 'release-test-report.md'
    report.write_text(f'''| ERP 版本 | `1.4.3` |
| 风险等级 | P0 |
| 候选提交 | `{previous}` |
| 基准提交 | `{base}` |
| 复用提交 | `{original['commit']}` |
| 复用报告 SHA256 | `{original['report_sha256']}` |
| 复用日志 SHA256 | `{original['log_sha256']}` |
| 开始时间 | 2026-12-10T21:00:00+00:00 |
| 结束时间 | 2026-12-10T21:05:00+00:00 |
| 后端全量 | 复用通过 |
| 前端全量 | 复用通过 |
| 浏览器 E2E | 失败 |
''')
    log = tmp_path / 'browser.log'
    log.write_text(f'线上版本: 1.4.2；候选版本: 1.4.3；提交: {previous}\n==> 浏览器 E2E\n  1 failed\n  1 passed\n全量测试报告：{report.resolve()}\n')
    result = tmp_path / 'playwright.json'
    result.write_text(json.dumps({'config': {'argv': ['playwright', 'test', 'cross/orders-lifecycle.spec.ts', 'system/smoke.spec.ts']},
        'stats': {'expected': 1, 'unexpected': 1, 'skipped': 0, 'flaky': 0, 'startTime': '2026-12-10T21:01:00Z', 'duration': 2000},
        'suites': [
            {'file': 'cross/orders-lifecycle.spec.ts', 'specs': [{'tests': [{'status': 'unexpected', 'results': [{'status': 'failed'}]}]}]},
            {'file': 'system/smoke.spec.ts', 'specs': [{'tests': [{'status': 'expected', 'results': [{'status': 'passed'}]}]}]},
        ]}))
    monkeypatch.setattr(module, 'release_diff_paths', lambda old, new: ['tests/e2e/cross/orders-lifecycle.spec.ts', 'scripts/ops/local_release.py'])
    evidence = module.browser_resume_evidence(report, log, result, current, '1.4.3', {'commit': base, 'version': '1.4.2'}, original)
    assert evidence['commit'] == previous
    assert evidence['e2e_paths'] == ['tests/e2e/cross/orders-lifecycle.spec.ts']
    data = json.loads(result.read_text())
    data['stats'].update(expected=2, unexpected=0)
    data['suites'][0]['specs'][0]['tests'][0] = {'status': 'expected', 'results': [{'status': 'passed'}]}
    result.write_text(json.dumps(data))
    report.write_text(report.read_text().replace('| 浏览器 E2E | 失败 |', '| 浏览器 E2E | 通过 |'))
    log.write_text(log.read_text().replace('  1 failed\n  1 passed', '  2 passed'))
    passed = module.browser_resume_evidence(
        report, log, result, previous, '1.4.3', {'commit': base, 'version': '1.4.2'}, original,
    )
    assert passed['e2e_paths'] == []
    data['stats']['skipped'] = 1
    result.write_text(json.dumps(data))
    with pytest.raises(ValueError):
        module.browser_resume_evidence(report, log, result, current, '1.4.3', {'commit': base, 'version': '1.4.2'}, original)


def test_release_diff_uses_ancestor_and_includes_both_sides_of_rename(tmp_path, monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_git_diff', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=tmp_path, text=True).strip()
    git('init', '-q')
    git('config', 'user.email', 'test@example.invalid')
    git('config', 'user.name', 'Test')
    (tmp_path / 'old').write_text('test')
    git('add', 'old')
    git('commit', '-qm', 'base')
    base = git('rev-parse', 'HEAD')
    git('mv', 'old', 'new')
    git('commit', '-qm', 'rename')
    head = git('rev-parse', 'HEAD')
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    assert module.release_diff_paths(base, head) == ['new', 'old']
    assert module.release_diff_paths(head, base) is None


def test_release_versions_report_pc_and_h5_with_unknown_baseline(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_versions', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    def fake_git(*args):
        if args[0] == 'ls-tree':
            return 'frontend/VERSION' if args[2] == 'a' * 40 else ''
        assert args[0] == 'show'
        return {'a' * 40 + ':frontend/H5/VERSION': '1.0.2', 'b' * 40 + ':frontend/H5/VERSION': '1.0.1',
                'a' * 40 + ':frontend/VERSION': '1.3.1'}[args[1]]
    monkeypatch.setattr(module, 'git', fake_git)
    result = module.release_versions('a' * 40, '1.3.2', {'version': '1.3.1', 'commit': 'b' * 40})
    assert result == {'pc_before': '1.3.1', 'pc_after': '1.3.1', 'h5_before': '1.0.1', 'h5_after': '1.0.2'}
    assert module.release_versions('a' * 40, '1.3.2', {'version': '1.3.1'})['h5_before'] is None


def test_release_runs_full_e2e_with_isolated_parallel_entry():
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_parallel_e2e', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    commands = {name: args for name, _, args in module.gate_commands()}
    assert commands['浏览器 E2E'] == ['npm', 'run', 'test:e2e:parallel']


def test_push_dev_uses_fixed_candidate_and_safe_transport(tmp_path, monkeypatch):
    """本地裸库实测快进、重复执行及脏工作区阻断，不访问 GitHub。"""
    import importlib.util
    spec = importlib.util.spec_from_file_location('push_dev_contract', PROJECT_ROOT / 'scripts/ops/push_dev.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    remote, repo = tmp_path / 'remote.git', tmp_path / 'repo'
    subprocess.run(['git', 'init', '--bare', str(remote)], check=True, capture_output=True)
    subprocess.run(['git', 'init', '-b', 'dev', str(repo)], check=True, capture_output=True)
    def git(*args):
        return subprocess.check_output(['git', '-C', str(repo), *args], text=True).strip()
    git('config', 'user.name', 'Release Test')
    git('config', 'user.email', 'release@example.invalid')
    git('remote', 'add', 'origin', str(remote))
    (repo / 'VERSION').write_text('1.0.0\n')
    git('add', 'VERSION'); git('commit', '-m', 'baseline'); git('push', 'origin', 'dev')
    (repo / 'VERSION').write_text('1.0.1\n')
    git('commit', '-am', 'candidate')
    candidate = git('rev-parse', 'HEAD')
    assert module.push_dev(repo, dry_run=True) == 0
    assert git('ls-remote', 'origin', 'refs/heads/dev').split()[0] != candidate
    original = module.run_push
    calls = []
    def disconnected_once(root, commit, dry_run):
        calls.append(commit)
        if len(calls) == 1:
            return 1
        return original(root, commit, dry_run)
    monkeypatch.setattr(module, 'run_push', disconnected_once)
    assert module.push_dev(repo) == 0
    assert calls == [candidate, candidate]
    assert git('ls-remote', 'origin', 'refs/heads/dev').split()[0] == candidate
    assert module.push_dev(repo) == 0
    assert '--force' not in module.push_command(candidate, False)
    assert 'http.version=HTTP/1.1' in module.push_command(candidate, False)
    assert '--progress' in module.push_command(candidate, False)
    (repo / 'untracked').write_text('preserve me')
    with pytest.raises(ValueError, match='未提交'):
        module.push_dev(repo)


@pytest.mark.parametrize('outcome', ['accepted', 'remote_changed', 'failed', 'local_changed'])
def test_push_dev_checks_remote_after_uncertain_upload(monkeypatch, outcome):
    import importlib.util
    spec = importlib.util.spec_from_file_location('push_dev_uncertain', PROJECT_ROOT / 'scripts/ops/push_dev.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    candidate, baseline, other = 'a' * 40, 'b' * 40, 'c' * 40
    commands, checks = [], []
    def read(_root, *args):
        head = other if outcome == 'local_changed' and len(checks) >= 2 else candidate
        return {'branch': 'dev', 'status': '', 'rev-parse': head, 'merge-base': ''}[args[0]]
    monkeypatch.setattr(module, 'read_git', read)
    states = iter([baseline, candidate if outcome in {'accepted', 'local_changed'} else other if outcome == 'remote_changed' else baseline, baseline])
    def remote(_root):
        checks.append(True)
        return next(states)
    monkeypatch.setattr(module, 'remote_commit', remote)
    monkeypatch.setattr(module, 'run_push', lambda _root, commit, dry: commands.append(commit) or 1)
    if outcome == 'accepted':
        assert module.push_dev() == 0
        assert commands == [candidate]
    elif outcome == 'local_changed':
        with pytest.raises(ValueError, match='候选提交或工作区变化'):
            module.push_dev()
        assert commands == [candidate]
    elif outcome == 'remote_changed':
        with pytest.raises(ValueError, match='远端 dev 已变化'):
            module.push_dev()
        assert commands == [candidate]
    else:
        with pytest.raises(RuntimeError, match='连续失败'):
            module.push_dev()
        assert commands == [candidate, candidate]


def test_push_dev_timeout_terminates_upload_process_group(monkeypatch, tmp_path):
    import importlib.util
    spec = importlib.util.spec_from_file_location('push_dev_timeout', PROJECT_ROOT / 'scripts/ops/push_dev.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    waits, killed = [], []
    class Process:
        pid = 12345
        def wait(self, timeout=None):
            waits.append(timeout)
            if len(waits) == 1:
                raise subprocess.TimeoutExpired('git push', timeout)
            return -15
    monkeypatch.setattr(module.subprocess, 'Popen', lambda *args, **kwargs: Process())
    monkeypatch.setattr(module.os, 'killpg', lambda pid, sig: killed.append((pid, sig)))
    with pytest.raises(subprocess.TimeoutExpired):
        module.run_push(tmp_path, 'a' * 40, False)
    assert waits == [600, 5]
    assert killed == [(12345, module.signal.SIGTERM)]


def test_release_unit_only_changes_run_exact_files_without_unrelated_suites(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_test_only', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    path = 'tests/backend/unit/customers/wechat/test_collector.py'
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: [path, 'VERSION'])
    plan = module.release_test_plan('a'*40, {'commit':'b'*40})
    assert plan['severity'] == 'P2' and plan['test_only'] is True
    commands = {name: args for name, _, args in module.gate_commands(plan)}
    assert path in commands['后端选测']
    assert '前端单元测试' not in commands and '前端选测' not in commands and '浏览器 E2E' not in commands
    assert '前端类型检查' in commands and '迁移基线' in commands
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: [path, 'backend/app/finance/overview/balances.py'])
    assert module.release_test_plan('a'*40, {'commit':'b'*40})['severity'] == 'P0'


@pytest.mark.parametrize('parallel', [False, True])
@pytest.mark.parametrize('relocate', [False, True])
def test_stage_cache_reuses_each_passed_check_after_another_fails(tmp_path, monkeypatch, parallel, relocate):
    import importlib.util
    from collections import Counter
    from types import SimpleNamespace
    spec = importlib.util.spec_from_file_location('release_stage_resume', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '1' if parallel else '0')
    monkeypatch.setenv('HEIJIN_RELEASE_GATE_CACHE_DIR', str(tmp_path / 'cache'))
    monkeypatch.setenv('CODEX_TOOL_CALL_ID', 'first-invocation')
    monkeypatch.setattr(module, 'git', lambda op, *_: 'a'*40 if op == 'rev-parse' else '')
    monkeypatch.setattr(module, 'check_locks', lambda _: None)
    calls = Counter()
    fail_refresh = []
    def drill(_env):
        calls['演练'] += 1
        return 'd'*64
    monkeypatch.setattr(module, 'check_production_schema', drill)
    plan = {'mode':'static','severity':'P3','base':'b'*40,'paths':['docs/example.md']}
    commands = {tuple(args): name for name, _, args in module.gate_commands(plan)}
    guard_dirs = []
    def execute(_cwd, args, _env):
        assert 'CODEX_TOOL_CALL_ID' not in _env
        title = commands[tuple(args)]
        if title in {"前端类型检查", "前端生产构建"}:
            guard_dirs.append(_env["HEIJIN_UI_GUARD_DIR"])
        else:
            assert "HEIJIN_UI_GUARD_DIR" not in _env
        calls[title] += 1
        if title == '后端静态检查' and fail_refresh:
            fail_refresh.pop()
            raise subprocess.CalledProcessError(2, args)
        if title == '前端类型检查' and calls[title] == 1:
            raise subprocess.CalledProcessError(1, args)
        return []
    monkeypatch.setattr(module, 'run_serial_gate', execute)
    def start(cwd, args, env):
        try:
            execute(cwd, args, env)
            code = 0
        except subprocess.CalledProcessError:
            code = 1
        return SimpleNamespace(args=args, poll=lambda: code)
    monkeypatch.setattr(module, 'start_parallel_gate', start)
    monkeypatch.setattr(module, 'finish_gate_output', lambda _: [])
    monkeypatch.setattr(module, 'stop_parallel_gates', lambda _: None)
    with pytest.raises(subprocess.CalledProcessError):
        module.run_gates('a'*40, '1.2.3', plan, production_version='1.2.2')
    if relocate:
        next_root = tmp_path / 'next-checkout'
        next_root.mkdir()
        monkeypatch.setattr(module, 'ROOT', next_root)
        commands = {tuple(args): name for name, _, args in module.gate_commands(plan)}
    monkeypatch.setenv('CODEX_TOOL_CALL_ID', 'next-invocation')
    for _ in range(2):
        module.run_gates('a'*40, '1.2.3', plan, production_version='1.2.2')
    assert calls['后端静态检查'] == 1
    assert calls['前端类型检查'] == 2
    for title in ('全局无环', '文件命名'):
        assert calls[title] == 1
        assert title in plan['stage_cache']
    # 首次类型检查失败，第二批类型检查与构建共用目录，第三批即使复用类型检查也必须隔离。
    first, second, build, next_build = guard_dirs
    assert second == build and len({first, second, next_build}) == 3
    assert calls['前端生产构建'] == calls['演练'] == 2
    assert plan['stage_cache']
    clean_plan = {k:v for k,v in plan.items() if k != 'stage_cache'}
    monkeypatch.setattr(module, 'release_test_plan', lambda *_: clean_plan)
    module.validate_test_plan(plan, 'a'*40, {'commit':'b'*40}, '1.2.3')
    plan['fresh_checks'] = True
    module.run_gates('a'*40, '1.2.3', plan, production_version='1.2.2')
    assert calls['后端静态检查'] == 2 and calls['前端类型检查'] == 3
    fail_refresh.append(True)
    with pytest.raises(subprocess.CalledProcessError):
        module.run_gates('a'*40, '1.2.3', plan, production_version='1.2.2')
    plan.pop('fresh_checks')
    module.run_gates('a'*40, '1.2.3', plan, production_version='1.2.2')
    assert calls['后端静态检查'] == 4  # 新一次失败不能被更早的通过记录覆盖。


def test_release_import_risk_keeps_p0_without_global_regression(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_import_impact', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    paths = ['backend/app/finance/payroll/importing/service.py', 'backend/app/finance/studio_import/service.py',
             'frontend/src/shared/api/payrollImport.api.ts', 'frontend/src/settings/imports/PayrollImportPanel.tsx']
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: paths)
    observed = []
    monkeypatch.setattr(module, 'backend_selection_understood', lambda values: observed.extend(values) or True)
    plan = module.release_test_plan('a' * 40, {'commit': 'b' * 40})
    assert plan['severity'] == 'P0' and plan['mode'] == 'selected'
    assert plan['impact_scope'] == 'module'
    assert 'backend/app/finance/payroll/' in observed and 'backend/app/finance/cashflow/' in observed
    assert 'frontend/src/shared/api/payrollImport.api.ts' not in observed
    assert 'frontend/src/settings/imports/' in plan['frontend_paths']
    assert not any(path.startswith('frontend/src/shared/') for path in plan['frontend_paths'])
    assert 'tests/e2e/finance/transfer-and-installment.spec.ts' in plan['e2e_paths']
    assert 'tests/e2e/settings/order-import.spec.ts' in plan['e2e_paths']
    assert plan['e2e_core'] and '@core' in plan['e2e_grep']
    assert not any('wechat' in path or 'visual.spec' in path for path in plan['e2e_paths'])
    impact = module.release_impact_module()
    for name in ("__init__", "router", "workbook", "service"):
        source = f"backend/app/finance/payroll/importing/{name}.py"
        assert impact.import_source(source)
        assert impact.dependency_paths([source]) == ["backend/app/finance/payroll/"]
    assert not impact.import_source("backend/app/finance/payroll/importing/unknown.py")
    monkeypatch.setattr(impact, 'registry_only', lambda *args: args[-1] == 'tests/config/catalog.py')
    monkeypatch.setattr(module, 'release_impact_module', lambda: impact)
    paths.append('tests/config/catalog.py')
    assert module.release_test_plan('a' * 40, {'commit': 'b' * 40})['mode'] == 'selected'
    paths.pop()
    for shared in ('backend/app/finance/overview/balances.py', 'backend/app/finance/cashflow/writes/create.py',
                   'backend/app/core/security.py', 'frontend/src/shared/api/client.ts', 'backend/alembic/versions/0019.py'):
        monkeypatch.setattr(module, 'release_diff_paths', lambda *_, extra=shared: [*paths, extra])
        assert module.release_test_plan('a' * 40, {'commit': 'b' * 40})['mode'] == 'full'
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: paths)
    assert module.release_test_plan('a' * 40, {})['mode'] == 'full'


def test_release_registry_scope_requires_actual_ast_proof(tmp_path):
    import importlib.util
    spec = importlib.util.spec_from_file_location('impact_registry', PROJECT_ROOT / 'scripts/ops/release/impact_scope.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    subprocess.run(['git', 'init', '-q', str(tmp_path)], check=True)
    path = tmp_path / 'backend/app/finance/router.py'
    path.parent.mkdir(parents=True)
    baseline = 'from fastapi import APIRouter\nrouter = APIRouter()\n'
    def commit(text):
        path.write_text(text)
        subprocess.run(['git', 'add', '--', str(path.relative_to(tmp_path))], cwd=tmp_path, check=True)
        subprocess.run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'fixture'], cwd=tmp_path, check=True)
        return subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=tmp_path, text=True).strip()
    old = commit(baseline)
    registered = baseline + 'from app.finance.payroll.importing.router import router as payroll_import_router\nrouter.include_router(payroll_import_router)\n'
    new = commit(registered)
    assert module.registry_only(tmp_path, old, new, 'backend/app/finance/router.py')
    unsafe = commit(registered.replace('APIRouter()', 'APIRouter(dependencies=[])'))
    assert not module.registry_only(tmp_path, old, unsafe, 'backend/app/finance/router.py')
    assert not module.registry_only(tmp_path, 'f' * 40, new, 'backend/app/finance/router.py')

    path = tmp_path / 'tests/config/catalog.py'
    path.parent.mkdir(parents=True)
    old = commit('BACKEND_FILE_TO_FUNC: dict[str, str] = {"old.py": "D01"}\n')
    new = commit('BACKEND_FILE_TO_FUNC: dict[str, str] = {"old.py": "D01", "new.py": "D02"}\n')
    assert module.registry_only(tmp_path, old, new, 'tests/config/catalog.py')
    changed = commit('BACKEND_FILE_TO_FUNC: dict[str, str] = {"old.py": "D02", "new.py": "D02"}\n')
    assert not module.registry_only(tmp_path, old, changed, 'tests/config/catalog.py')
    removed = commit('BACKEND_FILE_TO_FUNC: dict[str, str] = {"new.py": "D02"}\n')
    assert not module.registry_only(tmp_path, old, removed, 'tests/config/catalog.py')


def test_resource_api_scope_traces_ast_consumers_and_rejects_global_or_unknown(tmp_path):
    import json
    script = PROJECT_ROOT / 'frontend/scripts/testing/business-api-impact.mjs'
    target = tmp_path / 'frontend/src/shared/api/sample.api.ts'
    target.parent.mkdir(parents=True)
    target.write_text('export const value = 1;')
    consumer = tmp_path / 'frontend/src/settings/imports/Sample.tsx'
    consumer.parent.mkdir(parents=True)
    consumer.write_text('import {value} from "@/shared/api/sample.api"; export const x = value;')
    def resolve():
        return json.loads(subprocess.check_output(['node', str(script), str(tmp_path), 'frontend/src/shared/api/sample.api.ts'], text=True))
    assert resolve() == {'domains': ['settings'], 'consumers': ['frontend/src/settings/imports/Sample.tsx']}
    other = tmp_path / 'frontend/src/finance/Sample.tsx'
    other.parent.mkdir(parents=True)
    other.write_text('export {value} from "@/shared/api/sample.api";')
    assert resolve()['domains'] == ['finance', 'settings']
    app = tmp_path / 'frontend/src/main.tsx'
    app.write_text('import {value} from "@/shared/api/sample.api";')
    assert resolve() is None
    app.unlink()
    consumer.write_text('const target = "something"; import(target);')
    assert resolve() is None
    consumer.write_text('import {value} from "@/shared/api/sample.api";')
    target.unlink()
    assert resolve() is None


def test_finance_module_scope_excludes_shared_write_and_preserves_dependencies(monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_finance_impact', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'backend_selection_understood', lambda _: True)
    for path in ('backend/app/finance/deposits/reading.py', 'backend/app/finance/payroll/reading.py',
                 'backend/app/finance/reconciliation/reading.py', 'frontend/src/finance/payroll/PayrollPanel.tsx'):
        monkeypatch.setattr(module, 'release_diff_paths', lambda *_, p=path: [p])
        plan = module.release_test_plan('a' * 40, {'commit': 'b' * 40})
        assert plan['mode'] == 'selected' and plan['severity'] == 'P0', plan
        assert 'backend/app/finance/cashflow/writes/' in plan['backend_paths']
        assert 'frontend/src/operations/' in plan['frontend_paths']
        assert plan['e2e_core'] == path.startswith('frontend/')
        assert 'tests/e2e/cross/finance-write-ui.spec.ts' in plan['e2e_paths']
    for path in ('backend/app/finance/payroll/items.py', 'backend/app/finance/payroll/projects.py',
                 'backend/app/finance/payroll/disbursement.py',
                 'backend/app/finance/payroll/assembly.py', 'backend/app/finance/payroll/periods.py', 'backend/app/finance/payroll/order_locks.py',
                 'backend/app/finance/cashflow/writes/create.py', 'backend/app/finance/overview/balances.py'):
        monkeypatch.setattr(module, 'release_diff_paths', lambda *_, p=path: [p])
        assert module.release_test_plan('a' * 40, {'commit': 'b' * 40})['mode'] == 'full'


def _candidate_preflight_fixture(tmp_path):
    import importlib.util
    path = PROJECT_ROOT / 'scripts/ops/release/candidate_preflight.py'
    spec = importlib.util.spec_from_file_location('candidate_preflight_test', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=tmp_path, text=True).strip()
    git('init', '-q', '-b', 'dev')
    git('config', 'user.name', 'Release test')
    git('config', 'user.email', 'release@example.invalid')
    def commit(filename):
        (tmp_path / filename).write_text(filename)
        git('add', '--', filename)
        git('-c', 'commit.gpgsign=false', 'commit', '-qm', filename)
        return git('rev-parse', 'HEAD')
    base = commit('base.txt')
    remote = commit('production.txt')
    git('checkout', '-q', '--detach', base)
    source = commit('selected.txt')
    return module, git, base, remote, source


def test_release_preflight_detects_divergence_without_touching_parallel_files(tmp_path):
    module, git, base, remote, source = _candidate_preflight_fixture(tmp_path)
    parallel = tmp_path / 'parallel.txt'
    parallel.write_text('keep unchanged')
    before = git('status', '--porcelain')
    result = module.inspect_candidate(tmp_path, source, remote, {'version': '1.7.4', 'commit': remote})
    assert result['source_commit'] == source
    assert result['production_in_source'] == result['remote_in_source'] == 'diverged'
    assert result['production_in_remote'] == 'ancestor'
    assert result['suggested_patch_version'] == '1.7.5'
    assert '仅重放指定提交' in result['recommendation']
    assert git('status', '--porcelain') == before and parallel.read_text() == 'keep unchanged'
    with pytest.raises(ValueError, match='未包含线上提交'):
        module.require_production_base(tmp_path, {'commit': remote}, source)
    module.require_production_base(tmp_path, {'commit': base}, source)


def test_release_preflight_reuses_valid_base_and_does_not_guess_missing_history(tmp_path):
    module, git, base, remote, source = _candidate_preflight_fixture(tmp_path)
    ready = module.inspect_candidate(tmp_path, remote, remote, {'version': '1.7.4', 'commit': base})
    assert ready['production_in_source'] == ready['remote_in_source'] == 'ancestor'
    assert '无需重建隔离目录' in ready['recommendation']
    missing = module.inspect_candidate(tmp_path, source, 'f' * 40, {'version': '1.7.4', 'commit': base})
    assert missing['remote_in_source'] == missing['production_in_remote'] == 'unknown'
    assert '先获取缺失基准' in missing['recommendation']
    with pytest.raises(ValueError, match='对象不可核验'):
        module.require_production_base(tmp_path, {'commit': 'f' * 40}, source)
    module.require_production_base(tmp_path, {'commit': ''}, source)
    unknown_online = module.inspect_candidate(tmp_path, source, remote, {'version': '1.7.4', 'commit': ''})
    assert unknown_online['production_in_source'] == 'unknown'
    assert '回退全量' in unknown_online['recommendation']
    with pytest.raises(ValueError, match='指定提交不存在'):
        module.inspect_candidate(tmp_path, '--not-a-revision', remote, {'commit': base})
    with pytest.raises(ValueError, match='远端 dev 提交格式无效'):
        module.inspect_candidate(tmp_path, source, '--invalid', {'commit': base})


def test_release_plan_skips_candidate_setup_tests_build_and_deploy(monkeypatch, capsys):
    import importlib.util
    from types import SimpleNamespace
    spec = importlib.util.spec_from_file_location('release_plan_main', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    source, remote = 'a' * 40, 'b' * 40
    production = {'version': '1.7.4', 'commit': remote}
    events = []
    monkeypatch.setattr(module.sys, 'argv', ['local_release.py', 'plan', '--source-commit', source])
    monkeypatch.setattr(module, 'select_production_route', lambda *_: production)
    monkeypatch.setattr(module, 'call', lambda args, **kwargs: events.append(args) or remote + '\trefs/heads/dev')
    def inspect(root, target, upstream, live):
        assert (target, upstream, live) == (source, remote, production)
        return {'source_commit': target, 'production_version': '1.7.4'}
    monkeypatch.setattr(module, 'candidate_preflight_module', lambda: SimpleNamespace(inspect_candidate=inspect))
    def forbidden(*args, **kwargs):
        raise AssertionError('plan must not prepare or deploy')
    for name in ['candidate_state', 'run_gates', 'build_package', 'deploy_package']:
        monkeypatch.setattr(module, name, forbidden)
    assert module.main() == 0
    assert events == [['git', 'ls-remote', '--exit-code', 'origin', 'refs/heads/dev']]
    assert source in capsys.readouterr().out


@pytest.mark.parametrize('args', [
    ['prepare', '--source-commit', 'HEAD'], ['plan', '--no-resume'], ['plan', 'some-bundle'],
])
def test_release_preflight_invalid_options_fail_before_network(monkeypatch, args):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_plan_invalid', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module.sys, 'argv', ['local_release.py', *args])
    def forbidden(*_):
        raise AssertionError('invalid options must not connect to production')
    monkeypatch.setattr(module, 'select_production_route', forbidden)
    with pytest.raises(SystemExit) as stopped:
        module.main()
    assert stopped.value.code == 2


def test_candidate_state_rejects_old_production_base_before_release_preparation(monkeypatch, tmp_path):
    import importlib.util
    preflight, git, base, production_commit, source = _candidate_preflight_fixture(tmp_path)
    spec = importlib.util.spec_from_file_location('candidate_state_base_guard', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'ROOT', tmp_path)
    monkeypatch.setattr(module, 'candidate_preflight_module', lambda: preflight)
    def candidate_git(*args):
        values = {('branch', '--show-current'): 'dev', ('rev-parse', 'HEAD'): source,
                  ('status', '--porcelain', '--untracked-files=normal'): '',
                  ('show', f'{source}:VERSION'): '1.7.5'}
        assert args in values, 'must stop before reading pending record'
        return values[args]
    monkeypatch.setattr(module, 'git', candidate_git)
    monkeypatch.setattr(module, 'call', lambda *_args, **_kwargs: source + '\trefs/heads/dev')
    with pytest.raises(ValueError, match='未包含线上提交'):
        module.candidate_state({'version': '1.7.4', 'commit': production_commit})


@pytest.mark.parametrize('changed_side', ['frontend', 'backend'])
def test_release_selected_skips_only_unaffected_side_tests_and_keeps_gates(changed_side):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_unaffected_side', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    path = 'frontend/src/customers/CustomersPage.tsx' if changed_side == 'frontend' else 'backend/app/customers/shared/list_filters.py'
    plan = {'mode': 'selected', 'paths': [path], 'backend_paths': [path], 'frontend_paths': [path],
            'e2e_mode': 'selected', 'e2e_paths': ['tests/e2e/settings/auth/auth-login.spec.ts']}
    gates = module.gate_commands(plan)
    titles = {title for title, _, _ in gates}
    assert ('前端选测' in titles) == (changed_side == 'frontend')
    assert ('后端选测' in titles) == (changed_side == 'backend')
    assert {'后端静态检查', '导入分层', '共享层检查', '迁移基线', '前端类型检查', '前端生产构建', '浏览器 E2E'} <= titles
    assert {'全局无环', '文件命名'} <= titles
    assert '线上结构恢复演练' in module.required_gates(plan)
    contract = {**plan, 'frontend_paths': ['backend/app/customers/router.py']}
    assert '前端选测' in {title for title, _, _ in module.gate_commands(contract)}
    # 声明实际跨端消费者后，两个实现各自的测试必须恢复。
    plan['backend_paths'] = ['backend/app/customers/shared/list_filters.py']
    plan['frontend_paths'] = ['frontend/src/customers/']
    titles = {title for title, _, _ in module.gate_commands(plan)}
    assert {'前端选测', '后端选测'} <= titles
    # 未知路径不得据此省略测试，更不能缩小全量。
    plan['backend_paths'] = plan['frontend_paths'] = ['unknown/path']
    assert {'前端选测', '后端选测'} <= {title for title, _, _ in module.gate_commands(plan)}
    plan['backend_paths'] = plan['frontend_paths'] = []
    assert {'前端选测', '后端选测'} <= {title for title, _, _ in module.gate_commands(plan)}
    full = {title for title, _, _ in module.gate_commands({'mode': 'full', 'paths': [path]})}
    assert {'前端全量', '后端全量', '浏览器 E2E'} <= full


@pytest.mark.parametrize('path,expected', [
    ('frontend/src/customers/shared/list/CustomerListSearch.tsx', {'前端选测'}),
    ('backend/app/customers/shared/list_filters.py', {'后端选测'}),
    ('backend/app/shared/orders/order_amounts.py', {'前端全量', '后端全量'}),
])
def test_release_actual_selection_and_bundle_gate_validation_stay_consistent(monkeypatch, path, expected):
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_selection_gate_parity', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, 'release_diff_paths', lambda *_: [path])
    monkeypatch.setattr(module, 'backend_selection_understood', lambda _: True)
    production = {'commit': 'b' * 40}
    plan = module.release_test_plan('a' * 40, production)
    module.validate_test_plan(plan, 'a' * 40, production)
    if plan.get('e2e_mode') == 'selected':
        with pytest.raises(ValueError):
            module.validate_test_plan({**plan, 'e2e_grep': '@core'}, 'a' * 40, production)
    titles = {title for title, _, _ in module.gate_commands(plan)}
    suites = titles & {'前端选测', '后端选测', '前端全量', '后端全量'}
    assert suites == expected
    assert titles | {'依赖锁文件一致性', '线上结构恢复演练', '镜像架构和内容'} == set(module.required_gates(plan))
    assert {'前端生产构建', '前端类型检查', '迁移基线', '浏览器 E2E'} <= titles


def test_incremental_files_dry_run_and_fingerprint(tmp_path, monkeypatch, capsys):
    """默认只预检，文件变化后旧摘要不能触发 SSH。"""
    import json
    monkeypatch.syspath_prepend(str(PROJECT_ROOT / "scripts/ops"))
    import incremental_release as cli

    (tmp_path / "page.js").write_text("first")
    manifest = tmp_path / "plan.json"
    manifest.write_text(json.dumps({
        "project": "/opt/demo", "service": "web", "mount": "/app",
        "image": "sha256:" + "a" * 64, "probe": "https://example.org/",
        "files": {"page.js": "page.js"}, "previous": {"page.js": None},
    }))
    original = subprocess.run
    def offline(cmd, **kwargs):
        assert cmd[0] == "git"
        return original(cmd, **kwargs)
    monkeypatch.setattr(subprocess, "run", offline)
    monkeypatch.setattr(sys, "argv", ["incremental_release", "files", "--manifest", str(manifest)])
    assert cli.main() == 0
    plan, _ = json.JSONDecoder().raw_decode(capsys.readouterr().out)
    (tmp_path / "page.js").write_text("second")
    sys.argv.extend(["--apply", plan["fingerprint"]])
    with pytest.raises(SystemExit) as err:
        cli.main()
    assert err.value.code == 2


def test_incremental_files_reject_drift_and_restore_on_failure(tmp_path, monkeypatch):
    """已变动的线上文件拒绝覆盖，验收失败还原原件并移除新增文件。"""
    import base64
    import json
    monkeypatch.syspath_prepend(str(PROJECT_ROOT / "scripts/ops/release"))
    import apply_files as runner

    root = tmp_path / "app"
    root.mkdir()
    page = root / "index.html"
    page.write_bytes(b"previous")
    history = tmp_path / "history"
    files = {key: {"content": base64.b64encode(data).decode(), "sha256": runner.digest(data)}
             for key, data in [("index.html", b"new"), ("assets/new.js", b"module")]}
    plan = {"files": files, "mount": "/app", "previous": {"index.html": None, "assets/new.js": None}}
    monkeypatch.setattr(runner, "target", lambda _: ("instance", root))
    probes = []
    def verify(_, cid, *, restored=False):
        probes.append(restored)
        if not restored:
            assert page.read_bytes() == b"new"
            raise RuntimeError("health")
    monkeypatch.setattr(runner, "verify", verify)
    def run(inspect=False):
        runner.apply(plan, root, "instance", history, inspect)
    run(True)
    with pytest.raises(ValueError, match="基准"):
        run()
    assert not history.exists()
    plan["previous"]["index.html"] = runner.digest(page.read_bytes())
    with pytest.raises(RuntimeError, match="health"):
        run()
    assert probes == [False, True] and page.read_bytes() == b"previous"
    assert not (root / "assets/new.js").exists()
    assert json.loads(next(history.glob("*/receipt.json")).read_text())["status"] == "rolled_back"
    monkeypatch.setattr(runner, "verify", lambda *args: None)
    run()
    assert page.read_bytes() == b"new"
    run()
    assert len(list(history.glob("*/receipt.json"))) == 2
    (root / "alias").symlink_to(root / "assets", target_is_directory=True)
    plan["files"] = {"alias/bad.js": files["assets/new.js"]}
    with pytest.raises(ValueError, match="越界"):
        run()


def test_release_merge_increments_replay_skip_and_conflict(tmp_path):
    import runpy
    import subprocess

    merge = runpy.run_path(str(PROJECT_ROOT / "scripts/ops/release/merge_increments.py"))["reconcile"]
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    git("init", "-b", "dev")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.invalid")
    def commit(name, value):
        (tmp_path / name).write_text(value + "\n")
        git("add", name)
        git("commit", "-m", value)
        return git("rev-parse", "HEAD")

    base = commit("page", "old")
    git("switch", "-c", "fix")
    one = commit("style", "blue")
    two = commit("page", "new")
    state = {"commits": [one, two]}
    assert merge(tmp_path, state)["included"] == state["commits"]
    git("revert", "--no-edit", two)
    with pytest.raises(ValueError, match="撤销"):
        merge(tmp_path, state)
    git("switch", "dev")
    commit("unrelated", "keep")
    assert merge(tmp_path, state)["missing"] == [one, two]
    assert not git("status", "--porcelain")
    with pytest.raises(ValueError, match="已合并"):
        merge(tmp_path, state, stage=True)
    assert (tmp_path / "page").read_text() == "new\n"
    assert git("diff", "--cached", "--name-only") == "page\nstyle"
    git("commit", "-m", "combined")
    assert not merge(tmp_path, state)["missing"]
    git("switch", "-C", "dev", base)
    commit("page", "other")
    with pytest.raises(ValueError, match="冲突"):
        merge(tmp_path, state, stage=True)
    assert not git("status", "--porcelain") and not (tmp_path / "style").exists()
    with pytest.raises(ValueError, match="无法定位"):
        merge(tmp_path, {"commits": ["a" * 40]})


def test_release_increment_inventory_verified_only_and_drift(tmp_path, monkeypatch):
    import hashlib
    import json
    import runpy

    mod = runpy.run_path(str(PROJECT_ROOT / "scripts/ops/release/increment_inventory.py"))
    read = mod["inventory"]
    version = tmp_path / "VERSION"
    version.write_text("2.0.0")
    folder = tmp_path / "deploy/.increment-history/increment-1"
    folder.mkdir(parents=True)
    path = folder / "receipt.json"
    overlay = tmp_path / "increments/2.0.0/frontend"
    overlay.mkdir(parents=True)
    receipt = {"status": "verified", "release_base": "2.0.0", "source_commits": ["a" * 40],
               "mount": "/usr/share/nginx/html/__increment", "root": str(overlay), "order_ns": 1,
               "files": {"index.html": hashlib.sha256(b"live").hexdigest()}}
    path.write_text(json.dumps(receipt))
    page = overlay / "index.html"
    page.write_bytes(b"live")
    state = read(tmp_path)
    assert state["commits"] == receipt["source_commits"]
    assert mod["inventory_digest"](state) == mod["inventory_digest"](json.loads(json.dumps(state)))
    page.write_bytes(b"drift")
    with pytest.raises(ValueError, match="不一致"):
        read(tmp_path)
    page.unlink()
    path.write_text(json.dumps(dict(receipt, status="prepared")))
    with pytest.raises(ValueError, match="未完成"):
        read(tmp_path)
    path.write_text(json.dumps(dict(receipt, status="rolled_back")))
    assert not read(tmp_path)["commits"]
    path.write_text(json.dumps(receipt))
    version.write_text("2.0.1")
    assert not read(tmp_path)["commits"]

    # 历史版本仅允许已归档的整套文件；新增、缺失或替换资源均阻断。
    version.write_text("1.7.8")
    snapshot = tmp_path / ".increment-history/persist-rank-178/snapshot"
    snapshot.mkdir(parents=True)
    (snapshot / "index.html").write_bytes(b"rank")
    live = tmp_path / "increments/1.7.8/frontend"
    live.mkdir(parents=True)
    (live / "index.html").write_bytes(b"capital")
    asset = live / "app.js"
    asset.write_bytes(b"bundle")
    def sha(data):
        return hashlib.sha256(data).hexdigest()

    monkeypatch.setitem(read.__globals__, "RANK_INDEX", sha(b"rank"))
    monkeypatch.setitem(read.__globals__, "RANK_SNAPSHOT", mod["inventory_digest"]({"index.html": sha(b"rank")}))
    monkeypatch.setitem(read.__globals__, "CAPITAL_OVERLAY", mod["inventory_digest"]({
        "index.html": sha(b"capital"), "app.js": sha(b"bundle"),
    }))
    assert read(tmp_path)["commits"][-1] == mod["CAPITAL_SOURCE"]
    asset.write_bytes(b"changed")
    with pytest.raises(ValueError, match="不一致"):
        read(tmp_path)
    asset.unlink()
    with pytest.raises(ValueError, match="不一致"):
        read(tmp_path)


def test_release_increment_cli_preflight_and_locked_inventory(monkeypatch):
    import json
    import runpy

    cli = runpy.run_path(str(PROJECT_ROOT / "scripts/ops/local_release.py"))
    mod = cli["main"].__globals__
    state = {"commits": ["1" * 40], "base": "1.7.8"}
    def fake_call(args, **kwargs):
        assert "inventory(Path(" in kwargs["input_text"]
        return "\n".join(["1.7.8", "sha256:" + "a"*64, "sha256:" + "b"*64,
                           "0018", "-", json.dumps(state)])
    monkeypatch.setitem(mod, "call", fake_call)
    monkeypatch.setitem(mod, "ssh_command", lambda: ["ssh"])
    assert mod["remote_state"]()["increments"] == state
    monkeypatch.setitem(mod, "select_production_route", lambda *_: {"increments": state})
    def require_review(root, inventory, *, stage):
        assert stage and inventory == state
        raise ValueError("需要审查")
    monkeypatch.setitem(mod, "RECONCILE", require_review)
    monkeypatch.setattr(sys, "argv", ["local_release.py", "prepare"])
    with pytest.raises(ValueError, match="需要审查"):
        mod["main"]()
    server = runpy.run_path(str(PROJECT_ROOT / "scripts/ops/local_release_apply.py"))
    import inspect
    source = inspect.getsource(server["apply"])
    assert source.index("fcntl.flock") < source.index('helpers["inventory_digest"]') < source.index("线上版本已变化")


def test_shared_ui_release_selects_cross_platform_consumers_and_keeps_critical_gates():
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    menu = 'frontend/H5/shared/ui/H5Menu.tsx'

    def plan(*paths):
        return release['classify_test_paths']('b' * 40, None, [menu, *paths], browser_only=False)

    selected = plan()
    assert selected['mode'] == 'selected' and selected['e2e_core']
    assert {'frontend/H5/app/MyPage.tsx', 'frontend/src/settings/SettingsPage.tsx'} <= set(selected['ui_consumers'])
    assert {'tests/frontend/module/settings/SettingsPage.test.tsx',
            'tests/frontend/module/system/AppShell.deep.test.tsx'} <= set(selected['frontend_paths'])
    assert not any('/finance/' in file for file in selected['frontend_paths'])
    assert len(selected['e2e_paths']) == len(set(selected['e2e_paths']))
    gates = release['required_gates'](selected)
    assert {'前端选测', '浏览器 E2E', '迁移基线'} <= set(gates)
    assert not {'后端全量', '后端选测'}.intersection(gates)
    search = 'frontend/src/customers/shared/list/CustomerListSearch.tsx'
    mixed = plan(search)
    assert mixed['backend_paths'] == [search]
    assert set(selected['frontend_paths']) | {search} == set(mixed['frontend_paths'])
    assert set(selected['e2e_paths']) | {'tests/e2e/cross/business-write.spec.ts'} <= set(mixed['e2e_paths'])
    for critical in ('frontend/src/shared/api/auth.ts', 'backend/app/shared/orders/order_amounts.py',
                     'frontend/src/shared/ui/Missing.tsx', 'frontend/src/finance/shared/Amount.tsx'):
        assert plan(critical)['mode'] == 'full'


def test_shared_ui_proof_selects_pages_and_preserves_migration_gate():
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    gallery = 'frontend/src/finance/shared/ProofGallery.css'
    field = 'frontend/src/business/shared/forms/EvidenceImagesField'

    def plan(*paths):
        return release['classify_test_paths']('b' * 40, None, list(paths), browser_only=False)

    style = plan(gallery)
    assert style['mode'] == 'selected' and not style['e2e_core']
    # PC 和 H5 共用资金明细的凭证列，H5 展开行由同一套列定义生成。
    assert 'frontend/src/finance/cashflow/CashflowTab.tsx' in style['ui_consumers']
    assert 'tests/frontend/module/finance/cashflow/FinancePage.cashflow.test.tsx' in style['frontend_paths']
    assert 'frontend/src/business/shared/ledgerForms.ts' in style['ui_consumers']
    assert 'tests/e2e/cross/business-write.spec.ts' in style['e2e_paths']
    assert 'tests/e2e/cross/finance-write-ui.spec.ts' in style['e2e_paths']
    assert '后端选测' not in release['required_gates'](style)
    mixed = plan(gallery, field + '.tsx', field + '.css')
    assert mixed['mode'] == 'selected' and mixed['e2e_core']
    assert 'tests/frontend/module/business/orders/OrdersPage.cashflow.test.tsx' in mixed['frontend_paths']
    assert set(style['e2e_paths']) <= set(mixed['e2e_paths'])
    assert plan(gallery, 'backend/alembic/versions/0022.py')['mode'] == 'full'
    assert plan(gallery, 'frontend/src/finance/shared/FundsActionModal.tsx')['mode'] == 'full'


def test_shared_ui_import_graph_requires_coverage_for_each_consumer(tmp_path):
    import json
    script = PROJECT_ROOT / 'frontend/scripts/testing/shared-ui-impact.mjs'
    entry = 'frontend/H5/shared/ui/Widget.tsx'

    def write(path, content):
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content)

    def scope():
        return json.loads(subprocess.check_output(['node', str(script), str(tmp_path), entry], text=True))

    write('frontend/tsconfig.json', json.dumps({
        'compilerOptions': {'baseUrl': '.', 'paths': {'@/*': ['src/*'], '@h5/*': ['H5/*']}, 'jsx': 'react-jsx'},
        'include': ['src', 'H5', '../tests/frontend'],
    }))
    write(entry, 'export const Widget = 1;')
    write('frontend/H5/shared/ui/bridge.ts', 'export * from "./Widget";')
    page = 'frontend/src/customers/WidgetPage.tsx'
    suite = 'tests/frontend/module/customers/WidgetPage.test.tsx'
    write(page, 'export const load = () => import("@h5/shared/ui/bridge");')
    write(suite, 'import "@/customers/WidgetPage";')
    assert scope() == {'consumers': [page], 'tests': [suite]}
    widget = entry
    entry = 'frontend/H5/shared/ui/Widget.css'
    write(entry, '.widget-item:hover { color: red; }')
    write(widget, 'import "./wrapper.css"; export const Widget = 1;')
    write('frontend/H5/shared/ui/wrapper.css', '@import "./Widget.css";')
    other = 'frontend/H5/finance/PaymentPage.tsx'
    write(other, 'export const Payment = () => <div className="widget-item" />;')
    assert scope() is None  # 间接引用的页面缺少测试
    other_suite = 'tests/frontend/module/finance/PaymentPage.test.tsx'
    write(other_suite, 'import "@h5/finance/PaymentPage";')
    assert scope() == {'consumers': sorted([page, other]), 'tests': sorted([suite, other_suite])}
    write(entry, '.renamed { color: blue; }')
    old = json.dumps({entry: '.widget-item { color: red; }'})
    result = subprocess.check_output(['node', str(script), str(tmp_path), '--originals', entry], input=old, text=True)
    assert sorted([page, other]) == json.loads(result)['consumers']
    write(entry, 'body { color: blue; }')
    assert scope() is None
    entry = widget
    write('frontend/H5/settings/Other.tsx', 'import "../shared/ui/Widget";')
    assert scope() is None


def test_browser_filter_selects_complete_recovery_and_settings_specs():
    import re
    import runpy
    scope = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/e2e_test_scope.py'))
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    specs = [scope['SMOKE_SPEC'], scope['ORDER_IMPORT']]
    pattern = re.compile(release['browser_filter'](specs, False))
    for spec in specs:
        name = spec.removeprefix('tests/e2e/')
        assert (PROJECT_ROOT / spec).is_file()
        for tags in ('', ' @mock-ui', ' @core'):
            assert pattern.search(f'chromium {name} 核心流程{tags}')
        assert not pattern.search(f'chromium {name.replace(".", "_")} 核心流程')
    assert not pattern.search('chromium cross/business-write.spec.ts 写入 @core')
    assert re.search(release['browser_filter'](specs, True), 'chromium cross/business-write.spec.ts 写入 @core')


def test_settings_permissions_still_require_full_browser_gates():
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    menu = 'frontend/H5/shared/ui/H5Menu.tsx'
    for path in ['frontend/src/settings/users/roles/RolesPanel.tsx', 'backend/app/settings/auth/session.py']:
        assert release['classify_test_paths']('b' * 40, None, [menu, path], browser_only=True)['mode'] == 'full'


def test_h5_layout_release_scopes_profile_and_record_styles(monkeypatch):
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    classify = release['classify_test_paths']
    impact = release['release_impact_module']()
    monkeypatch.setitem(classify.__globals__, 'release_impact_module', lambda: impact)
    card = '<div className="h5-profile__identity">{name}</div>'
    switch = '<TeamSwitcher mobile />'
    old = {impact.PROFILE: f'const p = <section>{card}{switch}</section>;',
           impact.PROFILE.replace('.tsx', '.css'): '.h5-profile__avatar { width: 24px }',
           impact.RECORD_STYLE: '.h5-record { display: grid }'}
    new = dict(old)
    new[impact.PROFILE] = old[impact.PROFILE].replace('</div>' + switch, switch + '</div>')
    new[impact.PROFILE.replace('.tsx', '.css')] = '.h5-profile__avatar { width: 28px }'
    new[impact.RECORD_STYLE] += '.game-catalog__body, .h5-settings .list-columns-panel { & .h5-record { gap: 2px } }'
    monkeypatch.setattr(impact, '_source', lambda root, rev, path: (old if rev == 'base' else new)[path])

    def plan(*paths):
        return classify('base', 'candidate', list(paths), browser_only=False)

    selected = plan(*old)
    assert selected['mode'] == 'selected' and selected['severity'] == 'P1' and selected['e2e_core']
    assert {'tests/e2e/system/smoke.spec.ts',
            'tests/e2e/settings/auth/role-switch.spec.ts', 'tests/e2e/settings/order-import.spec.ts'} <= set(selected['e2e_paths'])
    assert '后端选测' not in release['required_gates'](selected)
    assert plan(impact.RECORD_STYLE)['e2e_core'] is False
    assert plan(*old, 'backend/alembic/env.py')['mode'] == 'full'
    new[impact.PROFILE] = new[impact.PROFILE].replace(switch, '{can("switch") && ' + switch + '}')
    assert plan(impact.PROFILE)['mode'] == 'full'
    for rule in ['.h5-record { color: red }', '.game-catalog__body, body { display: none }', '@import "other.css";']:
        new[impact.RECORD_STYLE] = old[impact.RECORD_STYLE] + rule
        assert plan(impact.RECORD_STYLE)['mode'] == 'full'


def test_h5_layout_reviews_require_same_priority_and_changed_spec(monkeypatch):
    import runpy
    impact = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))['release_impact_module']()
    spec = 'tests/e2e/cross/orders-lifecycle.spec.ts'
    ledger = '测试编号,自动化测试文件及函数\nE2E-A-1,' + spec
    rows = {key: 'id,digest,priority,note\nE2E-A-1,' + key * 20 + ',P2,布局' for key in 'ab'}
    monkeypatch.setattr(impact, '_source', lambda root, rev, path: rows[rev] if path == impact.REVIEWS else ledger)
    assert impact.review_digest_only(PROJECT_ROOT, 'a', 'b', [spec])
    assert not impact.review_digest_only(PROJECT_ROOT, 'a', 'b', ['tests/e2e/system/smoke.spec.ts'])
    rows['b'] = rows['b'].replace('P2', 'P3')
    assert not impact.review_digest_only(PROJECT_ROOT, 'a', 'b', [spec])


def test_selection_tooling_requires_rule_tests_and_preserves_release_checks(monkeypatch):
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    classify = release['classify_test_paths']
    impact = release['release_impact_module']()
    monkeypatch.setitem(classify.__globals__, 'release_impact_module', lambda: impact)
    source = (PROJECT_ROOT / impact.RELEASE_ENTRY).read_text()
    revisions = {'base': source, 'candidate': source.replace("登录、权限或公共组件变更", "权限变更")}
    monkeypatch.setattr(impact, '_source', lambda root, rev, path: revisions[rev])
    paths = sorted(impact.SELECTION_TOOLS) + [*impact.RULE_TESTS, impact.FRONTEND_RULE_TEST,
                                            'docs/testing/测试用例库.csv', 'docs/发布流程.md']

    def plan(*extra):
        return classify('base', 'candidate', paths + list(extra), browser_only=False)

    rules = plan()
    assert rules['severity'] == 'P2' and rules['tooling_only']
    commands = {name: args for name, _, args in release['gate_commands'](rules)}
    assert all(path in commands['后端选测'] for path in impact.RULE_TESTS)
    assert impact.FRONTEND_RULE_TEST in commands['前端选测']
    assert impact.IMAGE_TEST not in commands['后端选测']
    image = (PROJECT_ROOT / impact.IMAGE_LAYERS).read_text()
    layers = {'base': image, 'candidate': image.replace('compresslevel=1', 'compresslevel=2')}
    monkeypatch.setattr(impact, '_source', lambda root, rev, path:
                        layers[rev] if path == impact.IMAGE_LAYERS else revisions[rev])
    assert impact.IMAGE_TEST in plan(impact.IMAGE_LAYERS)['backend_paths']
    for changed in (image.replace('def send(', 'def send_other('), image.replace('def index(', 'def other('),
                    image + '\nunsafe = True', 'invalid!'):
        layers['candidate'] = changed
        assert plan(impact.IMAGE_LAYERS)['mode'] == 'full'
    assert '浏览器 E2E' not in commands
    mixed = plan('tests/e2e/support/modal-workflows.ts', 'tests/e2e/system/smoke.spec.ts',
                 'tests/e2e/cross/orders-lifecycle.spec.ts')
    assert set(mixed['e2e_paths']) == {'tests/e2e/settings/order-import.spec.ts', 'tests/e2e/system/smoke.spec.ts',
                                      'tests/e2e/cross/orders-lifecycle.spec.ts'}
    assert release['required_gates'](mixed) == [
        '依赖锁文件一致性', '测试依赖', '后端选测', '前端类型检查', '前端选测', '浏览器 E2E',
        '前端生产构建', '线上结构恢复演练', '镜像架构和内容']
    for path in ('frontend/H5/app/MyPage.tsx', 'backend/app/finance/router.py', 'backend/alembic/change.py',
                 'deploy/scripts/deploy.sh', 'scripts/unknown.py', 'tests/e2e/unknown.spec.ts'):
        assert plan(path)['mode'] == 'full'
    assert classify('base', None, paths, browser_only=False)['mode'] == 'full'
    for changed in (source + '\nnew_global = True', source.replace('check_locks(base_env)', 'None'),
                    source.replace('def deploy_package(', 'def other_deploy('), 'syntax error!'):
        revisions['candidate'] = changed
        assert plan()['mode'] == 'full'


def test_browser_case_selection_traces_send_and_rejects_ambiguous_changes(monkeypatch):
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    impact = release['release_impact_module']()
    spec = 'tests/e2e/settings/order-import.spec.ts'
    helper = 'tests/e2e/support/modal-workflows.ts'
    old = 'test("a", () => first());\ntest("b", () => second());'
    sources = {
        spec: old.replace('first()', 'updated()'),
        helper: 'export function workflow() { function send() { wait(); } return {send}; }',
    }
    before = {spec: old, helper: sources[helper].replace('wait()', 'click()')}
    monkeypatch.setattr(impact, '_source', lambda root, rev, path: (before if rev == 'a' else sources)[path])
    monkeypatch.setattr(impact.subprocess, 'check_output', lambda *a, **kw: f'b:{spec}\0'.encode())

    def select(*paths):
        return impact.browser_cases(PROJECT_ROOT, 'a', 'b', list(paths), {spec})

    assert select(spec) == {spec: [1]}
    sources[spec] += '\ntest.beforeEach(init);'
    assert select(spec) == {}
    sources[spec] = old.replace('test("b"', 'test("renamed"')
    assert select(spec) == {}
    sources[spec] = """import { workflow } from "../support/modal-workflows";
function submit() { const { send: save } = workflow(); save(); }
function browse() { const { go } = workflow(); go(); }
test("read", () => browse());
test("write", () => submit());"""
    assert select(helper) == {spec: [5]}
    before[spec] = sources[spec].replace('() => browse()', '() => check()')
    assert select(helper, spec) == {spec: [4, 5]}
    sources[spec] = sources[spec].replace('const { go }', 'const all')
    assert select(helper) == {}
    sources[helper] += '\nexport const api = "/api"'
    assert select(helper) == {}


def test_parallel_case_report_requires_every_selected_location(tmp_path):
    import json
    import runpy
    runner = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/test-e2e-parallel.py'))
    parse = runner['selected_cases']
    verify = runner['verify_selection']
    paths = ['one.spec.ts', 'two.spec.ts']
    assert parse([], paths) == {}
    with pytest.raises(ValueError):
        parse(['--selected-cases', '../other.spec.ts', *paths], paths)
    groups = parse(['--selected-cases', 'one.spec.ts:2', 'one.spec.ts:5', 'two.spec.ts'], paths)
    assert list(groups) == paths
    report = tmp_path / 'results.json'
    specs = [{'file': 'one.spec.ts', 'line': 2}, {'file': 'two.spec.ts', 'line': 8}]
    report.write_text(json.dumps({'suites': [{'specs': specs}]}))
    with pytest.raises(ValueError, match='one.spec.ts:5'):
        verify(groups, report)
    specs.append({'file': 'one.spec.ts', 'line': 5})
    report.write_text(json.dumps({'suites': [{'suites': [{'specs': specs}]}]}))
    verify(groups, report)


def test_selected_browser_report_checks_parameter_identity_and_skip_reason():
    import runpy
    evidence = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/release/browser_evidence.py'))
    compare = evidence['compare']
    parse = evidence['cases']

    def spec(name, status='passed'):
        return dict(file='a.spec.ts', line=2, column=1, title=name, id=name, tests=[dict(
            projectName='chromium', expectedStatus='passed', status='expected', results=[dict(status=status)])])

    def rows(*items):
        return parse(dict(suites=[dict(title='a.spec.ts', specs=list(items))]))

    expected = rows(spec('one'), spec('two'), spec('three'))
    pending = compare(expected, rows(spec('one'), spec('two', 'failed')))
    assert pending == {('chromium', 'two'), ('chromium', 'three')}
    assert len(evidence['retry_lines'](expected, pending)) == 2
    with pytest.raises(ValueError, match='重复'):
        rows(spec('one'), spec('one'))
    with pytest.raises(ValueError, match='计划外'):
        compare(expected, rows(spec('extra')))
    with pytest.raises(ValueError, match='名称'):
        compare(expected, rows(dict(spec('one'), title='other')))
    with pytest.raises(ValueError, match='全局错误'):
        parse({'errors': ['setup failed']})
    with pytest.raises(ValueError, match='中断'):
        compare(expected, rows(spec('one', 'interrupted')))
    skipped = spec('core', 'skipped')
    skipped['tests'][0].update(expectedStatus='skipped', annotations=[dict(type='skip', description='任意原因')])
    with pytest.raises(ValueError, match='未授权'):
        compare(rows(skipped), rows(skipped))


def test_gate_preview_excludes_reused_stages_and_unmatched_browser_samples(tmp_path, monkeypatch):
    import json
    import runpy
    estimate = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/release/gate_preview.py'))['estimate']
    folder = tmp_path / 'frontend/test-results'
    folder.mkdir(parents=True)
    sample = dict(stats=dict(expected=2, skipped=0, unexpected=0, flaky=0, duration=10000),
                  suites=[dict(specs=[dict(file='a.spec.ts', line=3, tests=[{}, {}])])])
    (folder / 'playwright-report.json').write_text(json.dumps(sample))
    plan = dict(mode='selected', severity='P2', tooling_only=True, e2e_cases={'tests/e2e/a.spec.ts': [3]})
    stages = ['后端选测', '前端选测', '浏览器 E2E', '镜像架构和内容']
    monkeypatch.delenv('HEIJIN_RELEASE_PARALLEL', raising=False)
    preview = estimate(tmp_path, plan, stages, ['后端选测'])
    assert preview['browser_declarations'] == 1 and preview['historical_browser_cases'] == 2
    assert preview['estimated_known_seconds'] == 25
    assert preview['excluded_from_estimate'] == ['镜像架构和内容']
    assert '后端选测' not in preview['remaining']
    plan['e2e_cases']['tests/e2e/a.spec.ts'] = [4]
    assert '浏览器 E2E' in estimate(tmp_path, plan, stages, [])['excluded_from_estimate']


def test_preview_pairs_package_with_one_successful_report_and_avoids_double_count(tmp_path):
    import json
    import runpy
    preview = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/release/gate_preview.py'))
    commit = 'a' * 40
    directory = tmp_path / 'outputs/local-release'
    manifest = directory / 'package/manifest.json'
    manifest.parent.mkdir(parents=True)
    manifest.write_text(json.dumps(dict(version='1.2.3', commit=commit, gates=['镜像架构和内容'],
                                        created_at='2026-01-01T10:01:30+00:00')))
    report = directory / 'reports' / f'1.2.3-{commit[:12]}-one' / 'release-test-report.md'
    report.parent.mkdir(parents=True)
    report.write_text(f'''| 结果 | 通过 |
| 结束时间 | 2026-01-01T10:00:00+00:00 |
| ERP 版本 | `1.2.3` |
| 候选提交 | `{commit}` |
| 镜像架构和内容 | 通过 |
| 阶段耗时 | 秒 |
| 镜像架构和内容 | 30.0 |
''')
    plan = dict(mode='selected', severity='P2', tooling_only=True)
    stages = ['前端选测', '镜像架构和内容']
    result = preview['estimate'](tmp_path, plan, stages, [])
    assert result['estimated_ready_seconds'] == 105
    assert result['package_samples'] == 1
    assert preview['estimate'](tmp_path, plan, stages, ['前端选测'])['estimated_ready_seconds'] == 90
    assert preview['estimate'](tmp_path, plan, stages + ['无样本'], [])['estimated_ready_seconds'] is None
    other = report.parent.with_name(f'1.2.3-{commit[:12]}-two')
    other.mkdir()
    (other / report.name).write_text(report.read_text())
    assert preview['package_history'](tmp_path) == []
    report.write_text(report.read_text().replace(commit, 'a' * 12 + 'b' * 28))
    assert preview['package_history'](tmp_path) == [90]


def test_preview_collects_parameterized_frontend_cases_without_running(tmp_path):
    import runpy
    preview = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/release/gate_preview.py'))
    spec = 'tests/frontend/unit/system/test-changed.test.ts'
    plan = dict(tooling_only=True, frontend_paths=[spec])
    result = preview['collect_tooling'](PROJECT_ROOT, plan, [('前端选测', PROJECT_ROOT / 'frontend', [])],
                                        dict(os.environ))
    source = (PROJECT_ROOT / spec).read_text()
    assert result['前端选测'] > source.count('it(') + source.count('it.each(')


def test_queued_browser_shards_recheck_capacity_without_overriding_limits(monkeypatch):
    import runpy
    from types import SimpleNamespace
    runner = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/test-e2e-parallel.py'))
    wait = runner['wait_for_slot']
    now = [0.0]
    clock = SimpleNamespace(monotonic=lambda: now[0], sleep=lambda delta: now.__setitem__(0, now[0] + delta))
    monkeypatch.setitem(wait.__globals__, 'time', clock)
    monkeypatch.setattr(runner['sys'], 'platform', 'darwin')
    monkeypatch.setattr(runner['os'], 'cpu_count', lambda: 8)
    monkeypatch.setattr(runner['os'], 'getloadavg', lambda: (2, 2, 2))
    monkeypatch.setattr(runner['subprocess'], 'check_output', lambda *a, **kw: "Now drawing from 'AC Power'")
    monkeypatch.setenv('HEIJIN_E2E_CONCURRENCY', '3')
    running = SimpleNamespace(poll=lambda: None)
    assert wait([running], 3, 1) == 2 and now[0] == 15
    assert wait([running, running], 3, 2) == 3 and now[0] == 30
    finishing = SimpleNamespace(poll=lambda: 0 if now[0] >= 50 else None)
    monkeypatch.setenv('HEIJIN_E2E_CONCURRENCY', '1')
    assert wait([finishing], 3, 1) == 1 and now[0] == 50
    monkeypatch.setenv('HEIJIN_E2E_CONCURRENCY', '3')
    monkeypatch.setattr(runner['subprocess'], 'check_output', lambda *a, **kw: 'Battery Power 9%')
    assert wait([finishing], 3, 3) == 1


@pytest.mark.parametrize('failure', ['', '后端选测', '前端选测'])
def test_daily_parallel_checks_join_before_browser_and_stop_on_error(tmp_path, monkeypatch, failure):
    import runpy
    from types import SimpleNamespace
    ops = PROJECT_ROOT / 'scripts/ops'
    monkeypatch.syspath_prepend(str(ops))
    daily = runpy.run_path(str(ops / 'daily_checks.py'))
    events = []
    release = daily['release']
    monkeypatch.setattr(runpy, 'run_path', lambda *_: {'concurrent_shards': lambda _: 2})
    cache = SimpleNamespace(lookup=lambda *_: None, invalidate=lambda *_: None, run_dir=tmp_path)
    def wait():
        events.append('后端完成')
        return int(failure == '后端选测')
    def start(*_):
        events.append('后端启动')
        return SimpleNamespace(wait=wait, poll=lambda: None)
    def serial(cwd, args, env):
        assert env.get('HEIJIN_UI_GUARD_DIR') == (str(tmp_path) if args[0].startswith('前端') else None)
        events.append(args[0])
        if failure == args[0]:
            raise RuntimeError('模拟失败')
    monkeypatch.setattr(release, 'start_parallel_gate', start)
    monkeypatch.setattr(release, 'run_serial_gate', serial)
    monkeypatch.setattr(release, 'finish_gate_output', lambda *_: None)
    monkeypatch.setattr(release, 'stop_parallel_gates', lambda *_: events.append('后端清理'))
    commands = [(title, ops, [title]) for title in ['测试依赖', '后端选测', '前端类型检查', '前端选测', '浏览器 E2E']]
    statuses, durations = {}, {}
    def execute():
        daily['run_stages'](commands, cache, {}, False, lambda: None, statuses, durations)
    if failure:
        with pytest.raises((RuntimeError, daily['subprocess'].CalledProcessError)):
            execute()
        assert '浏览器 E2E' not in events and statuses['后端选测'] != '通过'
        assert ('后端清理' in events) == (failure == '前端选测')
        assert statuses[failure] == '失败' and statuses['浏览器 E2E'] == '未执行'
        assert failure in durations
    else:
        execute()
        assert events == ['测试依赖', '后端启动', '前端类型检查', '前端选测', '后端完成', '浏览器 E2E']
        assert len(statuses) == len(commands)
        assert set(statuses.values()) == {'通过'} and durations.keys() == statuses.keys()
        events.clear()
        cache.lookup = lambda title, *_: title == '后端选测'
        execute()
        assert '后端启动' not in events and durations['后端选测'] == 0
        assert '| 后端选测 | 复用通过 |' in release.stage_rows(statuses, durations)
        assert statuses['后端选测'] != '通过'

def test_release_drill_reuse_requires_recent_local_receipt_and_no_migration(tmp_path, monkeypatch):
    import runpy
    from types import SimpleNamespace

    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    recent = release['recent_drill']
    monkeypatch.setenv('HEIJIN_RELEASE_GATE_CACHE_DIR', str(tmp_path / 'cache'))
    production = {'commit': 'b'*40, 'revision': '0023'}
    package = dict(production=production, commit='a'*40, test_plan={'base': production['commit']},
                   drill_completed_at=1000)
    clock = [1010]
    paths = ['VERSION', 'frontend/src/example.tsx']
    monkeypatch.setitem(recent.__globals__, 'time', SimpleNamespace(time=lambda: clock[0]))
    monkeypatch.setitem(recent.__globals__, 'release_diff_paths', lambda *_: paths)
    monkeypatch.setitem(recent.__globals__, 'migration_scripts', lambda: SimpleNamespace(get_current_head=lambda: '0023'))
    assert not recent(package)
    cache = release['gate_cache_module']()
    cache.atomic_json(release['bundle_receipt'](package), {'context': release['resume_context'](production)})
    assert recent(package)
    assert not recent(dict(package, schema_sha256='f'*64))
    for clock[0] in (999, 1901):
        assert not recent(package)
    clock[0] = 1100
    paths.append('backend/alembic/squashed_versions/0024_test.py')
    assert not recent(package)
    paths.pop()
    monkeypatch.setitem(recent.__globals__, 'migration_scripts', lambda: SimpleNamespace(get_current_head=lambda: '0024'))
    assert not recent(package)


def test_release_parallel_limits_and_image_architecture(tmp_path, monkeypatch):
    import runpy
    from threading import Barrier

    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    policy = release['GATE_PREVIEW']['overlap_full_suites']
    monkeypatch.delenv('HEIJIN_RELEASE_PARALLEL', raising=False)
    monkeypatch.setattr(os, 'cpu_count', lambda: 8)
    monkeypatch.setattr(os, 'getloadavg', lambda: (8, 8, 8), raising=False)
    assert policy()
    monkeypatch.setattr(os, 'getloadavg', lambda: (16, 8, 8))
    assert not policy()
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '1')
    assert policy()
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    assert not policy()
    barrier = Barrier(2)
    builds = []

    def docker(command, **kwargs):
        if 'buildx' in command:
            builds.append(command[command.index('-t') + 1])
            barrier.wait(timeout=5)
        else:
            return 'arm64' if command[-1] == 'front' else 'amd64'

    build = release['build_images']
    monkeypatch.setitem(build.__globals__, 'call', docker)
    with pytest.raises(RuntimeError, match='front'):
        build(tmp_path, ['back', 'front'])
    assert sorted(builds) == ['back', 'front']


def test_static_increment_uses_verified_artifact_and_requires_fresh_inspect(tmp_path, monkeypatch, capsys):
    """只读检查不写生产，旧摘要不能部署，静态文件变更后阻断。"""
    import argparse
    import json
    monkeypatch.syspath_prepend(str(PROJECT_ROOT / 'scripts/ops'))
    import incremental_release as cli
    import release_warmup as warm

    head = warm.release.git('rev-parse', 'HEAD')
    base = 'b'*40
    production = dict(version='1.2.3', commit=base, frontend_image='sha256:'+'d'*64,
                      increments=dict(base='1.2.3', commits=[]))
    plan = dict(mode='selected', severity='P1', base=base, paths=['frontend/src/customers/page.css'],
                e2e_paths=['tests/e2e/system/smoke.spec.ts'])
    dist = tmp_path / 'dist'
    (dist / 'assets').mkdir(parents=True)
    (dist / 'index.html').write_text('<script src="/assets/app.js"></script>')
    asset = dist / 'assets/app.js'
    asset.write_text('app')
    hashes = warm.asset_hashes(dist)
    monkeypatch.setattr(warm, 'checked_batch', lambda *_: (tmp_path, hashes))
    monkeypatch.setattr(warm.release, 'git', lambda op, *_: {
        'rev-parse': head, 'status': '', 'branch': 'dev', 'rev-list': head, 'show': '1.2.3'}[op])
    monkeypatch.setattr(warm.release, 'select_production_route', lambda *_: production)
    monkeypatch.setattr(warm.release, 'remote_state', lambda: production)
    monkeypatch.setattr(warm.release, 'release_test_plan', lambda *_: plan)
    monkeypatch.setattr(warm.release, 'ssh_command', lambda: ['ssh'])
    original = subprocess.check_output
    actions = []
    previous = dict.fromkeys(hashes)

    def remote(command, **kwargs):
        if command[0] == 'git':
            return original(command, **kwargs)
        assert command[0] == 'ssh'
        actions.append(command[-1].split()[-1])
        return json.dumps(dict(previous=previous, changed=list(previous))).encode()

    monkeypatch.setattr(subprocess, 'check_output', remote)
    args = argparse.Namespace(host='heijin-prod', apply=None)
    assert cli.static_release(args) == 0
    args.apply = json.loads(capsys.readouterr().out)['fingerprint']
    assert actions == ['inspect']
    assert cli.static_release(args) == 0
    assert actions[-2:] == ['inspect', 'apply']
    previous['index.html'] = 'a'*64
    with pytest.raises(ValueError, match='基准'):
        cli.static_release(args)
    assert actions[-1] == 'inspect'
    asset.write_text('changed')
    with pytest.raises(ValueError, match='产物'):
        cli.static_release(args)
    assert actions.count('apply') == 1


def test_browser_batch_stages_isolated_ports_and_rejects_stale_outputs(tmp_path):
    work = tmp_path / 'heijin-e2e-shards-test'
    shared = work / 'shared'
    shared.mkdir(parents=True)
    for name in ('index.html', 'guest.html'):
        (shared / name).write_text('<head></head>')
    (shared / 'app.js').write_text('original')

    def stage(target, port):
        env = dict(os.environ, ERP_E2E_SHARED_BUILD=str(shared), ERP_E2E_BUILD_DIR=str(target),
                   VITE_E2E_WECHAT_PORT=str(port), ERP_E2E_BACKEND_PORT='8124', ERP_E2E_FRONTEND_PORT='5181')
        return subprocess.run(['node', 'frontend/scripts/testing/e2e-build.mjs', 'stage'],
                              cwd=PROJECT_ROOT, env=env, capture_output=True).returncode

    for index, name in enumerate(('build-0', 'build-1', 'retry-build')):
        target = work / name
        port = 35000 + index
        assert stage(target, port) == 0
        for entry in ('index.html', 'guest.html'):
            assert f'globalThis.__ERP_E2E_WECHAT_PORT__={port};' in (target / entry).read_text()
            assert (shared / entry).read_text() == '<head></head>'
        assert (target / 'app.js').read_text() == 'original'
        (target / 'app.js').write_text('changed')
        assert stage(target, port) != 0
    for invalid in ('', 28761, 8124, 5181, 65536):
        assert stage(work / 'build-3', invalid) != 0
    assert stage(tmp_path / 'build-4', 35004) != 0


def test_browser_parallel_selection_preserves_core_and_custom_filters():
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    paths = ['tests/e2e/cross/business-write.spec.ts', 'tests/e2e/cross/orders-lifecycle.spec.ts']

    def command(files, grep):
        plan = dict(mode='selected', paths=files, e2e_paths=files, e2e_mode='selected', e2e_grep=grep)
        return next(cmd for name, _, cmd in release['gate_commands'](plan) if name == '浏览器 E2E')

    pattern = release['browser_filter']
    assert command(paths, pattern(paths, False))[-3:] == [
        '--selected-cases', 'cross/business-write.spec.ts', 'cross/orders-lifecycle.spec.ts']
    for files, grep in [(paths, pattern(paths, True)), (paths, 'custom'), (paths[:1], pattern(paths[:1], False))]:
        assert command(files, grep)[-2:] == ['--grep', grep]


def test_browser_finance_split_preserves_groups_and_line_selection():
    import runpy
    split = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/test-e2e-parallel.py'))['split_finance_flows']
    path = 'cross/finance-write-ui.spec.ts'
    expected = {1: ((path, 4, 1, 'group', 'a'), {}), 2: ((path, 9, 1, 'group', 'b'), {}),
                3: ((path, 15, 1, 'c'), {})}
    groups = {path: [path]}
    weights = {path: 58}
    split(groups, weights, expected)
    assert list(groups.values()) == [[f'{path}:4', f'{path}:9'], [f'{path}:15']]
    assert set(groups) == set(weights) and sum(weights.values()) == 58
    groups = {path: [f'{path}:9']}
    split(groups, {}, expected)
    assert groups == {path: [f'{path}:9']}


def test_browser_full_run_requires_exact_manifest_and_final_pass():
    import runpy
    verify = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/test-e2e-parallel.py'))['verify_full_run']
    location = ('a.spec.ts', 4, 1, 'case')
    expected = {'a': (location, {})}
    passed = {'expectedStatus': 'passed', 'results': [{'status': 'passed'}]}
    verify(expected, {'a': (location, passed)})
    verify(expected, {'a': (location, dict(passed, results=[{'status': 'failed'}, {'status': 'passed'}]))})
    for actual in ({}, {'b': (location, passed)}, {'a': (location, passed), 'b': (location, passed)},
                   {'a': (('a.spec.ts', 4, 1, 'changed'), passed)}):
        with pytest.raises(ValueError, match='清单不一致'):
            verify(expected, actual)
    for results in ([], [{'status': 'skipped'}], [{'status': 'failed'}], [{'status': 'interrupted'}]):
        with pytest.raises(ValueError, match='未通过'):
            verify(expected, {'a': (location, dict(passed, results=results))})


def test_loading_feedback_release_requires_presentation_diff_and_consumer_coverage(monkeypatch):
    """加载动画和弹窗提示按引用选测，资金写入、全局样式和权限变化保留全量。"""
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    classify = release['classify_test_paths']
    impact = release['release_impact_module']()
    monkeypatch.setitem(classify.__globals__, 'release_impact_module', lambda: impact)
    monkeypatch.setitem(classify.__globals__, 'git', lambda *args: 'c' * 40 if args[0] == 'rev-parse' else '')
    css = 'frontend/src/shared/ui/PageLoading.css'
    modal = 'frontend/src/shared/ui/modals/ModalLoading.tsx'
    page = 'frontend/src/finance/FinancePage.tsx'
    funds = 'frontend/src/finance/shared/FundsActionModal.tsx'
    old = {css: '.opening-status { animation: wait 150ms; }', page: '<ModalLoading title="划转" />',
           funds: 'if (waiting) return <OpeningStatus title={title} />;'}
    new = {css: old[css] + '\n.opening-status[data-immediate] { animation: none; }',
           page: '<ModalLoading immediate title="划转" />',
           funds: 'if (waiting) return <OpeningStatus immediate={scope === "FUNDTRANSFER" || scope === "FUNDRECON"} title={title} />;'}
    monkeypatch.setattr(impact, '_source', lambda root, rev, path: (old if rev == 'b' * 40 else new)[path])

    def plan(*paths):
        return classify('b' * 40, 'c' * 40, list(paths), browser_only=False)

    selected = plan(css, modal, page, funds)
    assert selected['mode'] == 'selected' and selected['e2e_core']
    assert funds in selected['ui_consumers'] and page in selected['ui_consumers']
    assert not {'后端全量', '后端选测'}.intersection(release['required_gates'](selected))
    assert plan(css)['e2e_core'] is False
    assert plan(css, 'frontend/src/shared/api/auth.ts')['mode'] == 'full'
    new[funds] += ' submit();'
    assert plan(css, modal, page, funds)['mode'] == 'full'
    new[css] += '\nbody { display: none; }'
    assert plan(css)['mode'] == 'full'


def test_frontend_incremental_pages_keep_permission_suites_and_reject_auth_core():
    """人员角色页面与普通页面按引用选测，登录、权限底层、迁移和未知依赖不缩小范围。"""
    import runpy
    impact = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/release/impact_scope.py'))
    suites = impact['frontend_suites']
    pages = ['frontend/src/settings/users/roles/RolesPanel.tsx',
             'frontend/src/settings/users/members/useUserOptions.ts',
             'frontend/src/finance/studio/CapitalPanel.tsx', 'scripts/ops/release_warmup.py']
    selected = suites(PROJECT_ROOT, 'base', 'candidate', pages)
    assert 'tests/frontend/module/settings/users/roles/RolesPanel.test.tsx' in selected
    assert 'tests/frontend/module/settings/users/members/UsersPanel.test.tsx' in selected
    assert 'tests/frontend/module/settings/auth/LoginPage.test.tsx' in selected
    assert any('/finance/' in path for path in selected)
    assert not any('/customers/wechat/' in path for path in selected)
    for critical in ('frontend/src/shared/api/auth.ts', 'frontend/src/settings/auth/LoginPage.tsx',
                     'frontend/src/app/session.ts', 'frontend/src/settings/users/permissions/core.ts',
                     'backend/alembic/revision.py', 'frontend/src/finance/Unknown.tsx'):
        assert suites(PROJECT_ROOT, 'base', 'candidate', [critical, *pages]) is None


def test_incremental_browser_scope_limits_pages_and_keeps_unknown_or_critical_full():
    """有效浏览器基准仅抵扣未影响的规格，登录底层、未知映射和迁移保留完整核心组。"""
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    scope = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/e2e_test_scope.py'))
    roles = 'frontend/src/settings/users/roles/RolesPanel.tsx'
    def plan(*paths):
        result = dict(mode='selected', frontend_incremental=True, e2e_core=True, e2e_mode='all')
        release['select_incremental_browser'](result, list(paths))
        return result

    selected = plan(roles, 'frontend/src/settings/imports/OrderImportHistory.tsx',
                    'scripts/ops/performance_gate.py', 'frontend/scripts/testing/performance/report.mjs',
                    'AGENTS.md', '.agents/skills/erp-performance-audit/SKILL.md')
    assert set(selected['e2e_paths']) == {*scope['AUTH_SPECS'], *scope['IMPORT_SPECS'], scope['SMOKE_SPEC']}
    args = next(args for title, _, args in release['gate_commands'](dict(selected, paths=[roles])) if title == '浏览器 E2E')
    assert '--selected-cases' in args and not any('@core' in arg for arg in args)
    for changed in ('frontend/src/shared/api/auth.ts', 'frontend/src/settings/auth/LoginPage.tsx',
                    'frontend/src/app/session.ts', 'backend/alembic/versions/new.py', 'frontend/src/unknown/Page.tsx'):
        assert plan(roles, changed)['e2e_mode'] == 'all'


def test_p0_chain_scope_keeps_risk_and_independent_fallbacks(tmp_path):
    """P0 业务链按已提交候选选测，验证公共组件、权限链、跨域资金与未知输入。"""
    import signal

    # macOS 上 xdist 多线程进程若在 fork 到 exec 之间阻塞，子命令自身的
    # timeout 尚未开始。用绝对路径、无 cwd 的 posix_spawn 启动单线程探针。
    command = [sys.executable, os.path.abspath(__file__), str(tmp_path)]
    paths = [str(PROJECT_ROOT / 'tests/backend'), os.environ.get('PYTHONPATH')]
    env = dict(os.environ, PYTHONOPTIMIZE='0', PYTHONPATH=os.pathsep.join(filter(None, paths)))
    with subprocess.Popen(command, env=env, close_fds=sys.platform != 'darwin') as child:
        try:
            code = child.wait(timeout=120)
        except BaseException:
            try:
                if os.name == 'posix' and os.getpgid(child.pid) == child.pid:
                    os.killpg(child.pid, signal.SIGKILL)
                else:
                    child.kill()
            except ProcessLookupError:
                pass
            raise
        assert code == 0, f'P0 业务链选测探针退出码 {code}'


def _verify_p0_chain(tmp_path, monkeypatch):
    import runpy
    release = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/local_release.py'))
    head = release['git']('rev-parse', 'HEAD')
    # 与其他开发中的未提交页面隔离，始终使用真正的 HEAD 引用图。
    root = tmp_path / 'candidate'
    subprocess.run(['git', 'clone', '-q', '--shared', '--no-checkout', str(PROJECT_ROOT), str(root)], check=True)
    subprocess.run(['git', 'checkout', '-q', '--detach', head], cwd=root, check=True)
    (root / 'node_modules').symlink_to(PROJECT_ROOT / 'node_modules', target_is_directory=True)
    monkeypatch.setitem(release['classify_test_paths'].__globals__, 'ROOT', root)
    monkeypatch.setitem(release['classify_test_paths'].__globals__, 'git',
                        lambda *args: release['call'](['git', *args], cwd=root, capture=True))
    script = 'frontend/scripts/testing/shared-ui-impact.mjs'
    (root / script).write_bytes((PROJECT_ROOT / script).read_bytes())

    def plan(*paths):
        return release['classify_test_paths'](head, head, list(paths), browser_only=False)

    funds = 'frontend/src/finance/shared/prepareFundsForm.ts'
    chart = 'frontend/src/finance/shared/FinanceAgingChart.css'
    login = 'frontend/src/settings/auth/LoginPage.tsx'
    profit = 'backend/app/business/profit_allocation/calculation.py'
    impact = release['release_impact_module']()
    assert impact._module_contract('def profit(a): return a') != impact._module_contract('def profit(b): return b')
    assert impact._module_contract('def profit(a): return a') == impact._module_contract('def profit(a): return a + 1')
    for path in (profit, 'backend/app/operations/reports/analysis.py', 'backend/app/finance/cashflow/writes/create.py'):
        selected = plan(path)
        assert (selected['severity'], selected['mode']) == ('P0', 'selected'), selected
        for area in ('business/profit_allocation/', 'operations/reports/', 'finance/'):
            assert any(area in p for p in selected['backend_paths'])
        assert selected['e2e_core'] and 'tests/e2e/cross/finance-write-ui.spec.ts' in selected['e2e_paths']
        args = next(args for title, _, args in release['gate_commands'](selected) if title == '后端选测')
        assert args[-4:] == ['-n', '4', '--dist=loadfile', '-q']
        files = runpy.run_path(str(PROJECT_ROOT / 'scripts/ops/release/file_evidence.py'))
        assert files['_targets']('后端选测', PROJECT_ROOT, args, {}, set(selected['backend_paths'])) == set(selected['backend_paths'])
    role = plan(login, 'frontend/src/settings/users/roles/RolesPanel.tsx')
    assert role['mode'] == 'selected' and role['severity'] == 'P0'
    assert any('/settings/auth/' in p for p in role['backend_paths'])
    assert any('/settings/users/' in p for p in role['frontend_paths'])
    assert 'tests/e2e/settings/auth/role-switch.spec.ts' in role['e2e_paths']
    for path in (funds, chart):
        shared = plan(path)
        assert shared['mode'] == 'selected' and shared['ui_consumers'], shared
        assert shared['e2e_core'] == (path == funds)
        assert shared['severity'] == ('P0' if path == funds else 'P3')
    mixed = plan(chart, 'frontend/src/business/installments/InstallmentsPanel.tsx',
                 'frontend/src/customers/leads/CustomerLeadPanel.tsx')
    assert mixed['mode'] == 'selected' and mixed['severity'] == 'P0' and mixed['e2e_core']
    assert set(shared['frontend_paths']) <= set(mixed['frontend_paths'])
    (root / chart).write_text('body { display: none; }')
    assert plan(chart)['mode'] == 'full'
    for unsafe in ('backend/app/settings/auth/session.py', 'backend/app/shared/orders/order_amounts.py',
                   'backend/alembic/versions/new.py', 'frontend/src/finance/shared/Missing.tsx'):
        assert plan(profit, unsafe)['mode'] == 'full'


if __name__ == '__main__':
    import faulthandler
    from pathlib import Path

    if os.name == 'posix':
        import signal

        os.setpgrp()
        # 使用信号记录卡住的位置，不在启动 Git、Node 前创建看门狗线程。
        faulthandler.register(signal.SIGALRM)
        signal.alarm(100)
    with pytest.MonkeyPatch.context() as patch:
        _verify_p0_chain(Path(sys.argv[1]), patch)
