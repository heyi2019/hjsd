"""DEPLOY-01 发布脚本的首次部署与健康检查退出码守卫。"""
from __future__ import annotations

import os
import json
import shlex
import sys
import shutil
import stat
import subprocess
from pathlib import Path
import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]
import pytest


PROJECT_ROOT = _repo.REPO_ROOT
SOURCE_SCRIPT = PROJECT_ROOT / "deploy" / "scripts" / "deploy.sh"
COMPOSE_FILE = PROJECT_ROOT / "deploy" / "docker-compose.yml"


@pytest.mark.parametrize(("fail_create", "expect_drop"), [(True, False), (False, True)])
def test_restore_drill_cleans_up_only_a_database_it_created(tmp_path, fail_create, expect_drop):
    scripts = tmp_path / "deploy" / "scripts"
    scripts.mkdir(parents=True)
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    log = tmp_path / "docker.log"
    docker = fake_bin / "docker"
    docker.write_text(f'''#!/bin/sh
echo "$*" >> {shlex.quote(str(log))}
if [ "$1" = ps ]; then echo heijin-db-1; exit 0; fi
case "$*" in *"CREATE DATABASE"*) exit {1 if fail_create else 0};; *"pg_restore -U"*) exit 1;; esac
exit 0
''', encoding="utf-8")
    docker.chmod(0o755)
    source = (PROJECT_ROOT / "deploy/scripts/restore_drill.sh").read_text(encoding="utf-8")
    source = source.replace("export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", f'export PATH="{fake_bin}:/usr/bin:/bin"')
    script = scripts / "restore_drill.sh"
    script.write_text(source, encoding="utf-8")
    dump = tmp_path / "backup.dump"
    dump.write_bytes(b"test")
    result = subprocess.run(["bash", str(script), str(dump)], capture_output=True, text=True)
    assert result.returncode != 0
    commands = log.read_text(encoding="utf-8")
    assert "CREATE DATABASE" in commands
    assert ("DROP DATABASE" in commands) is expect_drop
    assert "ON_ERROR_STOP=1" in commands


def test_0006_audit_rejects_changed_config_or_wrong_revision(monkeypatch):
    import importlib.util
    import json

    path = PROJECT_ROOT / "scripts/ops/audit_0006_form_config.py"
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
    monkeypatch.setattr(module, "build_package", lambda *args: events.append(("package", args[-1])) or tmp_path)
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
import alembic, sqlalchemy
for package in (alembic, sqlalchemy):
    assert Path(package.__file__).resolve().is_relative_to(Path('dependencies/python313-runtime').resolve())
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
    monkeypatch.delenv("HEIJIN_RELEASE_PARALLEL", raising=False)
    monkeypatch.setattr(module, "start_parallel_gate", lambda *_: pytest.fail("默认发布不得并行"))
    monkeypatch.setattr(module, "check_locks", lambda _env: None)
    monkeypatch.setattr(module, "check_production_schema", lambda _env: "b" * 64)
    monkeypatch.setattr(module, "git", lambda operation, *_: commit if operation == "rev-parse" else "")

    def call_gate(_cwd, args, _env):
        if fail_e2e and "test:e2e" in args:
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

    expected_bundle = (commit, "1.0.1", {"version": "1.0.0", "revision": "0007"}, module.required_gates()[:-1], "b" * 64, None)
    assert bundles == ([] if fail_e2e else [expected_bundle, expected_bundle])

    reports = sorted((tmp_path / "outputs/local-release/reports").glob("1.0.1-aaaaaaaaaaaa-*/release-test-report.md"))
    assert len(reports) == 2
    for path in reports:
        report = path.read_text(encoding="utf-8")
        assert "ERP 版本 | `1.0.1`" in report
        assert f"候选提交 | `{commit}`" in report
        assert "| 后端全量 | 通过 |" in report
        assert "| 前端全量 | 通过 |" in report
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
            assert "| 浏览器 E2E | 通过 |" in report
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
module.run_gates('a' * 40, '1.0.1')
"""
    process = subprocess.Popen([sys.executable, "-c", controller, str(tmp_path), str(PROJECT_ROOT)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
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
        process.wait(timeout=10)
        assert process.returncode == 143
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


def test_local_cd_accepts_intact_bundle_then_rejects_tampering(tmp_path):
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
    images = tmp_path / "images.tar.gz"
    images.write_bytes(b"images")
    source = tmp_path / "deployment.tar.gz"
    with tarfile.open(source, "w:gz") as data:
        for name in ("VERSION", "deploy/docker-compose.yml", "deploy/scripts/deploy.sh",
                     "deploy/scripts/backup_daily.sh", "frontend/nginx.conf"):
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
        "sha256": {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (images, source)},
    }
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    assert module.validate_bundle(tmp_path)["commit"] == "a" * 40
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
    record = "## 版本发布记录\n\n### V1.0.1\n**发布日期：** 待发布\n**发布时间：** 待发布\n**发布状态：** 待发布\n#### 本次更新内容\n- 修复登录页面\n"
    module.validate_pending_record(record, "1.0.1")
    with pytest.raises(ValueError, match="待发布"):
        module.validate_pending_record(record.replace("待发布", "已发布"), "1.0.1")
    with pytest.raises(ValueError, match="更新内容"):
        module.validate_pending_record(record.replace("- 修复登录页面", ""), "1.0.1")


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


@pytest.mark.parametrize("schema_changed", [False, True])
def test_local_drill_stays_on_server_and_rechecks_production_schema(monkeypatch, schema_changed):
    import importlib.util

    spec = importlib.util.spec_from_file_location("local_release_server_drill", PROJECT_ROOT / "scripts/ops/local_release.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    commit = "a" * 40
    digests = iter(["b" * 64, ("c" if schema_changed else "b") * 64])
    called = []
    monkeypatch.setattr(module, "git", lambda *_: commit)
    monkeypatch.setattr(module, "production_schema_digest", lambda: next(digests))
    monkeypatch.setattr(module, "run_server_drill", lambda candidate: called.append(candidate))
    if schema_changed:
        with pytest.raises(RuntimeError, match="线上数据库结构在演练期间发生变化"):
            module.check_production_schema({})
    else:
        assert module.check_production_schema({}) == "b" * 64
    assert called == [commit]


def test_server_drill_source_archive_rejects_sensitive_files_and_links(tmp_path):
    import importlib.util
    import io
    import tarfile

    spec = importlib.util.spec_from_file_location("local_release_drill_archive", PROJECT_ROOT / "scripts/ops/local_release.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    required = ["VERSION", "backend/alembic.ini", "backend/Dockerfile", "backend/requirements.lock.txt",
                "backend/alembic/env.py", "backend/app/core/settings.py",
                "backend/scripts/ensure_idempotency_records.py",
                "backend/scripts/release_form_field_impact.py",
                "deploy/scripts/schema_diff.py"]
    archive = tmp_path / "source.tar"

    def write_archive(extra=None):
        with tarfile.open(archive, "w") as data:
            for name in required:
                info = tarfile.TarInfo(name)
                info.size = 1
                data.addfile(info, io.BytesIO(b"x"))
            if extra:
                data.addfile(extra)

    write_archive()
    module.validate_drill_source_archive(archive)
    for invalid in (tarfile.TarInfo("backend/.env"), tarfile.TarInfo("backend/app/.env/secret"),
                    tarfile.TarInfo("backend/data/production.dump"),
                    tarfile.TarInfo("../escape")):
        write_archive(invalid)
        with pytest.raises(ValueError, match="不允许"):
            module.validate_drill_source_archive(archive)
    link = tarfile.TarInfo("backend/app/link")
    link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
    write_archive(link)
    with pytest.raises(ValueError, match="不允许"):
        module.validate_drill_source_archive(archive)


@pytest.mark.parametrize("backup_fails", [True, False])
def test_local_cd_stops_before_changes_without_backup_and_deploys_after_backup(tmp_path, monkeypatch, backup_fails):
    """备份失败不能导入镜像或覆盖配置；成功后才允许切换版本。"""
    import gzip
    import hashlib
    import importlib.util
    import io
    import json
    import secrets
    import tarfile

    path = PROJECT_ROOT / "scripts" / "ops" / "local_release_apply.py"
    spec = importlib.util.spec_from_file_location("local_release_apply_drill", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = tmp_path / "heijin"
    deploy = root / "deploy"
    (deploy / "scripts").mkdir(parents=True)
    (root / "frontend").mkdir()
    (root / "VERSION").write_text("1.0.0\n")
    (deploy / "docker-compose.yml").write_text("old compose\n")
    (root / "frontend/nginx.conf").write_text("old nginx\n")
    (deploy / ".env").write_text("APP_VERSION=1.0.0\n")
    (deploy / "scripts/deploy.sh").write_text("#!/bin/sh\nexit 0\n")
    (deploy / "scripts/backup_daily.sh").write_text(
        '#!/bin/sh\ntouch "$MARK_BACKUP"\n[ "$FAIL_BACKUP" != 1 ]\n'
    )
    monkeypatch.setattr(module, "ROOT", root)
    monkeypatch.setattr(module, "DEPLOY", deploy)
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    backend_id, frontend_id = "sha256:" + "a" * 64, "sha256:" + "b" * 64
    docker = fake_bin / "docker"
    docker.write_text('''#!/usr/bin/env python3
import os, sys
a=sys.argv[1:]
with open(os.environ['CALL_LOG'],'a') as log: log.write(' '.join(a)+'\\n')
if a[:3]==['compose','ps','-q']: print(a[3]+'-cid')
elif a[:2]==['inspect','--format']:
 print(('true' if 'Running' in a[2] else os.environ['BACKEND_ID'] if a[3]=='backend-cid' else os.environ['FRONTEND_ID']))
elif a[:3]==['image','inspect','--format']:
 print(('amd64' if 'Architecture' in a[3] else os.environ['BACKEND_ID'] if 'backend' in a[4] else os.environ['FRONTEND_ID']))
elif a[:2]==['image','inspect']: sys.exit(1)
elif a[:4]==['compose','exec','-T','db']: print('CREATE TABLE t (id int);')
elif a[:4]==['compose','exec','-T','rate-limit']: print('PONG')
elif a[:4]==['compose','ps','--status','running']: print('backend\\nfrontend\\ndb\\nrate-limit')
elif a[:1]==['load']: sys.stdin.buffer.read()
elif a[:1]==['tag']: pass
else: sys.exit(2)
''')
    docker.chmod(0o755)
    curl = fake_bin / "curl"
    curl.write_text('''#!/usr/bin/env python3
import json, os
print(json.dumps({'status':'ok','database_status':'ok','app_version':'1.0.1' if os.path.exists(os.environ['MARK_DEPLOY']) else '1.0.0'}))
''')
    curl.chmod(0o755)
    monkeypatch.setenv("PATH", str(fake_bin) + os.pathsep + os.environ["PATH"])
    monkeypatch.setenv("BACKEND_ID", backend_id)
    monkeypatch.setenv("FRONTEND_ID", frontend_id)
    monkeypatch.setenv("MARK_BACKUP", str(tmp_path / "backed-up"))
    monkeypatch.setenv("MARK_DEPLOY", str(tmp_path / "deployed"))
    monkeypatch.setenv("CALL_LOG", str(tmp_path / "docker.log"))
    monkeypatch.setenv("FAIL_BACKUP", "1" if backup_fails else "0")
    stage = Path("/tmp") / ("heijin-local-cd." + secrets.token_hex(5))
    stage.mkdir(mode=0o700)
    try:
        images = stage / "images.tar.gz"
        with gzip.open(images, "wb") as out:
            out.write(b"fake image archive")
        source = stage / "deployment.tar.gz"
        files = {
            "VERSION": b"1.0.1\n",
            "deploy/docker-compose.yml": b"new compose\n",
            "deploy/scripts/deploy.sh": b'#!/bin/sh\ntest -f "$MARK_BACKUP"\ntest "$ERP_FORM_CONFIG_EXPECTED_SHA256" = "$FORM_EXPECTED"\ntest "$ERP_EXPECTED_ALEMBIC_REVISION" = 0005\ntouch "$MARK_DEPLOY"\n',
            "deploy/scripts/backup_daily.sh": b"#!/bin/sh\nexit 0\n",
            "frontend/nginx.conf": b"new nginx\n",
        }
        with tarfile.open(source, "w:gz") as data:
            for name, body in files.items():
                entry = tarfile.TarInfo(name)
                entry.mode = 0o755 if name.endswith(".sh") else 0o644
                entry.size = len(body)
                data.addfile(entry, io.BytesIO(body))
        hashes = [hashlib.sha256(p.read_bytes()).hexdigest() for p in (images, source)]
        args = (stage, "1.0.1", "c" * 40, "1.0.0", backend_id, frontend_id,
                *hashes, module.schema_digest_bytes(b"CREATE TABLE t (id int);\n"), "d" * 64, "0005")
        monkeypatch.setenv("FORM_EXPECTED", "d" * 64)
        if backup_fails:
            with pytest.raises(subprocess.CalledProcessError):
                module.apply(*args)
            assert (root / "VERSION").read_text() == "1.0.0\n"
            assert "load" not in (tmp_path / "docker.log").read_text().splitlines()
            assert not (tmp_path / "deployed").exists()
        else:
            module.apply(*args)
            assert (root / "VERSION").read_text() == "1.0.1\n"
            assert (deploy / ".env").read_text() == "APP_VERSION=1.0.1\n"
            assert (tmp_path / "backed-up").exists() and (tmp_path / "deployed").exists()
            record = json.loads((root / ("releases/local-1.0.1-" + "c" * 12) / "release.json").read_text())
            assert record["version"] == "1.0.1" and record["previous_version"] == "1.0.0"
    finally:
        shutil.rmtree(stage)


def test_frontend_full_cloud_gate_includes_isolated_browser_tests():
    workflow = (PROJECT_ROOT / ".github" / "workflows" / "frontend-gate.yml").read_text(encoding="utf-8")
    assert "  browser-e2e:" in workflow
    job = workflow.split("  browser-e2e:", 1)[1]
    assert "inputs.full_suite" in job and "inputs.release_sha" in job
    assert "github.event_name == 'workflow_dispatch'" in job
    assert "heijin_erp_e2e" in job and "E2E_DATABASE_URL:" in job
    assert "npx playwright install --with-deps chromium" in job
    assert "npm run test:e2e" in job
    assert "E2E_RESET" not in job


def _release_tree(
    tmp_path: Path,
    *,
    curl_exit: int = 0,
    dump_exit: int = 0,
    admin_password: str | None = None,
    partial_schema: bool = False,
    empty_users: bool = False,
) -> tuple[Path, Path]:
    """创建隔离发布目录；仅替换 Docker 与 curl 这两个外部边界。"""
    deploy_dir = tmp_path / "deploy"
    script_dir = deploy_dir / "scripts"
    script_dir.mkdir(parents=True)
    script = script_dir / "deploy.sh"
    # deploy.sh 迁移前会调用同目录的 backup_daily.sh，整目录拷入才接近真实部署树。
    for source in SOURCE_SCRIPT.parent.glob("*.sh"):
        target = script_dir / source.name
        shutil.copy2(source, target)
    script.chmod(script.stat().st_mode | stat.S_IXUSR)
    env_text = "APP_ENV=production\n"
    if admin_password is not None:
        env_text += f"ADMIN_PASSWORD={admin_password}\n"
    (deploy_dir / ".env").write_text(env_text, encoding="utf-8")

    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    docker = fake_bin / "docker"
    schema_probe = "2|alembic_version|NONE|NONE" if partial_schema else "41|alembic_version|users|policy_definitions"
    docker.write_text(
        "#!/usr/bin/env bash\n"
        "set -uo pipefail\n"
        'if [ -n "${FAKE_DOCKER_ARGUMENTS:-}" ]; then printf "%s\\n" "$@" >> "$FAKE_DOCKER_ARGUMENTS"; fi\n'
        'args="$*"\n'
        'case "$args" in\n'
        '  *"ps --status running --services"*) printf "db\\nbackend\\n"; exit 0 ;;\n'
        '  *"ps -q"*) printf "fakecid0123456789\\n"; exit 0 ;;\n'
        f'  *"public.users"*) printf "{schema_probe}\\n"; exit 0 ;;\n'
        '  *"to_regclass"*"public.policy_definitions"*) printf "NONE\\n"; exit 0 ;;\n'
        '  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
        f'  *"scripts/release_form_field_impact.py"*) cd {shlex.quote(str(PROJECT_ROOT / "backend"))}; exec {shlex.quote(sys.executable)} scripts/release_form_field_impact.py ;;\n'
        # schema_probe 需要 4 列；db_snapshot 单独查询旧策略表后读取 7 列状态。
        + (
            '  *"from option_sets"*) if [ -f "$FAKE_ADMIN_FILE" ]; then '
            'printf "41|NONE|63|13|220|1|0001\\n"; else '
            'printf "41|NONE|63|13|220|0|0001\\n"; fi; exit 0 ;;\n'
            '  *"create_admin.py"*) touch "$FAKE_ADMIN_FILE"; exit 0 ;;\n'
            if empty_users else
            '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
        )
        +
        '  *"create_admin.py"*) if [ -n "${FAKE_ADMIN_FILE:-}" ]; then touch "$FAKE_ADMIN_FILE"; fi; exit 0 ;;\n'
        "  *SALEREC*) printf '28|28|21\\n'; exit 0 ;;\n"
        "  *psql*)\n"
        "    printf '1\\n'\n"
        "    exit 0 ;;\n"
        "  *pg_dump*)\n"
        f"    [[ {dump_exit} -ne 0 ]] && exit {dump_exit}\n"
        "    printf 'PGDMP fake pg_dump archive body\\n'\n"
        "    exit 0 ;;\n"
        '  *"pg_restore --list"*) printf "1; 0 0 TABLE public orders erp_app\\n2; 0 0 TABLE DATA public orders erp_app\\n"; exit 0 ;;\n'
        "esac\n"
        "exit 0\n",
        encoding="utf-8",
    )
    curl = fake_bin / "curl"
    curl.write_text(f"#!/usr/bin/env bash\nexit {curl_exit}\n", encoding="utf-8")
    # deploy.sh 的后端健康检查是 `for attempt in {1..30}; do curl ...; sleep 2; done`：
    # 失败路径要真等满 60 秒，单个用例就占全量 184.8s 的 33%（实测 61.42s）。
    # 契约测的是退出码与输出文案，不测真实等待时长，故把 sleep 短路。
    # 仍放在 fake_bin 而不是改 deploy.sh：生产脚本必须保留真实的等待语义。
    sleep = fake_bin / "sleep"
    sleep.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
    docker.chmod(0o755)
    curl.chmod(0o755)
    sleep.chmod(0o755)
    return script, fake_bin


def _run(
    script: Path, fake_bin: Path, *, extra_env: dict[str, str] | None = None
) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        **(extra_env or {}),
        "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}",
    }
    return subprocess.run(
        [str(script)], encoding="utf-8", errors="replace", capture_output=True, env=env, check=False
    )


def test_first_deployment_backs_up_empty_database_then_deploys(tmp_path):
    """首次发布：空库也必须先备份再迁移，且备份成功不阻断发布。"""
    script, fake_bin = _release_tree(tmp_path)

    result = _run(script, fake_bin)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_OK" in result.stdout, "迁移前应产出一次 pg_dump 备份"


def test_partial_schema_rebuilds_from_active_migration_chain(tmp_path):
    """只剩 Alembic 元表的半初始化库必须恢复到完整 0001 结构。"""
    script, fake_bin = _release_tree(tmp_path, partial_schema=True)

    result = _run(script, fake_bin)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "半初始化数据库" in result.stdout


@pytest.mark.parametrize("configured_dictionary_removed", [False, True])
def test_deploy_accepts_internal_archive_but_detects_lost_dictionary(tmp_path, configured_dictionary_removed):
    """历史渠道归档允许新增，用户配置词典减少仍须阻止发布。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    after = "62" if configured_dictionary_removed else "63"
    replacement = (
        '  *"from option_sets"*) '
        'if [ -f "$FAKE_MIGRATED" ]; then '
        f'case "$args" in *"GAME_REFERENCE_ARCHIVE"*) count={after} ;; *) count=$(({after} + 1)) ;; esac; '
        'else count=63; fi; printf "41|NONE|%s|13|220|1|0001\\n" "$count"; exit 0 ;;\n'
        '  *"alembic upgrade head"*) touch "$FAKE_MIGRATED"; exit 0 ;;\n'
    )
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_MIGRATED": str(tmp_path / "migrated")})
    if configured_dictionary_removed:
        assert result.returncode != 0
        assert "option_sets" in result.stdout + result.stderr
    else:
        assert result.returncode == 0, result.stdout + result.stderr


@pytest.mark.parametrize("pre_version,post_version,before,after,allowed", [
    ("0005", "0007", [[1,"HS","one"],[8,"ORDEREDIT","old"]], [[1,"HS","one"]], True),
    ("0005", "0007", [[1,"HS","one"],[8,"ORDEREDIT","old"]], [[2,"HS","new"]], False),
    ("0005", "0007", [[1,"HS","one"],[8,"ORDEREDIT","old"]], [[1,"HS","one"],[8,"ORDEREDIT","old"]], False),
    ("0007", "0007", [[1,"HS","one"]], [[1,"HS","one"]], True),
    ("0007", "0007", [[8,"ORDEREDIT","old"]], [], False),
    ("0005", "0005", [[8,"ORDEREDIT","old"]], [], False),
    ("0005", "0007", [["invalid","HS","one"]], [], False),
])
def test_deploy_preserves_field_identities_except_0006_cleanup(
    tmp_path, pre_version, post_version, before, after, allowed
):
    """仅跨越 0006 时容许四项旧表单字段删除；其他原有字段不能被新增字段掩盖。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    original = '  *"from option_sets"*) printf "41|NONE|63|13|220|1|0001\\n"; exit 0 ;;\n'
    assert original in contents
    replacement = (
        '  *"from option_sets"*) if [ -f "$FAKE_MIGRATED" ]; then '
        f'printf "41|NONE|63|13|218|1|{post_version}\\n"; else '
        f'printf "41|NONE|63|13|220|1|{pre_version}\\n"; fi; exit 0 ;;\n'
        '  *"alembic upgrade head"*) touch "$FAKE_MIGRATED"; exit 0 ;;\n'
    )
    snapshot = (
        '  *"FIELD_SNAPSHOT_JSON"*) if [ -f "$FAKE_MIGRATED" ]; then '
        f'printf "%s\\n" {shlex.quote(json.dumps(after))}; else '
        f'printf "%s\\n" {shlex.quote(json.dumps(before))}; fi; exit 0 ;;\n'
    )
    contents = contents.replace('  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n', snapshot)
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_MIGRATED": str(tmp_path / "migrated")})
    assert (result.returncode == 0) is allowed, result.stdout + result.stderr


@pytest.mark.parametrize("post_rows,allowed", [
    ([[1, "HS", "one"], [2, "HS", "new"]], True),
    ([[2, "HS", "new"]], False),
    ([[1, "HS", "changed"]], False),
])
def test_deploy_checks_fields_again_after_start(tmp_path, post_rows, allowed):
    """服务启动后允许新增字段，迁移后已有字段不得丢失或替换。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    original = '  *"FIELD_SNAPSHOT_JSON"*) printf "[]\\n"; exit 0 ;;\n'
    before = [[1, "HS", "one"]]
    replacement = (
        '  *"FIELD_SNAPSHOT_JSON"*) if [ -f "$FAKE_STARTED" ]; then '
        f'printf "%s\\n" {shlex.quote(json.dumps(post_rows))}; else '
        f'printf "%s\\n" {shlex.quote(json.dumps(before))}; fi; exit 0 ;;\n'
        '  "compose up -d") touch "$FAKE_STARTED"; exit 0 ;;\n'
    )
    contents = docker.read_text(encoding="utf-8")
    assert original in contents
    docker.write_text(contents.replace(original, replacement), encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"FAKE_STARTED": str(tmp_path / "started")})
    assert (result.returncode == 0) is allowed, result.stdout + result.stderr


def test_deploy_quiesces_backend_before_backup_and_migration(tmp_path):
    """版本化数据迁移前先停旧后端，避免备份之后产生旧编码写入。"""
    script, fake_bin = _release_tree(tmp_path)
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={"FAKE_DOCKER_ARGUMENTS": str(arguments)})
    assert result.returncode == 0, result.stdout + result.stderr
    calls = arguments.read_text(encoding="utf-8").splitlines()
    stop = calls.index("stop")
    backup = next(index for index, value in enumerate(calls) if value.startswith("pg_dump "))
    migrate = calls.index("alembic")
    verify_fields = calls.index("scripts/release_form_field_impact.py")
    start_services = calls.index("up", migrate)
    assert calls[stop + 1] == "backend"
    assert stop < backup < migrate < verify_fields < start_services


@pytest.mark.parametrize("matches", [True, False])
def test_deploy_checks_reviewed_config_after_backup_before_migration(tmp_path, matches):
    """已核查配置变化时停止迁移并恢复旧服务，未变化时继续。"""
    script, fake_bin = _release_tree(tmp_path)
    with (script.parent.parent / ".env").open("a", encoding="utf-8") as env_file:
        env_file.write("ERP_FORM_CONFIG_EXPECTED_SHA256=\n")
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8").replace(
        'case "$args" in\n',
        f'case "$args" in\n  *"scripts/release_form_config_guard.py"*) exit {0 if matches else 1} ;;\n',
        1,
    )
    docker.write_text(contents, encoding="utf-8")
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={
        "FAKE_DOCKER_ARGUMENTS": str(arguments),
        "ERP_FORM_CONFIG_EXPECTED_SHA256": "a" * 64,
    })
    calls = arguments.read_text(encoding="utf-8").splitlines()
    guard = calls.index("scripts/release_form_config_guard.py")
    backup = next(index for index, value in enumerate(calls) if value.startswith("pg_dump "))
    assert calls[guard + 1] == "a" * 64
    assert calls.index("stop") < backup < guard
    if matches:
        assert result.returncode == 0, result.stdout + result.stderr
        assert guard < calls.index("alembic")
    else:
        assert result.returncode != 0
        assert "alembic" not in calls
        assert guard < calls.index("start")


@pytest.mark.parametrize("matches", [True, False])
def test_deploy_checks_reviewed_revision_after_backup_before_migration(tmp_path, matches):
    """停写后迁移版本变化时停止并恢复旧后端。"""
    script, fake_bin = _release_tree(tmp_path)
    with (script.parent.parent / ".env").open("a", encoding="utf-8") as env_file:
        env_file.write("ERP_EXPECTED_ALEMBIC_REVISION=\n")
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8").replace(
        'case "$args" in\n',
        f'case "$args" in\n  *"RELEASE_REVISION_CHECK"*) printf "{("0005" if matches else "0004")}\\n"; exit 0 ;;\n',
        1,
    )
    docker.write_text(contents, encoding="utf-8")
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={
        "FAKE_DOCKER_ARGUMENTS": str(arguments),
        "ERP_EXPECTED_ALEMBIC_REVISION": "0005",
    })
    calls = arguments.read_text(encoding="utf-8").splitlines()
    revision_check = next(i for i, value in enumerate(calls) if "RELEASE_REVISION_CHECK" in value)
    backup = next(i for i, value in enumerate(calls) if value.startswith("pg_dump "))
    assert calls.index("stop") < backup < revision_check
    if matches:
        assert result.returncode == 0, result.stdout + result.stderr
        assert revision_check < calls.index("alembic")
    else:
        assert result.returncode != 0
        assert "alembic" not in calls
        assert revision_check < calls.index("start")


def test_backup_failure_restarts_previously_running_backend(tmp_path):
    """迁移尚未开始且备份失败时，恢复原有后端服务。"""
    script, fake_bin = _release_tree(tmp_path, dump_exit=1)
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={"FAKE_DOCKER_ARGUMENTS": str(arguments)})
    assert result.returncode != 0
    calls = arguments.read_text(encoding="utf-8").splitlines()
    assert calls.index("stop") < calls.index("start")
    assert calls[calls.index("start") + 1] == "backend"
    assert "alembic" not in calls


def test_failed_migration_does_not_restart_old_backend(tmp_path):
    """迁移结果未确认时不得自动启动可能不兼容的旧后端。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8").replace(
        'case "$args" in\n', 'case "$args" in\n  *"alembic upgrade head"*) exit 73 ;;\n', 1,
    )
    docker.write_text(contents, encoding="utf-8")
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={"FAKE_DOCKER_ARGUMENTS": str(arguments)})
    calls = arguments.read_text(encoding="utf-8").splitlines()
    assert result.returncode != 0
    assert "stop" in calls and "start" not in calls


def test_deploy_aborts_when_pre_migration_backup_fails(tmp_path):
    """备份失败必须中止发布：没有可信快照就改结构是最高危的操作。"""
    script, fake_bin = _release_tree(tmp_path, dump_exit=1)

    result = _run(script, fake_bin)

    assert result.returncode != 0
    assert "迁移前备份失败" in result.stdout + result.stderr


def test_deploy_exits_nonzero_when_post_start_health_check_fails(tmp_path):
    """服务健康检查失败必须阻止脚本报告发布成功。"""
    script, fake_bin = _release_tree(tmp_path, curl_exit=1)

    result = _run(script, fake_bin)

    assert result.returncode != 0


def test_empty_database_deployment_can_create_first_administrator(tmp_path):
    """空库创建第一个管理员后，发布不能错误地判定用户数不变量失败。"""
    script, fake_bin = _release_tree(tmp_path, admin_password="admin123456", empty_users=True)
    marker = tmp_path / "admin-created"

    result = _run(script, fake_bin, extra_env={"FAKE_ADMIN_FILE": str(marker)})

    assert result.returncode == 0, result.stdout + result.stderr
    assert marker.is_file()


def test_admin_password_is_not_exposed_in_docker_command_arguments(tmp_path):
    """创建管理员时密码随环境传入，不暴露在 Docker 命令参数中。"""
    password = "test-initial-password"
    script, fake_bin = _release_tree(tmp_path, admin_password=password, empty_users=True)
    marker = tmp_path / "admin-created"
    arguments = tmp_path / "docker-arguments"

    result = _run(script, fake_bin, extra_env={"FAKE_ADMIN_FILE": str(marker), "FAKE_DOCKER_ARGUMENTS": str(arguments)})

    assert result.returncode == 0, result.stdout + result.stderr
    assert marker.is_file()
    assert password not in arguments.read_text(encoding="utf-8")


def test_existing_users_do_not_have_their_admin_password_reset_on_deploy(tmp_path):
    """发布不应把已有管理员密码重置为服务器上的初始密码。"""
    script, fake_bin = _release_tree(tmp_path, admin_password="test-initial-password")
    marker = tmp_path / "admin-reset"

    result = _run(script, fake_bin, extra_env={"FAKE_ADMIN_FILE": str(marker)})

    assert result.returncode == 0, result.stdout + result.stderr
    assert not marker.exists()


@pytest.mark.parametrize("rollback", [False, True])
def test_deploy_accepts_current_schema_without_legacy_policy_table(tmp_path, rollback):
    """当前 0001 不含旧策略表，部署不应查询不存在的表而失败。"""
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    contents = contents.replace(
        'case "$args" in\n',
        'case "$args" in\n  *"from policy_definitions"*) echo "relation does not exist" >&2; exit 1 ;;\n',
        1,
    )
    docker.write_text(contents, encoding="utf-8")

    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={
        "FAKE_DOCKER_ARGUMENTS": str(arguments), "ERP_ROLLBACK": str(int(rollback)),
    })

    assert result.returncode == 0, result.stdout + result.stderr
    calls = arguments.read_text(encoding="utf-8").splitlines()
    provision = "scripts.ensure_idempotency_records"
    if rollback:
        assert provision not in calls
    else:
        backup = next(index for index, value in enumerate(calls) if value.startswith("pg_dump "))
        assert backup < calls.index(provision) < calls.index("up", backup)


def _reset_tree(tmp_path, *, dump_exit=0, admin_password="test-admin-secret"):
    """模拟云端 Docker 边界，真实执行备份及数据库重建脚本。"""
    deploy_script, fake_bin = _release_tree(tmp_path, dump_exit=dump_exit, admin_password=admin_password)
    docker = fake_bin / "docker"
    contents = docker.read_text(encoding="utf-8")
    contents = contents.replace(
        'case "$args" in\n',
        'case "$args" in\n'
        '  *"down -v"*) rm -f "$FAKE_ATTACHMENT"; exit 0 ;;\n'
        '  *"dropdb"*) '
        'find "$FAKE_BACKUP_ROOT" -name "*.dump" | grep -q . || exit 41; '
        'rm -f "$FAKE_BUSINESS_DATA"; exit 0 ;;\n',
        1,
    )
    docker.write_text(contents, encoding="utf-8")
    business_data = tmp_path / "business-data"
    attachment = tmp_path / "attachment"
    business_data.write_text("old order", encoding="utf-8")
    attachment.write_text("keep attachment", encoding="utf-8")
    env = {
        **os.environ,
        "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}",
        "APP_VERSION": "1.0.0",
        "RESET_DATABASE": "true",
        "FAKE_BACKUP_ROOT": str(tmp_path / "backups"),
        "FAKE_BUSINESS_DATA": str(business_data),
        "FAKE_ATTACHMENT": str(attachment),
    }
    env.pop("ADMIN_PASSWORD", None)
    return deploy_script.parent / "reset_database.sh", env, business_data, attachment


def test_database_reset_backs_up_before_clearing_and_keeps_other_volumes(tmp_path):
    """重建前先生成备份，只替换数据库；重复执行不能再清库。"""
    script, env, business_data, attachment = _reset_tree(tmp_path)
    run = lambda: subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True)

    result = run()

    assert result.returncode == 0, result.stdout + result.stderr
    assert not business_data.exists()
    assert attachment.read_text(encoding="utf-8") == "keep attachment"
    assert len(list((tmp_path / "backups").rglob("*.dump"))) == 1
    business_data.write_text("new order", encoding="utf-8")
    second = run()
    assert second.returncode != 0
    assert business_data.read_text(encoding="utf-8") == "new order"


def test_database_reset_does_not_clear_when_backup_fails(tmp_path):
    script, env, business_data, attachment = _reset_tree(tmp_path, dump_exit=1)

    result = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True)

    assert result.returncode != 0
    assert "备份失败" in result.stdout + result.stderr
    assert business_data.read_text(encoding="utf-8") == "old order"
    assert attachment.read_text(encoding="utf-8") == "keep attachment"


def test_database_reset_requires_admin_before_clearing(tmp_path):
    script, env, business_data, attachment = _reset_tree(tmp_path, admin_password=None)

    result = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True)

    assert result.returncode != 0
    assert "ADMIN_PASSWORD" in result.stdout + result.stderr
    assert business_data.read_text(encoding="utf-8") == "old order"
    assert attachment.read_text(encoding="utf-8") == "keep attachment"
    assert not list((tmp_path / "backups").rglob("*.dump"))


def test_database_reset_is_not_available_to_other_versions(tmp_path):
    script, env, business_data, attachment = _reset_tree(tmp_path)
    env["APP_VERSION"] = "1.0.1"

    result = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True)

    assert result.returncode != 0
    assert business_data.read_text(encoding="utf-8") == "old order"
    assert attachment.read_text(encoding="utf-8") == "keep attachment"
    assert not list((tmp_path / "backups").rglob("*.dump"))


def test_only_explicit_v1_release_request_enables_database_reset(tmp_path):
    """普通发布不清库；只有指定版本和明确的重建标记才选择重建。"""
    import sys

    scripts = tmp_path / "scripts" / "ops"
    scripts.mkdir(parents=True)
    helper = scripts / "release_reset_requested.py"
    source = PROJECT_ROOT / "scripts" / "ops" / helper.name
    if source.exists():
        shutil.copy2(source, helper)

    def git(*args):
        return subprocess.run(["git", *args], cwd=tmp_path, check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q")
    git("config", "user.name", "Version Test")
    git("config", "user.email", "version-test@example.invalid")
    git("config", "commit.gpgsign", "false")
    git("config", "core.hooksPath", "/dev/null")
    git("commit", "--allow-empty", "-qm", "test: baseline")
    base = git("rev-parse", "HEAD")
    git("commit", "--allow-empty", "-qm", "release: v1.0.0", "-m", "Reset-Production-Database: empty")
    run = lambda base_sha, version: subprocess.run(
        [sys.executable, str(helper), base_sha, "HEAD", version], cwd=tmp_path, capture_output=True, text=True,
    )

    selected = run(base, "1.0.0")
    assert selected.returncode == 0, selected.stderr
    assert selected.stdout.strip() == "true"
    wrong_version = run(base, "1.0.1")
    assert wrong_version.returncode != 0
    assert not wrong_version.stdout.strip()
    current = git("rev-parse", "HEAD")
    git("commit", "--allow-empty", "-qm", "fix: ordinary release")
    ordinary = run(current, "1.0.1")
    assert ordinary.returncode == 0, ordinary.stderr
    assert ordinary.stdout.strip() == "false"
    missing_v1_marker = run(current, "1.0.0")
    assert missing_v1_marker.returncode != 0
    assert not missing_v1_marker.stdout.strip()
    current = git("rev-parse", "HEAD")
    git("commit", "--allow-empty", "-qm", "release: invalid", "-m", "Reset-Production-Database: unexpected")
    invalid = run(current, "1.0.0")
    assert invalid.returncode != 0
    assert not invalid.stdout.strip()


@pytest.mark.parametrize(
    ("version", "reset_marker", "expected"),
    [("1.0.0", "\nReset-Production-Database: empty", "true"), ("1.0.1", "", "false")],
)
def test_release_workflow_outputs_the_requested_database_mode(tmp_path, version, reset_marker, expected):
    """隔离 Git 仓库中，V1 重建走全量门禁，普通发布按变更选测。"""
    import re
    import textwrap

    repo = tmp_path / "repo"
    remote = tmp_path / "remote.git"
    fake_bin = tmp_path / "bin"
    repo.mkdir()
    fake_bin.mkdir()
    scripts = repo / "scripts" / "ops"
    scripts.mkdir(parents=True)
    for name in ("auto_release.sh", "bump_version.sh", "release_record_fields.py", "release_reset_requested.py", "ci_test_scope.py"):
        source = PROJECT_ROOT / "scripts" / "ops" / name
        if source.exists():
            shutil.copy2(source, scripts / name)
    (repo / "VERSION").write_text(f"{version}\n", encoding="utf-8")
    migrations = repo / "backend" / "alembic" / "squashed_versions"
    migrations.mkdir(parents=True)
    (migrations / "release_baseline.py").write_text('revision = "0099"\n', encoding="utf-8")
    (repo / "backend" / "alembic.ini").write_text(
        "[alembic]\nversion_locations = %(here)s/alembic/squashed_versions\n", encoding="utf-8",
    )
    notes = repo / "docs" / "版本管理.md"
    notes.parent.mkdir()
    notes.write_text(
        f"# 版本管理\n\n## 版本发布记录\n\n### V{version}\n"
        "**发布日期：** 待发布\n**发布时间：** 待发布\n**发布状态：** 待发布\n"
        "#### 本次更新内容\n- 初始版本\n", encoding="utf-8",
    )

    def git(*args, cwd=repo):
        return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q", "-b", "main")
    git("config", "user.name", "Version Test")
    git("config", "user.email", "version-test@example.invalid")
    git("config", "commit.gpgsign", "false")
    git("config", "core.hooksPath", "/dev/null")
    git("add", ".")
    git("commit", "-qm", "test: baseline")
    base = git("rev-parse", "HEAD")
    git("init", "--bare", "-q", str(remote), cwd=tmp_path)
    git("remote", "add", "origin", str(remote))
    git("push", "-q", "origin", "HEAD:main")
    changed = repo / "backend" / "app" / "business" / "orders" / "sample.py"
    changed.parent.mkdir(parents=True)
    changed.write_text("example = True\n", encoding="utf-8")
    git("add", str(changed.relative_to(repo)))
    git("commit", "-qm", f"release: v{version}", "-m",
        f"Release-Version: {version}{reset_marker}")
    head = git("rev-parse", "HEAD")
    fake_gh = fake_bin / "gh"
    fake_gh.write_text("#!/usr/bin/env bash\nexit 90\n", encoding="utf-8")
    fake_gh.chmod(0o755)
    workflow = (PROJECT_ROOT / ".github" / "workflows" / "main-ci-cd.yml").read_text(encoding="utf-8")
    step = workflow.split("      - name: Bump version and summarize changes\n", 1)[1]
    commands = textwrap.dedent(re.split(r"\n  [a-zA-Z][a-zA-Z0-9_-]*:\s*\n", step.split("        run: |\n", 1)[1], maxsplit=1)[0])
    env = {
        **os.environ, "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}",
        "BASE_SHA": base, "HEAD_SHA": head, "RUNNER_TEMP": str(tmp_path),
        "GITHUB_STEP_SUMMARY": str(tmp_path / "summary"), "GITHUB_OUTPUT": str(tmp_path / "output"),
        "REPO": "local/test",
    }

    result = subprocess.run(["bash", "-c", commands], cwd=repo, env=env, capture_output=True, text=True)

    assert result.returncode == 0, result.stdout + result.stderr
    outputs = dict(line.split("=", 1) for line in (tmp_path / "output").read_text(encoding="utf-8").splitlines())
    assert outputs["sha"] == git("rev-parse", "HEAD")
    assert outputs["reset_database"] == expected
    assert outputs["full_suite"] == expected
    record = notes.read_text(encoding="utf-8")
    assert f"**前端版本：** V{version}" in record
    assert f"**后端版本：** V{version}" in record
    assert "**数据库迁移编号：** `0099`" in record
    assert "初始版本" in record
    if expected == "false":
        assert outputs["changed_paths"] == "backend/app/business/orders/sample.py"


def test_explicit_app_version_overrides_deploy_env_file(tmp_path):
    """CI 传入的发布版本必须优先于 ECS .env 中遗留的旧版本。"""
    script, fake_bin = _release_tree(tmp_path)
    script.parent.parent.joinpath(".env").write_text(
        "APP_ENV=production\nAPP_VERSION=1.0.0\n", encoding="utf-8"
    )

    result = _run(script, fake_bin, extra_env={"APP_VERSION": "1.0.1"})

    assert result.returncode == 0, result.stdout + result.stderr
    assert "发布版本 V1.0.1" in result.stdout


def test_deploy_reads_project_version_when_not_overridden(tmp_path):
    """部署包的 VERSION 决定镜像使用的项目版本。"""
    script, fake_bin = _release_tree(tmp_path)
    (tmp_path / "VERSION").write_text("2.3.4\n", encoding="utf-8")

    result = _run(script, fake_bin)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "发布版本 V2.3.4" in result.stdout


def test_backend_runtime_receives_explicit_release_version():
    """运行中的 API 健康信息必须与导入镜像的发布版本一致。"""
    compose = COMPOSE_FILE.read_text(encoding="utf-8")
    assert "APP_VERSION: ${APP_VERSION:-latest}" in compose


def test_offline_deploy_refuses_missing_rate_limit_image(tmp_path):
    script, fake_bin = _release_tree(tmp_path)
    docker = fake_bin / "docker"
    source = docker.read_text(encoding="utf-8")
    source = source.replace('case "$args" in\n', 'case "$args" in\n  *"image inspect redis:7.4-alpine"*) exit 1 ;;\n  *"image inspect"*"--format"*) printf "amd64\\n"; exit 0 ;;\n', 1)
    docker.write_text(source, encoding="utf-8")
    result = _run(script, fake_bin, extra_env={"ERP_SKIP_BUILD": "1", "APP_VERSION": "1.0.1"})
    assert result.returncode != 0
    assert "redis:7.4-alpine" in result.stdout + result.stderr


def test_local_release_provisions_only_restored_drill_before_schema_check():
    """恢复、迁移、补表和结构校验的顺序及目标库防护必须保留。"""
    source = (PROJECT_ROOT / "scripts/ops/production_drill_remote.sh").read_text(encoding="utf-8")
    restore = source.index("pg_restore")
    upgrade = source.index("['alembic', 'upgrade', 'head']")
    provision = source.index("'scripts.ensure_idempotency_records'")
    diff = source.index("'/candidate/deploy/scripts/schema_diff.py'")
    assert restore < upgrade < provision < diff
    assert "heijin_erp_drill_[0-9a-f]{20}" in source
    assert "SELECT current_database()" in source
    assert "DROP DATABASE IF EXISTS" in source
    assert "trap cleanup EXIT" in source


def test_drill_provision_rejects_nonlocal_or_unowned_database():
    """补表连接只允许本机 5433 和精确生成的演练库名。"""
    from scripts.ensure_idempotency_records import drill_database_url
    from sqlalchemy.engine import make_url

    base = "postgresql+psycopg://erp_app@127.0.0.1:5433/heijin_erp_dev"
    name = "heijin_erp_drill_" + "a" * 20
    assert make_url(drill_database_url(base, name)).database == name
    for invalid_base, invalid_name in [
        (base, "heijin_erp_dev"), (base, name + "x"),
        (base.replace("127.0.0.1", "192.0.2.1"), name),
        (base.replace("5433", "5432"), name),
        (base.replace("heijin_erp_dev", "production"), name),
        (base + "?host=192.0.2.1", name),
    ]:
        with pytest.raises(ValueError):
            drill_database_url(invalid_base, invalid_name)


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


def test_release_failure_locations_ignore_unrelated_diagnostics():
    import importlib.util
    spec = importlib.util.spec_from_file_location('release_failure_filter', PROJECT_ROOT / 'scripts/ops/local_release.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    output = 'PASS tests/frontend/unit/other.test.ts:9\nwarning tests/backend/unit/test_other.py:12\ntests/backend/unit/test_real.py:45: AssertionError\n'
    result = module.safe_test_failures(output)
    assert result == 'tests/backend/unit/test_real.py:45'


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
