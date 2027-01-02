"""DEPLOY-01 发布脚本的首次部署与健康检查退出码守卫。"""


from __future__ import annotations

from deploy_contract_support import _release_tree, _reset_tree, _run


import os


import shlex




import shutil




import subprocess


from pathlib import Path


import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]


import pytest


PROJECT_ROOT = _repo.REPO_ROOT


SOURCE_SCRIPT = PROJECT_ROOT / "deploy" / "scripts" / "deploy.sh"


COMPOSE_FILE = PROJECT_ROOT / "deploy" / "docker-compose.yml"


@pytest.mark.parametrize(("scenario", "code"), [
    ("create", 2), ("restore", 2), ("digest", 2), ("cleanup", 2),
    ("version", 1), ("orphan", 1), ("duplicate", 1), ("ok", 0),
])
def test_restore_drill_cleans_up_only_a_database_it_created(tmp_path, scenario, code):
    """指定包校验、迁移版本、关联完整性和临时库清理必须全部成功。"""
    import hashlib

    scripts = tmp_path / "deploy" / "scripts"
    scripts.mkdir(parents=True)
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    log = tmp_path / "docker.log"
    docker = fake_bin / "docker"
    docker.write_text(f'''#!/bin/sh
echo "$*" >> {shlex.quote(str(log))}
if [ "$1" = ps ]; then echo heijin-db-1; exit 0; fi
case "$*" in
  *"CREATE DATABASE"*) exit {int(scenario == "create")} ;;
  *"DROP DATABASE"*) exit {int(scenario == "cleanup")} ;;
  *"pg_restore -U"*) exit {int(scenario == "restore")} ;;
  *"select "*)
    echo "tables=91 version={'old' if scenario == 'version' else 'latest'} pools=5 sequences=33 作废残留=0 cancel标签=取消"
    echo "orphan_contracts=0 orphan_periods=0 negative_flows=0 duplicate_stocks=0 duplicate_events=0"
    echo "orphan_stocks=0 orphan_events=0 orphan_flows={int(scenario == 'orphan')} duplicate_orders=0 duplicate_flows={int(scenario == 'duplicate')}" ;;
esac
exit 0
''', encoding="utf-8")
    docker.chmod(0o755)
    notifications = tmp_path / "notifications.log"
    osascript = fake_bin / "osascript"
    osascript.write_text(f'#!/bin/sh\nprintf "%s\\n" "$*" >> {shlex.quote(str(notifications))}\n', encoding="utf-8")
    osascript.chmod(0o755)
    source = (PROJECT_ROOT / "deploy/scripts/restore_drill.sh").read_text(encoding="utf-8")
    source = source.replace("export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", f'export PATH="{fake_bin}:/usr/bin:/bin"')
    script = scripts / "restore_drill.sh"
    script.write_text(source, encoding="utf-8")
    dump = tmp_path / "backup.dump"
    dump.write_bytes(b"test")
    sidecar = tmp_path / "backup.dump.sha256"
    digest = hashlib.sha256(b"other" if scenario == "digest" else dump.read_bytes()).hexdigest()
    sidecar.write_text(f"{digest}  backup.dump\n", encoding="utf-8")
    python = fake_bin / "drill-python"
    python.write_text('#!/bin/sh\nif [ "$1" = -c ]; then echo latest; fi\n', encoding="utf-8")
    python.chmod(0o755)
    env = dict(os.environ, ERP_DRILL_PYTHON=str(python), ERP_PG_CONTAINER="heijin-db-1", TMPDIR=str(tmp_path))
    result = subprocess.run(["bash", str(script), str(dump)], capture_output=True, text=True, env=env)
    assert result.returncode == code, result.stdout + result.stderr
    commands = log.read_text(encoding="utf-8")
    assert ("CREATE DATABASE" in commands) is (scenario != "digest")
    assert ("DROP DATABASE" in commands) is (scenario not in {"create", "digest"})
    assert not list(tmp_path.glob("restore-drill.*"))
    assert ("全部通过" in result.stdout) is (code == 0)
    if scenario != "digest":
        assert "ON_ERROR_STOP=1" in commands
    if code:
        assert "ERP恢复演练" in notifications.read_text(encoding="utf-8")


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
    with pytest.raises(ValueError, match="缺少必需文件"):
        module.validate_drill_source_archive(archive)
    ownership = "backend/scripts/maintenance/backfill_team_ownership.py"
    assert ownership in module.DRILL_SOURCE_PATHS
    required.append(ownership)
    write_archive()
    module.validate_drill_source_archive(archive)
    for invalid in (tarfile.TarInfo("backend/.env"), tarfile.TarInfo("backend/app/.env/secret"),
                    tarfile.TarInfo("backend/data/production.dump"),
                    tarfile.TarInfo("backend/scripts/maintenance/unrelated.py"), tarfile.TarInfo("../escape")):
        write_archive(invalid)
        with pytest.raises(ValueError, match="不允许"):
            module.validate_drill_source_archive(archive)
    link = tarfile.TarInfo("backend/app/link")
    link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
    write_archive(link)
    with pytest.raises(ValueError, match="不允许"):
        module.validate_drill_source_archive(archive)


@pytest.mark.parametrize(("backup_fails", "health_fails"), [(True, False), (False, True), (False, False)])
def test_local_cd_stops_before_changes_without_backup_and_deploys_after_backup(tmp_path, monkeypatch, backup_fails, health_fails):
    """备份失败不能切换版本；部署或健康检查失败不能生成发布凭据。"""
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
deployed=os.path.exists(os.environ['MARK_DEPLOY'])
print(json.dumps({'status':'error' if deployed and os.environ['FAIL_HEALTH']=='1' else 'ok','database_status':'ok','app_version':'1.0.1' if deployed else '1.0.0'}))
''')
    curl.chmod(0o755)
    monkeypatch.setenv("PATH", str(fake_bin) + os.pathsep + os.environ["PATH"])
    monkeypatch.setenv("BACKEND_ID", backend_id)
    monkeypatch.setenv("FRONTEND_ID", frontend_id)
    monkeypatch.setenv("MARK_BACKUP", str(tmp_path / "backed-up"))
    monkeypatch.setenv("MARK_DEPLOY", str(tmp_path / "deployed"))
    monkeypatch.setenv("CALL_LOG", str(tmp_path / "docker.log"))
    monkeypatch.setenv("FAIL_BACKUP", "1" if backup_fails else "0")
    monkeypatch.setenv("FAIL_HEALTH", "1" if health_fails else "0")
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
            "deploy/scripts/publish_release_receipt.py": (PROJECT_ROOT / "deploy/scripts/publish_release_receipt.py").read_bytes(),
            "frontend/nginx.conf": b"new nginx\n",
        }
        with tarfile.open(source, "w:gz") as data:
            for name, body in files.items():
                entry = tarfile.TarInfo(name)
                entry.mode = 0o755 if name.endswith(".sh") else 0o644
                entry.size = len(body)
                data.addfile(entry, io.BytesIO(body))
        hashes = [hashlib.sha256(p.read_bytes()).hexdigest() for p in (images, source)]
        reader = stage / "inventory.py"
        shutil.copy2(path.parent / "release/increment_inventory.py", reader)
        helpers = module.runpy.run_path(str(reader))
        increments = helpers["inventory"](root)
        args = (stage, "1.0.1", "c" * 40, "1.0.0", backend_id, frontend_id,
                *hashes, module.schema_digest_bytes(b"CREATE TABLE t (id int);\n"), "d" * 64, "0005",
                helpers["inventory_digest"](increments), module.sha256(reader))
        change = deploy / ".increment-history/increment-new"
        change.mkdir(parents=True)
        new_receipt = change / "receipt.json"
        new_receipt.write_text(json.dumps({"status": "verified", "order_ns": 1, "release_base": "1.0.0",
                                           "source_commits": ["f" * 40], "mount": "/app"}))
        with pytest.raises(ValueError, match="线上增量已变化"):
            module.apply(*args)
        assert not (tmp_path / "backed-up").exists()
        new_receipt.write_text(json.dumps({"status": "rolled_back"}))
        monkeypatch.setenv("FORM_EXPECTED", "d" * 64)
        if backup_fails:
            with pytest.raises(subprocess.CalledProcessError):
                module.apply(*args)
            assert (root / "VERSION").read_text() == "1.0.0\n"
            assert "load" not in (tmp_path / "docker.log").read_text().splitlines()
            assert not (tmp_path / "deployed").exists()
            assert not (root / "release-info" / "1.0.1.json").exists()
        elif health_fails:
            with pytest.raises(RuntimeError, match="健康状态或版本"):
                module.apply(*args)
            assert (tmp_path / "deployed").exists()
            assert not (root / "release-info" / "1.0.1.json").exists()
        else:
            module.apply(*args)
            assert (root / "VERSION").read_text() == "1.0.1\n"
            assert (deploy / ".env").read_text() == "APP_VERSION=1.0.1\n"
            assert (tmp_path / "backed-up").exists() and (tmp_path / "deployed").exists()
            record = json.loads((root / ("releases/local-1.0.1-" + "c" * 12) / "release.json").read_text())
            assert record["version"] == "1.0.1" and record["previous_version"] == "1.0.0"
            assert record["commit"] == "c" * 40
            assert record["increments"] == increments
            assert record["backend_image"] == backend_id and record["frontend_image"] == frontend_id
            receipt = json.loads((root / "release-info" / "1.0.1.json").read_text())
            assert receipt == {"version": "1.0.1", "published_at": record["published_at"]}
    finally:
        shutil.rmtree(stage)


def test_deploy_quiesces_backend_before_backup_and_migration(tmp_path):
    """版本化数据迁移前先停旧后端，避免备份之后产生旧编码写入。"""
    script, fake_bin = _release_tree(tmp_path)
    arguments = tmp_path / "docker-arguments"
    result = _run(script, fake_bin, extra_env={"FAKE_DOCKER_ARGUMENTS": str(arguments)})
    assert result.returncode == 0, result.stdout + result.stderr
    assert "BACKUP_OK" in result.stdout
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
    assert "迁移前备份失败" in result.stdout + result.stderr
    calls = arguments.read_text(encoding="utf-8").splitlines()
    assert calls.index("stop") < calls.index("start")
    assert calls[calls.index("start") + 1] == "backend"
    assert "alembic" not in calls




def test_existing_users_do_not_have_their_admin_password_reset_on_deploy(tmp_path):
    """发布不应把已有管理员密码重置为服务器上的初始密码。"""
    script, fake_bin = _release_tree(tmp_path, admin_password="test-initial-password")
    marker = tmp_path / "admin-reset"

    result = _run(script, fake_bin, extra_env={"FAKE_ADMIN_FILE": str(marker)})

    assert result.returncode == 0, result.stdout + result.stderr
    assert not marker.exists()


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

    scripts = tmp_path / "scripts" / "ops" / "release"
    scripts.mkdir(parents=True)
    helper = scripts / "release_reset_requested.py"
    source = PROJECT_ROOT / "scripts" / "ops" / "release" / helper.name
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


def test_server_drill_uses_candidate_runtime_and_cleans_it_before_exit():
    """候选源码每次挂载，缓存层只安装候选锁文件中的依赖。"""
    source = (PROJECT_ROOT / "scripts/ops/production_drill_remote.sh").read_text(encoding="utf-8")
    assert source.index('docker build ') < source.index('pg_dump')
    assert 'sha256sum backend/Dockerfile backend/requirements.lock.txt' in source
    assert 'heijin-drill-runtime:$runtime_key' in source
    assert '--target runtime-deps' in source
    assert 'docker image rm "$candidate_image"' not in source
    assert 'rm -rf -- "$stage"' in source
    dockerfile = (PROJECT_ROOT / "backend/Dockerfile").read_text(encoding="utf-8")
    assert dockerfile.index("FROM runtime-deps AS runtime") < dockerfile.index("COPY backend/app")
    assert '--entrypoint python3 "$candidate_image"' in source


def test_server_drill_checks_installed_server_packages_without_desktop_dependencies(tmp_path):
    """生产演练仅排除本机助手依赖，拒绝删减锁文件、漏装和版本漂移。"""
    import sys

    source = (PROJECT_ROOT / "scripts/ops/production_drill_remote.sh").read_text(encoding="utf-8")
    check = source[source.index("dockerfile = Path("):source.index("engine = create_engine(")]
    check = check.replace("/candidate/backend/", "").replace("/app/requirements.server.txt", "requirements.server.txt")
    program = "import re, sys\nfrom pathlib import Path\nfrom importlib.metadata import version\n" + check
    (tmp_path / "Dockerfile").write_text(f"FROM python:{sys.version_info.major}.{sys.version_info.minor}-slim-bookworm\n")
    (tmp_path / "requirements.lock.txt").write_text("playwright==1.0\npyee==1.0\nfastapi==2.0\n")
    server = tmp_path / "requirements.server.txt"
    server.write_text("fastapi==2.0\n")
    metadata = tmp_path / "fastapi-2.0.dist-info" / "METADATA"
    metadata.parent.mkdir()
    metadata.write_text("Name: fastapi\nVersion: 2.0\n")

    def run():
        return subprocess.run([sys.executable, "-ES", "-c", program], cwd=tmp_path, text=True, capture_output=True)

    valid = run()
    assert valid.returncode == 0, valid.stderr
    server.write_text("")
    assert run().returncode != 0
    server.write_text("fastapi==2.0\n")
    metadata.write_text("Name: fastapi\nVersion: 1.0\n")
    assert run().returncode != 0
    metadata.unlink()
    assert run().returncode != 0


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
