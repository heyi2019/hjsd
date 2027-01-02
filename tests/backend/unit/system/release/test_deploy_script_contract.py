"""DEPLOY-01 发布脚本的首次部署与健康检查退出码守卫。"""
from __future__ import annotations

from deploy_contract_support import _release_tree, _run

import os
import shutil
import subprocess
import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]
import pytest


PROJECT_ROOT = _repo.REPO_ROOT
SOURCE_SCRIPT = PROJECT_ROOT / "deploy" / "scripts" / "deploy.sh"
COMPOSE_FILE = PROJECT_ROOT / "deploy" / "docker-compose.yml"


def test_public_release_receipt_is_atomic_validated_and_keeps_original_time(tmp_path):
    import importlib.util
    import json

    path = PROJECT_ROOT / "deploy/scripts/publish_release_receipt.py"
    spec = importlib.util.spec_from_file_location("publish_release_receipt", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    directory = tmp_path / "release-info"
    first = "2026-12-09T09:13:37+00:00"
    assert module.write_release_receipt("1.4.1", first, directory) == first
    assert json.loads((directory / "1.4.1.json").read_text()) == {"version": "1.4.1", "published_at": first}
    assert module.write_release_receipt("1.4.1", "2026-12-10T00:00:00+00:00", directory) == first
    with pytest.raises(ValueError):
        module.write_release_receipt("../secret", first, directory)
    with pytest.raises(ValueError):
        module.write_release_receipt("1.4.2", "2026-12-09T09:13:37", directory)
    assert not (directory / "1.4.2.json").exists()


def test_github_release_requires_matching_health_before_public_receipt(tmp_path):
    import textwrap

    workflow = (PROJECT_ROOT / ".github/workflows/deploy-production.yml").read_text(encoding="utf-8")
    deploy = workflow.split("      - name: Deploy and verify production\n", 1)[1].split("      - name: Capture verified release time\n", 1)[0]
    receipt = workflow.split("      - name: Capture verified release time\n", 1)[1].split("      - name: Collect deployment diagnostics\n", 1)[0]
    assert "database_status" in deploy and "app_version" in deploy and "APP_VERSION" in deploy
    assert "success()" in receipt and "wait_for_gates" in receipt
    assert "scripts/publish_release_receipt.py" in receipt and "RELEASE_PUBLISHED_AT" in receipt
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    ssh = fake_bin / "ssh"
    ssh.write_text("#!/bin/sh\n[ \"$FAIL_SSH\" != 1 ] || exit 1\ncase \"$*\" in *scripts/publish_release_receipt.py*) echo 2026-12-09T09:13:37+00:00;; *) exit 1;; esac\n")
    ssh.chmod(0o755)
    run = textwrap.dedent(receipt.split("        run: |\n", 1)[1])
    env = {**os.environ, "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}", "ECS_PORT": "22",
           "ECS_USER": "tester", "ECS_HOST": "invalid.example", "APP_VERSION": "1.4.1",
           "GITHUB_ENV": str(tmp_path / "github-env"), "FAIL_SSH": "0"}
    result = subprocess.run(["bash", "-c", run], env=env, text=True, capture_output=True)
    assert result.returncode == 0, result.stderr
    assert (tmp_path / "github-env").read_text().strip() == "RELEASE_PUBLISHED_AT=2026-12-09T09:13:37+00:00"
    (tmp_path / "github-env").unlink()
    failed = subprocess.run(["bash", "-c", run], env={**env, "FAIL_SSH": "1"}, text=True, capture_output=True)
    assert failed.returncode != 0 and not (tmp_path / "github-env").exists()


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
    (scripts / "release").mkdir(parents=True)
    for name in ("auto_release.sh", "bump_version.sh", "release/release_record_fields.py", "release/release_reset_requested.py", "ci_test_scope.py"):
        source = PROJECT_ROOT / "scripts" / "ops" / name
        if source.exists():
            shutil.copy2(source, scripts / name)
    (repo / "VERSION").write_text(f"{version}\n", encoding="utf-8")
    (repo / "frontend/H5").mkdir(parents=True)
    (repo / "frontend/VERSION").write_text("1.0.0\n", encoding="utf-8")
    (repo / "frontend/H5/VERSION").write_text("1.1.0\n", encoding="utf-8")
    migrations = repo / "backend" / "alembic" / "squashed_versions"
    migrations.mkdir(parents=True)
    (migrations / "release_baseline.py").write_text('revision = "0099"\n', encoding="utf-8")
    (repo / "backend" / "alembic.ini").write_text(
        "[alembic]\nversion_locations = %(here)s/alembic/squashed_versions\n", encoding="utf-8",
    )
    notes = repo / "docs" / "版本管理.md"
    notes.parent.mkdir()
    notes.write_text(
        f"# 版本管理\n\n## 版本发布记录\n\n### V{version}\n**版本号：** V{version}\n"
        "**发布日期：** 待发布\n**发布时间：** 待发布\n**发布状态：** 待发布\n"
        "#### 本次更新内容\n- 【H5】初始版本\n", encoding="utf-8",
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
    assert git("show", "HEAD:frontend/VERSION") == "1.0.0"
    assert git("show", "HEAD:frontend/H5/VERSION") == "1.1.1"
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


def test_backend_runtime_receives_explicit_release_version():
    """运行中的 API 健康信息必须与导入镜像的发布版本一致。"""
    compose = COMPOSE_FILE.read_text(encoding="utf-8")
    assert "APP_VERSION: ${APP_VERSION:-latest}" in compose


@pytest.mark.parametrize("rollback,health", [(False, True), (False, False), (True, True)])
def test_finder_release_training_only_after_healthy_forward_deploy(tmp_path, rollback, health):
    """正常发布先查后写，健康检查失败只查不写，回滚不执行新版本的导入模块。"""
    script, fake_bin = _release_tree(tmp_path, curl_exit=0 if health else 1)
    log = tmp_path / "args"
    result = _run(script, fake_bin, extra_env={"FAKE_DOCKER_ARGUMENTS": str(log), "ERP_ROLLBACK": str(int(rollback))})
    assert (result.returncode == 0) == health, result.stdout + result.stderr
    calls = log.read_text().splitlines()
    modes = [calls[i + 1] for i, arg in enumerate(calls) if arg == "app.workbench.ai_finder.release_training"]
    assert modes == ([] if rollback else ["--check", "--apply"] if health else ["--check"])


def test_production_services_bound_container_logs():
    """所有正式服务都要显式限制单个日志大小和保留数量。"""
    import re

    text = (PROJECT_ROOT / "deploy/docker-compose.yml").read_text(encoding="utf-8")
    assert 'driver: json-file' in text and 'max-size: "10m"' in text and 'max-file: "3"' in text
    services = text.split("\nservices:\n", 1)[1].split("\nvolumes:", 1)[0]
    blocks = re.split(r"(?m)^  [\w-]+:\s*$", services)[1:]
    assert len(blocks) >= 4
    assert all("    logging: *bounded-logs" in block for block in blocks)
