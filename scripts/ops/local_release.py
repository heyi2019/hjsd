#!/usr/bin/env python3
"""本地 CI/CD：固定 dev 提交、完整检查并生成待审核发布包。"""
from __future__ import annotations

import argparse
import ast
import hashlib
import importlib.util
import ipaddress
import json
import os
import re
import runpy
import secrets
import shlex
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import threading
from collections import deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import ExitStack, contextmanager, redirect_stdout
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[2]
PY313 = "/Users/aries/Applications/Python_3.13/bin/python3"
SSH_TARGET = "heijin-prod"
STATIC_COMMANDS = runpy.run_path(str(ROOT / "backend/scripts/checks/static_gates.py"))["static_commands"]
IMAGE_LAYERS = runpy.run_path(str(ROOT / "scripts/ops/release/image_layers.py"))


GATE_PREVIEW = runpy.run_path(str(ROOT / "scripts/ops/release/gate_preview.py"))
INVENTORY = ROOT / "scripts/ops/release/increment_inventory.py"
RECONCILE = runpy.run_path(str(ROOT / "scripts/ops/release/merge_increments.py"))["reconcile"]


def failure_detail(exc: BaseException) -> str:
    """只保留可安全公开的失败类型和退出码，不记录命令或输出。"""
    if isinstance(exc, subprocess.CalledProcessError):
        return f"命令退出码 {exc.returncode}"
    return f"异常类型 {type(exc).__name__}"


def safe_test_failures(output: str) -> str:
    """提取仓库测试路径、静态测试名和断言位置；不留参数或运行时值。"""
    found = []
    for line in output.splitlines():
        match = re.search(r"(tests/(?:backend|frontend|e2e)/[A-Za-z0-9_./-]+\.(?:py|tsx?|mjs))(?:(::[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)*)|:(\d+))", line)
        is_failure_location = bool(
            match and match.group(3) and
            (re.search(r":\s*(?:AssertionError|Failed|[A-Za-z]+Error)\b", line[match.end():])
             or re.match(r"^\s*(?:❯|at)\s+", line))
        )
        if match and (is_failure_location or "FAILED " in line):
            value = match.group(1) + (match.group(2) or (":" + match.group(3)))
            if value not in found:
                found.append(value)
        elif re.search(r"\bFAIL\b", line):
            file_match = re.search(r"tests/(?:frontend|e2e)/[A-Za-z0-9_./-]+\.(?:tsx?|mjs)", line)
            if file_match and file_match.group() not in found:
                found.append(file_match.group())
    return "\n".join(found[:100])


def safe_assertion_source(location: str) -> str | None:
    """只展示仓库 Python assert 源码，移除所有字面量及断言消息。"""
    match = re.fullmatch(r"(tests/backend/[A-Za-z0-9_./-]+\.py):(\d+)", location)
    if not match:
        return None
    if int(match.group(2)) < 1:
        return None
    path = (ROOT / match.group(1)).resolve()
    if not path.is_relative_to((ROOT / "tests/backend").resolve()):
        return None
    try:
        line = path.read_text(encoding="utf-8").splitlines()[int(match.group(2)) - 1].strip()
        tree = ast.parse(line)
        if len(tree.body) != 1 or not isinstance(tree.body[0], ast.Assert):
            return None
        if any(isinstance(node, (ast.JoinedStr, ast.NamedExpr)) for node in ast.walk(tree)):
            return None
        tree.body[0].msg = None
        class Redact(ast.NodeTransformer):
            def visit_Constant(self, node):
                return ast.copy_location(ast.Constant(value="<已隐藏>"), node)
        return ast.unparse(ast.fix_missing_locations(Redact().visit(tree)))
    except (OSError, UnicodeError, IndexError, ValueError, SyntaxError):
        return None


def capture_gate_output(process: subprocess.Popen) -> None:
    process.safe_failures = []
    def consume():
        for line in process.stdout:
            print(line, end="", flush=True)
            safe = safe_test_failures(line)
            for item in safe.splitlines():
                if item not in process.safe_failures and len(process.safe_failures) < 100:
                    process.safe_failures.append(item)
    process.reader = threading.Thread(target=consume, daemon=True)
    process.reader.start()


def finish_gate_output(process: subprocess.Popen) -> list[str]:
    reader = getattr(process, "reader", None)
    if reader:
        reader.join(timeout=5)
    return getattr(process, "safe_failures", [])


def ssh_command() -> list[str]:
    address = os.environ.get("HEIJIN_RELEASE_SSH_BIND_IP", "")
    if address:
        ipaddress.IPv4Address(address)
        return ["ssh", "-b", address, "-o", "ProxyCommand=none", "-o", "ProxyJump=none"]
    if os.environ.get("HEIJIN_RELEASE_USE_TUN") == "1":
        verify_tun_route()
        return ["ssh", "-o", "ProxyCommand=none", "-o", "ProxyJump=none"]
    return ["ssh"]


def ensure_tun_route(host: str) -> None:
    route = subprocess.check_output(["route", "-n", "get", host], text=True, stderr=subprocess.DEVNULL, timeout=10)
    if not re.search(r"(?m)^\s*interface:\s*utun\d+\s*$", route):
        raise ValueError("服务器路由未经过 TUN，请检查代理连接")


def verify_tun_route() -> None:
    config = subprocess.check_output(["ssh", "-G", SSH_TARGET], text=True, stderr=subprocess.DEVNULL, timeout=10)
    host = next((line.split(maxsplit=1)[1] for line in config.splitlines() if line.startswith("hostname ")), None)
    if not host:
        raise ValueError("无法解析生产 SSH 主机")
    ensure_tun_route(host)


def ssh_route_hint(route: str) -> str:
    if re.search(r"(?m)^\s*interface:\s*utun\d+\s*$", route):
        return "目标路由经过 TUN；请检查代理路由，并用物理网卡地址绑定 SSH 验证。"
    return ""


def diagnose_ssh_route() -> str:
    try:
        config = subprocess.check_output(['ssh', '-G', SSH_TARGET], text=True, stderr=subprocess.DEVNULL, timeout=10)
        host = next(line.split(maxsplit=1)[1] for line in config.splitlines() if line.startswith('hostname '))
        route = subprocess.check_output(['route', '-n', 'get', host], text=True, stderr=subprocess.DEVNULL, timeout=10)
        return ssh_route_hint(route)
    except (OSError, subprocess.SubprocessError, StopIteration, IndexError):
        return ''


def validate_candidate(branch: str, commit: str, remote: str, dirty: bool,
                       version: str, production_version: str) -> None:
    if branch != "dev":
        raise ValueError("仅允许从 dev 准备本地发布")
    if dirty:
        raise ValueError("工作区有未提交文件，无法保证测试与构建一致")
    if not re.fullmatch(r"[0-9a-f]{40}", commit) or commit != remote:
        raise ValueError("本地提交与远端 dev 不一致")
    pattern = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
    if not re.fullmatch(pattern, version) or not re.fullmatch(pattern, production_version):
        raise ValueError("版本号必须是 x.y.z")
    if tuple(map(int, version.split("."))) <= tuple(map(int, production_version.split("."))):
        raise ValueError("候选版本必须高于线上版本，禁止覆盖或降级")


def validate_pending_record(text: str, version: str) -> None:
    heading = re.search(r"^## 版本发布记录\s*$", text, re.M)
    if not heading:
        raise ValueError("缺少待发布记录")
    tail = text[heading.end():]
    matches = list(re.finditer(rf"^### V{re.escape(version)}\s*$", tail, re.M))
    if len(matches) != 1:
        raise ValueError("待发布版本记录缺失或重复")
    start = matches[0].end()
    next_section = re.search(r"^#{2,3} ", tail[start:], re.M)
    section = tail[start:start + next_section.start()] if next_section else tail[start:]
    version_fields = re.findall(r"^\*\*版本号：\*\*[ \t]*([^\n]+)$", section, re.M)
    if version_fields != [f"V{version}"]:
        raise ValueError("待发布记录版本号与候选版本不一致")
    for field in ("发布日期", "发布时间", "发布状态"):
        if len(re.findall(rf"^\*\*{field}：\*\* 待发布\s*$", section, re.M)) != 1:
            raise ValueError("待发布版本记录不完整")
    details = re.search(r"^#### 本次更新内容\s*$([\s\S]*?)(?=^#{2,4} |\Z)", section, re.M)
    if not details or not re.search(r"^-\s+\S", details.group(1), re.M):
        raise ValueError("待发布记录缺少更新内容")


def call(args: list[str], *, cwd: Path = ROOT, env: dict[str, str] | None = None,
         input_text: str | None = None, capture: bool = False) -> str:
    result = subprocess.run(args, cwd=cwd, env=env, input=input_text, text=True,
                            stdout=subprocess.PIPE if capture else None, check=True)
    return result.stdout.strip() if capture else ""


def git(*args: str) -> str:
    return call(["git", *args], capture=True)


def remote_state() -> dict[str, str]:
    script = r'''set -euo pipefail
cd /opt/heijin/deploy
version=$(tr -d '\r\n' < /opt/heijin/VERSION)
case "$version" in *[!0-9.]*|'') exit 1;; esac
backend=$(docker compose ps -q backend)
frontend=$(docker compose ps -q frontend)
test -n "$backend" && test -n "$frontend"
backend_image=$(docker inspect --format '{{.Image}}' "$backend")
frontend_image=$(docker inspect --format '{{.Image}}' "$frontend")
test "$(docker inspect --format '{{.State.Running}}' "$backend")" = true
test "$(docker inspect --format '{{.State.Running}}' "$frontend")" = true
test "$(docker image inspect --format '{{.Id}}' "heijin-backend:$version")" = "$backend_image"
test "$(docker image inspect --format '{{.Id}}' "heijin-frontend:$version")" = "$frontend_image"
test "$(docker image inspect --format '{{.Architecture}}' redis:7.4-alpine)" = amd64
test "$(docker compose exec -T rate-limit redis-cli ping </dev/null)" = PONG
curl -fsS --max-time 10 http://127.0.0.1/api/health | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("status")=="ok" and d.get("database_status")=="ok" and d.get("app_version")==sys.argv[1]' "$version"
revision=$(docker compose exec -T db sh -c 'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "BEGIN TRANSACTION READ ONLY; SELECT version_num FROM alembic_version; COMMIT;"' </dev/null)
printf '%s\n%s\n%s\n%s\n' "$version" "$backend_image" "$frontend_image" "$revision"
python3 - "$version" "$backend_image" "$frontend_image" <<'PY'
import glob, json, re, sys
commits = set()
for path in glob.glob('/opt/heijin/releases/local-*/release.json'):
    try:
        with open(path, encoding='utf-8') as f:
            record = json.load(f)
        if (record.get('version'), record.get('backend_image'), record.get('frontend_image')) == tuple(sys.argv[1:]):
            commit = record.get('commit')
            if isinstance(commit, str) and re.fullmatch(r'[0-9a-f]{40}', commit):
                commits.add(commit)
    except (OSError, ValueError, TypeError, AttributeError):
        pass
print(next(iter(commits)) if len(commits) == 1 else '-')
PY
'''
    script += "python3 - <<'INVENTORY'\n" + INVENTORY.read_text() + "\nINVENTORY\n"
    try:
        lines = call([*ssh_command(), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", SSH_TARGET, "bash", "-s"],
                     input_text=script, capture=True).splitlines()
    except subprocess.CalledProcessError as exc:
        hint = diagnose_ssh_route()
        raise RuntimeError("生产 SSH 或远端预检失败。" + hint) from exc
    if (len(lines) != 6 or not all(re.fullmatch(r"sha256:[0-9a-f]{64}", x) for x in lines[1:3])
            or not re.fullmatch(r"[A-Za-z0-9_]+", lines[3]) or not re.fullmatch(r"(?:[0-9a-f]{40}|-)", lines[4])):
        raise ValueError("无法确认线上版本和可回滚镜像")
    increments = json.loads(lines[5])
    if increments["base"] != lines[0]:
        raise ValueError("预检期间生产版本已变化")
    return {"increments": increments, "version": lines[0], "backend_image": lines[1], "frontend_image": lines[2], "revision": lines[3], "commit": lines[4] if lines[4] != '-' else ''}


def migration_scripts():
    """加载候选迁移链，用于判定现场审核和恢复演练范围。

    本机发布必须用 dependencies/python313-runtime 的锁定依赖；CI 没有该本机专用目录，
    但其解释器已按 requirements.lock.txt 装好同版本 alembic/sqlalchemy，故退回当前环境。
    两种情形都只做「迁移链判定」，不放宽版本约束本身。
    """
    runtime = (ROOT / "dependencies/python313-runtime").resolve()
    using_runtime = runtime.is_dir()
    sys.path[:0] = [str(ROOT / "backend"), str(runtime)] if using_runtime else [str(ROOT / "backend")]
    import alembic
    import sqlalchemy
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    if using_runtime and not all(
        Path(package.__file__).resolve().is_relative_to(runtime) for package in (alembic, sqlalchemy)
    ):
        raise ValueError("迁移检查未加载锁定的 Python 依赖")

    config = Config()
    config.set_main_option("script_location", str(ROOT / "backend/alembic"))
    config.set_main_option("version_locations", str(ROOT / "backend/alembic/squashed_versions"))
    config.set_main_option("path_separator", "os")
    return ScriptDirectory.from_config(config)


def crosses_form_cleanup(revision: str) -> bool:
    scripts = migration_scripts()
    from alembic.util.exc import CommandError
    current = scripts.get_revision(scripts.get_current_head())
    try:
        start = scripts.get_revision(revision)
    except CommandError as exc:
        raise ValueError("线上迁移版本不属于候选迁移链") from exc
    if not start or start.revision != revision:
        raise ValueError("线上迁移版本不属于候选迁移链")
    crossed = False
    while current and current.revision != start.revision:
        crossed |= current.revision == "0006"
        if not isinstance(current.down_revision, str):
            raise ValueError("线上迁移版本不属于候选迁移链")
        current = scripts.get_revision(current.down_revision)
    if current is None:
        raise ValueError("线上迁移版本不属于候选迁移链")
    return crossed


def validate_form_review(revision: str, digest: str | None) -> None:
    if digest is not None and not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("已审查表单配置摘要无效")
    if crosses_form_cleanup(revision) and digest is None:
        raise ValueError("跨越 0006 前必须提供已审查表单配置摘要")


def audit_production_form_cleanup(revision: str) -> str:
    import importlib.util

    path = ROOT / "scripts/ops/release/audit_0006_form_config.py"
    spec = importlib.util.spec_from_file_location("audit_0006_form_config", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("表单配置审查程序不可用")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.audit_0006_form_config(revision, ssh_prefix=ssh_command())


def candidate_preflight_module():
    path = ROOT / "scripts/ops/release/candidate_preflight.py"
    spec = importlib.util.spec_from_file_location("release_candidate_preflight", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def candidate_state(production: dict[str, str]) -> tuple[str, str]:
    branch = git("branch", "--show-current")
    commit = git("rev-parse", "HEAD")
    remote_line = call(["git", "ls-remote", "--exit-code", "origin", "refs/heads/dev"], capture=True)
    remote = remote_line.split()[0]
    dirty = bool(git("status", "--porcelain", "--untracked-files=normal"))
    version = git("show", f"{commit}:VERSION").strip()
    validate_candidate(branch, commit, remote, dirty, version, production["version"])
    candidate_preflight_module().require_production_base(ROOT, production, commit)
    validate_pending_record(git("show", f"{commit}:docs/版本管理.md"), version)
    return commit, version


def release_diff_paths(base: str, commit: str) -> list[str] | None:
    try:
        subprocess.run(['git', 'merge-base', '--is-ancestor', base, commit], cwd=ROOT, check=True, capture_output=True)
        result = subprocess.run(['git', 'diff', '--name-only', '-z', '--no-renames', base, commit], cwd=ROOT, check=True, capture_output=True)
        paths = sorted({path for path in result.stdout.decode('utf-8').split('\0') if path})
        return paths or None
    except (subprocess.SubprocessError, UnicodeError, OSError):
        return None


def backend_selection_understood(paths: list[str]) -> bool:
    env = dict(os.environ)
    env['PYTHONPATH'] = os.pathsep.join((str(ROOT / 'dependencies/python313-runtime'), str(ROOT / 'backend')))
    env['CI'] = 'true'
    try:
        with tempfile.TemporaryDirectory(prefix='heijin-release-selection-') as directory:
            path_file = Path(directory) / 'backend-paths.json'
            path_file.write_text(json.dumps(paths, ensure_ascii=False), encoding='utf-8')
            result = subprocess.run([PY313, 'run_regression.py', 'changed', '--backend-only', '--list',
                                     '--changed-paths-file', str(path_file)], cwd=ROOT / 'backend', env=env,
                                    capture_output=True, text=True, timeout=30)
            return result.returncode == 0 and '结构性变更降级全量' not in result.stdout
    except (OSError, subprocess.SubprocessError):
        return False


# 只允许局部样式值或纯标题替换，下调前检查两个提交的实际内容。
_STYLE = re.compile(
    r"\s*(?:(color|background-color|border-color):\s*#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})"
    r"|(gap|padding|margin|border-radius):\s*\d{1,2}px);\s*"
)
_TITLE = re.compile(r"(\s*<h[1-6]>)[\u4e00-\u9fff ，。]{1,40}(</h[1-6]>\s*)")
def browser_filter(paths: list[str], core: bool) -> str:
    """保留的规格都是核心流程，按完整文件选测，避免旧页面标签造成空跑。"""
    terms = ['@core'] if core else []
    for path in paths:
        spec = re.escape(str(PurePosixPath(path).relative_to('tests/e2e')))
        terms.append(spec)
    if not terms:
        raise ValueError('缺少浏览器选测范围')
    return '|'.join(terms)


def presentation_only(base: str, commit: str | None, path: str) -> bool:
    comment = path.startswith('backend/app/') and path.endswith('.py')
    if not comment and (not path.startswith(('frontend/src/', 'frontend/H5/')) or not path.endswith(('.css', '.tsx'))):
        return False
    pattern = _STYLE if path.endswith('.css') else _TITLE
    try:
        before, after = [
            subprocess.run(['git', 'show', f'{rev}:{path}'], cwd=ROOT, check=True,
                           capture_output=True, timeout=10).stdout.decode().split('\n')
            if rev is not None else (ROOT / path).read_bytes().decode().split('\n')
            for rev in (base, commit)
        ]
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return False
    if len(before) != len(after) or before == after:
        return False
    if comment:
        # 注释可能位于多行字符串中，须同时确认语法树和类型注释完全一致。
        try:
            trees = [ast.dump(ast.parse('\n'.join(lines), type_comments=True)) for lines in (before, after)]
        except (SyntaxError, ValueError):
            return False
        return trees[0] == trees[1] and all(
            old == new or (old.lstrip().startswith('# ') and new.lstrip().startswith('# '))
            for old, new in zip(before, after)
        )
    for old, new in zip(before, after):
        if old == new:
            continue
        left, right = pattern.fullmatch(old), pattern.fullmatch(new)
        if not left or not right or left.groups() != right.groups():
            return False
    return True


def release_impact_module():
    spec = importlib.util.spec_from_file_location('release_impact_scope', Path(__file__).with_name('release') / 'impact_scope.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def release_test_plan(commit: str, production: dict, *, browser_only: bool = False) -> dict:
    full = {'mode': 'full', 'severity': 'P0', 'base': None, 'paths': [], 'reason': '线上提交无法确认'}
    base = production.get('commit')
    if not isinstance(base, str) or not re.fullmatch(r'[0-9a-f]{40}', base):
        return full
    paths = release_diff_paths(base, commit)
    if not paths:
        return {'mode': 'full', 'severity': 'P0', 'base': base, 'paths': [], 'reason': '无法确认祖先关系或完整变更范围'}
    impact = release_impact_module()
    coverage = impact.verified_specialties(ROOT, base, commit, paths)
    if coverage and not coverage['web']:
        return impact.release_specialty_plan(base, paths, coverage)
    return classify_test_paths(base, commit, paths, browser_only=browser_only)


def select_incremental_browser(plan, delta):
    """仅在上游已核实完整浏览器证据时，去掉额外的整组 @core。"""
    if plan.get('mode') != 'selected' or not plan.get('e2e_core'):
        return False
    scope = runpy.run_path(str(Path(__file__).with_name('e2e_test_scope.py')))
    specs = set(plan.get('e2e_paths', []))
    core = set(scope['CORE_SPECS'])
    if plan.get('frontend_incremental'):
        if not release_impact_module().backend_specialties(delta):
            return False
        # 仅限已具备前端引用证明的页面。报表入口由建单、资金和分期规格实际访问。
        smoke = scope['SMOKE_SPEC']
        settings = {*scope['IMPORT_SPECS'], *scope['AUTH_SPECS'], smoke}
        overrides = {
            'operations/ReportsPage.tsx': {scope['BUSINESS_WRITE'], *scope['FINANCE_SPECS'], smoke},
            'operations/reports/profit/PayrollExpensesReport.tsx': {scope['AUTH_SPECS'][1], smoke},
            'settings/ai_configuration/AiModelSelection.tsx': settings,
            'settings/ai_training/AiTrainingPanel.tsx': settings,
            'settings/appearance/useBrandingEditor.ts': settings,
            'settings/audit/AuditPanel.tsx': settings,
            'settings/audit/useAuditQuery.ts': settings,
            'settings/shared/useSettingsListPreview.ts': settings,
            'workbench/notifications/inboxEntry.ts': {scope['AUTH_SPECS'][1], scope['TRANSFER'], smoke},
            'workbench/overview/summaryEntry.ts': {scope['AUTH_SPECS'][1], scope['TRANSFER'], smoke},
        }
        for path in delta:
            if not path.startswith(('frontend/src/', 'frontend/H5/')):
                continue
            if re.search(r'/(auth|permissions?|security|session|login)/', path, re.I):
                return False
            if path.removeprefix('frontend/src/') in overrides:
                specs.update(overrides[path.removeprefix('frontend/src/')])
                continue
            mode, matches = scope['select']([path], False)
            if mode != 'selected' or not matches:
                return False
            specs.update(matches)
    if not specs or not specs < core or not all((scope['ROOT'] / p).is_file() for p in core):
        return False
    finance = set(scope['FINANCE_SPECS'])
    if finance <= specs and not plan.get('scoped_sources') and specs <= finance | {scope['SMOKE_SPEC']}:
        cases = release_impact_module().finance_flow_cases(scope['ROOT'], delta, scope)
        if cases:
            specs.difference_update(path for path, lines in cases.items() if not lines)
            plan['e2e_cases'] = {path: lines for path, lines in cases.items() if lines}
    selected = sorted(specs)
    plan.update(e2e_core=False, e2e_mode='selected', e2e_paths=selected,
                e2e_grep=browser_filter(selected, False), e2e_reused=sorted(core - specs))
    return True


def select_frontend(plan, impact, previous, commit, delta):
    # 引用图只读取候选的干净工作树，避免并行开发改变选测范围。
    if (git('rev-parse', 'HEAD') != commit or git('status', '--porcelain', '--untracked-files=all',
                                                 '--', 'frontend', 'tests/frontend')):
        return False
    suites = impact.frontend_suites(ROOT, previous, commit, delta)
    if not suites:
        return False
    plan.update(mode='selected', frontend_paths=suites, e2e_mode='all', e2e_paths=[], e2e_core=True,
                frontend_incremental=True, impact_scope='前端按引用选测、后端专项、核心 E2E')
    plan.pop('reason', None)
    return True


def backend_impact_plan(impact, base, commit, paths):
    if not commit:
        return None
    report = None
    remaining = list(paths)
    if impact.PROFIT_HELPER in remaining:
        report = impact.profit_expression_scope(ROOT, base, commit)
        if not report:
            return None
        remaining.remove(impact.PROFIT_HELPER)
    moved = impact.python_move_scope(ROOT, base, commit, remaining)
    if not moved and not report:
        return None
    if moved:
        remaining = moved['remaining']
    extra = impact.verified_specialties(ROOT, base, commit, remaining)
    if not extra and all(p.startswith('docs/') and (p.endswith(('.md', '.txt'))
                                                   or p == 'docs/testing/测试用例库.csv') for p in remaining):
        extra = {'tests': [], 'web': False}
    if not extra:
        return None
    scope = runpy.run_path(str(Path(__file__).with_name('e2e_test_scope.py')))
    specs, tests, sources, labels = set(), set(), [], []
    if moved:
        mode, matches = scope['select'](moved['sources'], False)
        if mode != 'selected' or not matches:
            return None
        specs.update(matches)
        tests.update(moved['tests'])
        sources.extend(moved['sources'])
        labels.append('Python 文件迁移')
    if report:
        specs.update(scope['TRADE_SPECS'])
        tests.update(report['tests'])
        sources.append(impact.PROFIT_HELPER)
        labels.append('利润核算日表达式缓存')
    if not all((scope['ROOT'] / p).is_file() for p in specs):
        return None
    return dict(mode='selected', severity='P1', base=base, paths=paths, backend_special=True,
                backend_paths=sorted(tests.union(extra['tests'])),
                frontend_paths=[impact.FRONTEND_RULE_TEST] if extra['tests'] else sorted(tests),
                e2e_mode='selected', e2e_paths=sorted(specs),
                e2e_core=True, e2e_grep=browser_filter(sorted(specs), True),
                scoped_sources=sources, scoped_web=extra['web'], scoped_remaining=remaining,
                report_callers=report['callers'] if report else [],
                impact_scope='、'.join(labels) + '，按调用方和业务链选测')


def reuse_web_suites(plan, module, impact, ancestors, source, commit, version, environment, pinned, moved):
    """从每个阶段自己的完整通过记录出发，按该记录以来的全部差异选测。"""
    link = plan['warm_previous']
    wanted = {name for name in ('frontend', 'browser') if pinned is None or name + '_digest' in pinned}
    backend_index = ancestors.index(link['commit'])
    for index, origin in enumerate(ancestors):
        if not wanted:
            break
        stages = [name for name in ('frontend', 'browser') if name in wanted
                  and (pinned is None or pinned.get(name + '_commit', pinned['commit']) == origin)]
        if not stages:
            continue
        changes = release_diff_paths(origin, source)
        if not changes:
            continue
        scoped = moved if origin == link['commit'] else None
        delta = scoped['scoped_remaining'] if scoped else changes
        coverage = impact.verified_specialties(ROOT, origin, source, delta)
        installment = None
        if not scoped and not coverage and 'browser' in stages:
            browser = runpy.run_path(str(Path(__file__).with_name('e2e_test_scope.py')))
            installment = browser['installment_scope'](ROOT, origin, source, delta)
        if not scoped and not coverage and not installment:
            # 遇到业务或未知输入，不允许拿更早的工具专项覆盖它。
            if index >= backend_index:
                break
            continue
        web = scoped['scoped_web'] if scoped else coverage and coverage['web']
        for name in (['browser'] if installment else stages):
            title = '前端全量' if name == 'frontend' else '浏览器 E2E'
            try:
                proof = module.suite_digest(ROOT, origin, plan['base'], version, environment, gate_commands, title)
            except (KeyError, TypeError, AttributeError, OSError, ValueError, subprocess.SubprocessError):
                continue
            if not proof:
                continue
            candidate = dict(plan)
            if installment:
                candidate.update(mode='selected', e2e_core=True, e2e_paths=installment['specs'],
                                 scoped_sources=installment['callers'])
            elif scoped and not web:
                candidate.update(scoped)
            elif web:
                if not select_frontend(candidate, impact, origin, commit, delta):
                    continue
                if scoped:
                    candidate['e2e_paths'] = scoped['e2e_paths']
            if name == 'frontend':
                if any(p.startswith('frontend/scripts/') and p not in impact.SCHEDULING for p in delta):
                    continue
                if web or scoped:
                    plan.update(mode='selected', frontend_paths=candidate['frontend_paths'],
                                frontend_incremental=True, impact_scope=candidate['impact_scope'])
                    plan.pop('reason', None)
                else:
                    suites = impact.release_specialty_plan(origin, delta, coverage)['frontend_paths']
                    plan.update(mode='selected', frontend_incremental=True, frontend_tooling=True,
                                frontend_paths=sorted({*suites, 'tests/frontend/unit/system/release-workflow.test.ts'}),
                                impact_scope='复用前端全量，补测发布工具专项')
                    plan.pop('reason', None)
                if 'browser_digest' not in link:
                    plan.update(e2e_mode='all', e2e_core=True, e2e_paths=[])
            elif web or scoped or installment:
                if not select_incremental_browser(candidate, delta):
                    continue
                if installment:
                    plan['browser_callers'] = installment['callers']
                    if installment.get('cases'):
                        candidate['e2e_cases'] = installment['cases']
                plan.update({k: v for k, v in candidate.items() if k.startswith('e2e_')})
            else:
                if set(delta).intersection({'scripts/ops/test-e2e-parallel.py', 'scripts/ops/release/browser_evidence.py',
                                            'frontend/scripts/testing/e2e-case-impact.mjs'}):
                    continue
                plan.update(e2e_mode='none', e2e_core=False, e2e_paths=[])
            link[name + '_digest'] = proof
            if origin != link['commit']:
                link[name + '_commit'] = origin
                link[name + '_changes'] = changes
            wanted.remove(name)


def business_reuse_plan(module, full, source, ancestors, version, environment, pinned, commit):
    """前后端分别验原始通过证据，只有后端记录时仍需完整补测前端。"""
    impact = release_impact_module()
    for previous in ancestors:
        if pinned and (pinned.get('web_only') or pinned['commit'] != previous):
            continue
        if not re.fullmatch('[0-9a-f]{40}', previous):
            continue
        delta = release_diff_paths(previous, source)
        if not delta:
            continue
        moved = backend_impact_plan(impact, previous, source, delta)
        coverage = (dict(web=moved['scoped_web'], tests=moved['backend_paths']) if moved
                    else impact.verified_specialties(ROOT, previous, source, delta))
        if not coverage:
            break
        try:
            link = module.backend_reference(ROOT, previous, full['base'], version, environment, gate_commands)
        except (KeyError, TypeError, AttributeError, OSError, ValueError, subprocess.SubprocessError):
            continue
        if not link:
            continue
        plan = dict(full, mode='full', warm_previous=link, warm_paths=delta, warm_severity='P0',
                    backend_special=True, backend_paths=coverage['tests'],
                    impact_scope='复用后端业务测试，补跑专项、完整前端和核心浏览器测试')
        if moved:
            plan.update(scoped_sources=moved['scoped_sources'], report_callers=moved['report_callers'],
                        impact_scope=moved['impact_scope'] + '，前端完整回归')
        reuse_web_suites(plan, module, impact, ancestors, source, commit, version, environment, pinned, moved)
        if pinned is None or pinned == link:
            return plan
    # 后端尚未通过时也可以使用独立前端或浏览器证据，后端仍按完整清单执行。
    if ancestors and (not pinned or pinned.get('web_only')):
        origin = ancestors[0]
        link = {'commit': origin, 'web_only': True}
        plan = dict(full, warm_previous=link, warm_paths=release_diff_paths(origin, source), warm_severity='P0')
        reuse_web_suites(plan, module, impact, ancestors, source, commit, version, environment, pinned, None)
        if 'frontend_digest' in link or 'browser_digest' in link:
            link['digest'] = module.digest(link)
            plan['mode'] = 'full'
            if not pinned or pinned == link:
                return plan
    return full


def version_warm_source(module, base, commit):
    """剥离受控升版和线上记录合并，只允许业务树与预热提交完全相同。"""
    version = git('show', f'{commit}:VERSION')
    bump = module.version_parent(ROOT, commit, version)
    source = bump[0] if bump else commit
    if git('show', f'{source}:VERSION') != git('show', f'{base}:VERSION'):
        return None
    if bump and module.warm_receipt(source).is_file():
        return source, base
    parents = git('show', '-s', '--format=%P', source).split()
    if len(parents) != 2:
        return None
    previous, published = parents
    changes = release_diff_paths(previous, source)
    if not changes or not set(changes) <= module.RELEASE_FILES:
        return None
    if git('diff', '--raw', published, source, '--', *sorted(module.RELEASE_FILES)):
        return None
    if published != base:
        if release_diff_paths(base, published) != ['docs/版本管理.md']:
            return None
        old = git('show', f'{base}:docs/版本管理.md')
        new = git('show', f'{published}:docs/版本管理.md')
        fields = {'日期': r'\d{4}-\d{2}-\d{2}', '时间': r'\d{2}:\d{2}:\d{2}（北京时间）', '状态': '已发布'}
        for label, value in fields.items():
            prefix = f'**发布{label}：** '
            new = re.sub('^' + re.escape(prefix) + value + '$', prefix + '待发布', new, count=1, flags=re.M)
        if new != old:
            return None
    original = git('merge-base', previous, base)
    if original != base:
        prior = module.version_parent(ROOT, base, git('show', f'{base}:VERSION'))
        if not prior or prior[0] != original:
            return None
    return previous, original


def version_supplement(module, full, commit, pinned):
    origin = version_warm_source(module, full['base'], commit)
    if not origin:
        return None
    previous, base = origin
    if not module.warm_receipt(previous).is_file():
        return None
    receipt = json.loads(module.warm_receipt(previous).read_text())
    if not isinstance(receipt, dict) or not isinstance(receipt.get('stages'), dict):
        return None
    if not {'后端全量', '前端全量', '浏览器 E2E'} <= receipt['stages'].keys():
        return None
    browsers = set()
    link = module.verified_history(ROOT, previous, base, git('show', f'{previous}:VERSION'),
                                   gate_environment(module), gate_commands, release_diff_paths, browsers)
    if previous not in browsers or (pinned is not None and pinned != link):
        return None
    settings = 'tests/backend/unit/system/test_settings.py'
    auth = 'tests/backend/integration/settings/auth/test_auth_contract.py'
    backend = []
    for path in (settings, auth):
        functions = ast.parse(git('show', f'{commit}:{path}')).body
        targets = [f'{path}::{fn.name}' for fn in functions if isinstance(fn, ast.FunctionDef)
                   and re.match(r'test_.*(version|release|publication|changelog)', fn.name)]
        if not targets:
            return None
        backend.extend(targets)
    frontend = git('grep', '-l', '-E', 'VERSION[?]raw|versionHistory|VersionUpdateNotice',
                   commit, '--', 'tests/frontend/*.test.ts', 'tests/frontend/*.test.tsx')
    files = sorted(line.split(':', 1)[1] for line in frontend.splitlines())
    # 浏览器新增版本断言或共享版本依赖时，退回正常影响分析。
    scan = subprocess.run(['git', 'grep', '-qiE', 'VERSION[?]raw|versionHistory|版本号|版本记录|版本更新|[.]app_version',
                           commit, '--', 'tests/e2e'], cwd=ROOT)
    if not files or scan.returncode != 1:
        return None
    return dict(mode='selected', severity=full['severity'], base=full['base'], paths=full['paths'],
                warm_previous=link, warm_paths=release_diff_paths(previous, commit), warm_severity='P2',
                impact_scope='版本号与发布记录', version_supplement=True, backend_special=True, frontend_incremental=True,
                backend_paths=backend, frontend_paths=files, e2e_mode='none', e2e_paths=[])


def warm_test_plan(commit: str, production: dict, *, pinned=None, document_scope=None) -> dict:
    coverage = _warm_coverage(commit, production, pinned=pinned, document_scope=document_scope)
    return incremental_execution(coverage)


def incremental_execution(coverage):
    """完整清单是核验边界。自动预热和默认发包逐项核对，显式重跑保留原命令。"""
    if coverage.get('mode') == 'full' and coverage.get('base') and coverage.get('paths'):
        return dict(coverage, mode='incremental')
    return coverage


def _warm_coverage(commit, production, *, pinned, document_scope):
    """保留线上完整差异，只有已验证的祖先可以抵扣此前覆盖的范围。"""
    full = release_test_plan(commit, production)
    base = full.get('base')
    if not base or not full.get('paths'):
        return full
    module = gate_cache_module()
    try:
        if supplement := version_supplement(module, full, commit, pinned):
            return supplement
    except (KeyError, TypeError, AttributeError, OSError, ValueError, subprocess.SubprocessError):
        return full
    try:
        version = git('show', f'{base}:VERSION').strip()
        actual = git('show', f'{commit}:VERSION').strip()
        parent = module.version_parent(ROOT, commit, actual) if actual != version else None
        if actual != version and (not parent or parent[1] != version):
            return full
        source = parent[0] if parent else commit
        ancestors = git('rev-list', '--first-parent', f'{base}..{source}').splitlines()[1:]
        if pinned is not None and not (pinned.get('backend_only') or pinned.get('web_only')):
            ancestors = [pinned['commit']] if pinned['commit'] in ancestors else []
    except (KeyError, TypeError, OSError, ValueError, subprocess.SubprocessError):
        return full

    environment = gate_environment(module)
    if pinned and (pinned.get('backend_only') or pinned.get('web_only')):
        return business_reuse_plan(module, full, source, ancestors, version, environment, pinned, commit)
    for previous in ancestors:
        if not re.fullmatch('[0-9a-f]{40}', previous) or not module.warm_receipt(previous).is_file():
            continue
        try:
            browser_sources = set()
            link = module.verified_history(ROOT, previous, base, version, environment, gate_commands,
                                           release_diff_paths, browser_sources)
        except (KeyError, TypeError, AttributeError, OSError, ValueError, subprocess.SubprocessError):
            continue
        if pinned is not None and link != pinned:
            return full
        delta = release_diff_paths(previous, source)
        if not delta or any(path in module.VERSION_FILES for path in delta):
            return full
        # 仅提交钩子可在核实祖先后分流文档。正式打包和验包仍按完整规则分级。
        if document_scope and pinned is None and source == commit and document_scope(delta):
            return dict(full, warm_previous=link, warm_paths=delta)
        current = classify_test_paths(previous, commit, delta, browser_only=False)
        impact = release_impact_module()
        coverage = impact.verified_specialties(ROOT, previous, source, delta)
        if current['mode'] == 'full' and coverage is None:
            moved = backend_impact_plan(impact, previous, source, delta)
            specs = moved['e2e_paths'] if moved else []
            if not moved or not moved['scoped_web']:
                if pinned is None and not moved:
                    browser = runpy.run_path(str(Path(__file__).with_name('e2e_test_scope.py')))
                    if browser['INSTALLMENT_SHARED'] in delta:
                        return business_reuse_plan(module, full, source, ancestors, version, environment, pinned, commit)
                return full
            if select_frontend(moved, impact, previous, source, moved['scoped_remaining']):
                moved['e2e_paths'] = specs
                current = moved
            else:
                # 页面图不完整时仅扩大前端与浏览器检查，保留已证明的后端迁移边界。
                current.update(backend_special=True, backend_paths=moved['backend_paths'],
                               scoped_sources=moved['scoped_sources'], report_callers=moved['report_callers'],
                               impact_scope=moved['impact_scope'] + '，前端完整回归')
        elif coverage and not coverage['web']:
            current = impact.release_specialty_plan(previous, delta, coverage)
        elif current['mode'] == 'full':
            independent = all(module.independent_ui(path) for path in delta)
            server = module.full_inputs(ROOT, previous).get('后端全量') if independent else None
            if server and server == module.full_inputs(ROOT, source).get('后端全量'):
                current['frontend_only'] = True
            else:
                current.update(backend_special=True, backend_paths=coverage['tests'],
                               impact_scope='后端业务复用，补跑跨端契约与关联专项')
                select_frontend(current, impact, previous, commit, delta)
        if browser_sources:
            select_incremental_browser(current, current.get('scoped_remaining', delta))
        # 后续选测读取实际依赖路径；发布记录和验包始终使用生产基准与完整路径。
        return dict(current, base=base, paths=full['paths'], severity=full['severity'],
                    warm_previous=link, warm_paths=delta, warm_severity=current['severity'])
    if full['mode'] == 'full' and pinned is None:
        return business_reuse_plan(module, full, source, ancestors, version, environment, pinned, commit)
    return full


def classify_test_paths(base: str, commit: str | None, paths: list[str], *, browser_only: bool) -> dict:
    """复用发布分级。未提交工作区没有候选提交，不能借用 HEAD 的注册表证明。"""
    def fallback(reason: str) -> dict:
        return {'mode': 'full', 'severity': 'P0', 'base': base, 'paths': paths, 'reason': reason}

    if any(any(ch in path for ch in '\r\n') for path in paths):
        return fallback('变更路径含换行符')
    if migration := next((path for path in paths if path.startswith('backend/alembic/')), None):
        return fallback(f'P0 全站或关键基础设施变更：数据库迁移 {migration}')
    impact = release_impact_module()
    material = [p for p in paths if not impact.independent_inspection(p)]
    if len(material) != len(paths):
        if not material:
            return dict(base=base, paths=paths, mode='static', severity='P3', e2e_mode='none',
                        e2e_paths=[], impact_scope='独立 UI 巡检')
        scoped = classify_test_paths(base, commit, material, browser_only=browser_only)
        return dict(scoped, paths=paths)
    moved = backend_impact_plan(impact, base, commit, paths)
    if moved and not moved['scoped_web']:
        return moved
    if moved and moved['report_callers'] and all(
            p.startswith(('docs/', 'frontend/src/operations/reports/', 'tests/frontend/module/operations/reports/'))
            for p in moved['scoped_remaining']):
        page = classify_test_paths(base, commit, moved['scoped_remaining'], browser_only=browser_only)
        if page['mode'] == 'selected' and page.get('frontend_paths') and page.get('e2e_mode') == 'selected':
            specs = sorted(set(moved['e2e_paths']).union(page['e2e_paths']))
            return dict(moved, frontend_paths=page['frontend_paths'], e2e_paths=specs,
                        e2e_grep=browser_filter(specs, True))
    chain = impact.critical_chain(ROOT, base, commit, paths)
    if chain:
        browser = runpy.run_path(str(Path(__file__).with_name('e2e_test_scope.py')))
        # 涉及写账或授权时，浏览器保留整套核心流程，包括权限切换后的导入与写入。
        specs = sorted(browser['CORE_SPECS'])
        if not all((ROOT / p).is_file() for p in browser['CORE_SPECS']):
            return fallback('P0 业务链缺少核心规格')
        return dict(mode='selected', severity='P0', base=base, paths=paths, backend_special=True,
                    e2e_mode='selected', e2e_paths=specs,
                    e2e_core=True, e2e_grep=browser_filter(specs, True), **chain)
    loading = impact.loading_feedback(ROOT, base, commit, paths)
    proof_ui = {path for path in paths if path in {
        stem + ext for stem in ('frontend/src/business/shared/forms/EvidenceImagesField',
                                'frontend/src/finance/shared/ProofGallery') for ext in ('.tsx', '.css')
    }}
    # 只对已提交且边界明确的业务共享组件开放引用选测，加载反馈混合变更沿用原校验。
    business_ui = {p for p in paths if impact.business_shared(p)} - proof_ui - loading
    pages = {p for p in paths if p.startswith('frontend/') and p not in business_ui | proof_ui}
    if not commit or not business_ui or any(not re.fullmatch(
            r'frontend/(src|H5)/(business/installments|customers/leads|finance/(deposits|reconciliation))/[\w/-]+\.tsx', p)
            for p in pages):
        business_ui, pages = set(), set()
    if any(path.startswith(('frontend/src/settings/users/', 'frontend/H5/settings/users/',
                            'frontend/H5/settings/auth/', 'frontend/src/shared/api/auth.',
                            'frontend/src/shared/api/users.', 'frontend/src/shared/api/roles.',
                            'frontend/src/shared/api/loginBackground.', 'frontend/src/business/shared/forms/',
                            'frontend/H5/business/shared/forms/', 'frontend/src/finance/shared/', 'frontend/H5/finance/shared/'))
           or re.search(r'/(?:permissions?|roles?)(?:[./_]|$)', path, re.I)
           for path in paths if path not in proof_ui | loading | business_ui):
        return fallback('登录、权限或公共组件变更')
    if impact.tooling_only(ROOT, base, commit, paths):
        browser = [path for path in paths if path.startswith('tests/e2e/')]
        specs = set()
        if browser:
            select = runpy.run_path(str(ROOT / 'scripts/ops/e2e_test_scope.py'))['select']
            for path in browser:
                mode, matches = select([path], False)
                if mode != 'selected' or not matches or (path.endswith('.spec.ts') and path not in matches):
                    return fallback(f'测试工具缺少浏览器映射：{path}')
                specs.update(matches)
        rules = list(impact.RULE_TESTS)
        if impact.IMAGE_LAYERS in paths or impact.IMAGE_TEST in paths:
            rules.append(impact.IMAGE_TEST)
        if 'scripts/ops/test-e2e-parallel.py' in paths:
            rules.extend(impact.SHARD_TESTS)
        if not all((ROOT / path.split('::')[0]).is_file() for path in [*rules, impact.FRONTEND_RULE_TEST, *specs]):
            return fallback('测试工具专项文件缺失')
        cases = impact.browser_cases(ROOT, base, commit, browser, specs)
        if cases is None:
            return fallback('共享测试工具的调用方超出已登记范围')
        if cases:
            specs = set(cases)
        return {'mode': 'selected', 'severity': 'P2', 'base': base, 'paths': paths, 'tooling_only': True,
                'e2e_cases': cases,
                'impact_scope': '选测与续跑工具、关联浏览器规格',
                'backend_paths': rules, 'frontend_paths': [impact.FRONTEND_RULE_TEST],
                'e2e_mode': 'selected' if specs else 'none', 'e2e_paths': sorted(specs)}
    api_scope = impact.resource_api_scope(ROOT, paths)
    if api_scope is None:
        return fallback('资源 API 的实际消费者无法证明')
    api_paths = set(api_scope['paths'])
    finance_paths = {path for path in paths if path not in loading and (impact.local_finance(path) or impact.financial_ui(ROOT, path))}
    registries = {path for path in paths if path in {'backend/app/finance/router.py', 'tests/config/catalog.py'}
                  and commit is not None and impact.registry_only(ROOT, base, commit, path)}
    if impact.REVIEWS in paths and commit and impact.review_digest_only(ROOT, base, commit, paths):
        registries.add(impact.REVIEWS)
    layout = impact.h5_layout_scope(ROOT, base, commit, paths)
    layout_paths = layout.get('paths', set())
    installment_reads = impact.installment_serialization_scope(ROOT, base, commit, paths)
    business_changes = {p for p in paths if not p.startswith('docs/')}
    if installment_reads and business_changes == installment_reads:
        browser = runpy.run_path(str(Path(__file__).with_name('e2e_test_scope.py')))
        specs = sorted(browser['FINANCE_SPECS'])
        backend = sorted(str(p.relative_to(ROOT)) for p in (ROOT / 'tests/backend/integration/business/installments').rglob('test_*.py'))
        backend.extend([
            'tests/backend/unit/system/contracts/test_api_contract.py',
            'tests/backend/integration/operations/exporting/test_order_export_workbook.py',
            'tests/backend/integration/settings/users/test_auth_users.py',
        ])
        frontend = sorted(str(p.relative_to(ROOT)) for p in (ROOT / 'tests/frontend/module/business/installments').glob('*.test.tsx'))
        frontend.extend([
            'tests/frontend/module/business/orders/OrdersPage.test.tsx',
            'tests/frontend/module/business/orders/OrdersPage.installment-cancel.test.tsx',
        ])
        if not backend[:-3] or not frontend[:-2] or not all((ROOT / p).is_file() for p in backend + frontend + specs):
            return fallback('分期详情调用链缺少关联测试')
        return dict(mode='selected', severity='P0', base=base, paths=paths, backend_special=True,
                    frontend_tooling=True, scoped_sources=sorted(installment_reads),
                    impact_scope='分期详情、导出与期次响应调用链', backend_paths=backend, frontend_paths=frontend,
                    e2e_mode='selected', e2e_paths=specs, e2e_core=False,
                    e2e_grep=browser_filter(specs, False))
    scoped = {path for path in paths if impact.import_source(path)} | api_paths | finance_paths | installment_reads
    # 局部业务边界显式映射；共享底层、未知路径及混合变更仍不可降级。
    critical = ('scripts/', 'deploy/', 'backend/alembic/', 'backend/app/core/', 'backend/app/domain/', 'backend/app/auth/',
                'backend/app/shared/', 'backend/app/finance/', 'backend/app/settings/auth/',
                'backend/app/settings/users/', 'backend/app/business/orders/', 'backend/app/business/installments/',
                'backend/app/business/profit_allocation/', 'backend/app/business/shared/', 'backend/app/business/inventory/',
                'backend/app/business/inventory_ledger/',
                'backend/app/operations/reports/', 'frontend/src/app/', 'frontend/src/shared/',
                'frontend/src/settings/auth/',
                'frontend/H5/app/', 'frontend/H5/shared/', 'tests/config/', 'tests/fixtures/',
                'tests/backend/unit/system/', 'tests/frontend/module/system/', 'tests/frontend/module/shared/', 'tests/frontend/unit/system/')
    critical_files = {'frontend/index.html', 'frontend/nginx.conf', 'frontend/public/manifest.json',
                      'frontend/public/sw.js', 'package.json', 'package-lock.json', 'frontend/package.json'}
    shared_ui = layout_paths | proof_ui | loading | business_ui | pages | {path for path in paths if path.startswith(('frontend/src/shared/ui/', 'frontend/H5/shared/ui/'))
                 and path.endswith(('.ts', '.tsx', '.css'))}
    versions = {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION'}
    for path in paths:
        if path in scoped or path in registries or path in shared_ui:
            continue
        if path in critical_files or path.startswith(critical):
            return fallback(f'P0 全站或关键基础设施变更：{path}')
        for prefix in ('frontend/src/', 'frontend/H5/'):
            if path.startswith(prefix) and path not in versions:
                domain = path[len(prefix):].split('/', 1)[0]
                if domain not in {'business', 'customers', 'finance', 'operations', 'settings', 'workbench'}:
                    return fallback(f'前端影响范围无法确认：{path}')
    allowed = ('backend/app/', 'tests/backend/', 'frontend/src/', 'frontend/H5/',
               'tests/frontend/', 'tests/e2e/', 'docs/')
    if any(path not in registries and path not in versions | {'AGENTS.md'} and not path.startswith(allowed) for path in paths):
        return fallback('包含不支持选测的路径')
    for path in paths:
        if path.startswith('tests/frontend/'):
            parts = path.split('/')
            if len(parts) < 5 or parts[2] not in ('unit', 'module'):
                return fallback('前端测试路径无法归类')
    if shared_ui - layout_paths and commit is not None:
        # 引用图读取当前工作树，不能用其他版本的引用关系为候选提交缩小范围。
        inputs = ['frontend/src', 'frontend/H5', 'frontend/tsconfig.json', 'tests/frontend']
        if (git('rev-parse', 'HEAD') != commit or
                git('status', '--porcelain', '--untracked-files=all', '--', *inputs)):
            return fallback('共享 UI 引用图与候选提交不一致')
    entries = [impact.LOADING_MODAL] if loading else sorted(shared_ui - layout_paths - pages)
    ui_scope = impact.shared_ui_scope(ROOT, entries, base)
    if ui_scope is None:
        return fallback('共享 UI 消费者或组件测试无法完整确认')
    if pages:
        page_tests = impact.frontend_suites(ROOT, base, commit, sorted(pages))
        if not page_tests:
            return fallback('与共享组件一同修改的页面缺少关联测试')
        ui_scope['tests'].extend(page_tests)
        ui_scope['consumers'].extend(sorted(pages))
    if loading and not (loading - {impact.LOADING_STYLE, impact.LOADING_MODAL}).issubset(ui_scope['consumers']):
        return fallback('加载提示的资金页面引用无法确认')
    if layout:
        ui_scope['consumers'].extend(layout['consumers'])
        ui_scope['tests'].extend(layout['tests'])
    ordinary = [path for path in paths if path not in versions
                and not (path.startswith('docs/') and path.endswith(('.md', '.txt')))]
    cosmetic = loading == {impact.LOADING_STYLE} or all(presentation_only(base, commit, path) for path in ordinary)
    if cosmetic and all(path.startswith('backend/app/') for path in ordinary):
        return {'mode': 'static', 'severity': 'P3', 'base': base, 'paths': paths}
    unit_only = all(path in versions | {'AGENTS.md'} or path.startswith(('docs/', 'tests/backend/unit/', 'tests/frontend/unit/')) for path in paths)
    test_files = [path for path in paths if path not in versions and not path.startswith('docs/')]
    if unit_only and test_files and all(
        (path.startswith('tests/backend/unit/') and path.endswith('.py')
         or path.startswith('tests/frontend/unit/') and path.endswith(('.test.ts', '.test.tsx')))
        and (ROOT / path).is_file() for path in test_files
    ):
        return {'mode': 'selected', 'severity': 'P2', 'base': base, 'paths': paths, 'test_only': True,
                'backend_tests': [path for path in test_files if path.startswith('tests/backend/')],
                'backend_paths': test_files, 'frontend_paths': test_files, 'e2e_mode': 'none', 'e2e_paths': []}
    if unit_only:
        return {'mode': 'unit', 'severity': 'P2', 'base': base, 'paths': paths}
    # 单独修改板块测试时也必须选中整个板块；版本与文档不参与源码选测。
    material = [p for p in paths if p not in versions | {'AGENTS.md'} and p not in registries and not p.startswith('docs/')]
    # 经消费者校验的导入 API 对应固定的后端模块，其他接口交给后端规则保守判定。
    backend_paths = [path for path in material if path not in impact.IMPORT_APIS
                     and not (path in scoped and path.startswith('backend/'))] + impact.dependency_paths(material)
    if installment_reads:
        backend_paths.append('backend/app/business/installments/')
    if scoped & impact.IMPORT_APIS:
        backend_paths.extend(('backend/app/finance/payroll/', 'backend/app/finance/cashflow/'))
    if finance_paths:
        backend_paths.append('backend/app/finance/cashflow/writes/')
    frontend_paths = [path for path in material if path not in api_paths | impact.IMPORT_APIS | installment_reads]
    if installment_reads:
        frontend_paths.append('frontend/src/business/installments/')
    if shared_ui:
        frontend_paths = [path for path in frontend_paths if path not in shared_ui] + ui_scope['tests']
    if scoped & impact.IMPORT_APIS:
        frontend_paths.append('frontend/src/settings/imports/')
    frontend_paths.extend(f'frontend/src/{domain}/' for domain in api_scope['domains'])
    if finance_paths:
        frontend_paths.extend(f'frontend/src/{domain}/' for domain in ('finance', 'business', 'operations'))
    domains = {'business', 'customers', 'finance', 'operations', 'settings', 'workbench'}
    for path in material:
        if path.startswith('tests/backend/integration/'):
            parts = path.split('/')
            if len(parts) < 5 or parts[3] not in domains:
                return fallback(f'后端板块测试归属无法确认：{path}')
            backend_paths.append('backend/app/' + '/'.join(parts[3:5]) + '/')
        if path.startswith('tests/frontend/module/'):
            domain = path.split('/')[3]
            if domain not in domains:
                return fallback(f'前端板块测试归属无法确认：{path}')
            frontend_paths.append(f'frontend/src/{domain}/')
    # 已由前端引用图证明的 UI 文件无需交给后端分类；纯 UI 时保留路径供门禁判断跳过后端。
    backend_inputs = [path for path in backend_paths if path not in shared_ui]
    if shared_ui:
        backend_paths = backend_inputs or sorted(shared_ui)
    if not browser_only and (backend_inputs or not shared_ui) and not backend_selection_understood(backend_inputs):
        return fallback('后端测试归属无法确认')
    spec = importlib.util.spec_from_file_location('release_e2e_scope', Path(__file__).with_name('e2e_test_scope.py'))
    if spec is None or spec.loader is None:
        return fallback('浏览器测试范围无法确认')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for consumer in api_scope['consumers']:
        consumer_mode, consumer_specs = module.select([consumer], False)
        if consumer_mode != 'selected' or not consumer_specs:
            return fallback(f'资源 API 消费者缺少浏览器映射：{consumer}')
    browser_material = [path for path in material if path not in shared_ui and (path not in scoped or path in finance_paths | installment_reads)]
    browser_material.extend(api_scope['consumers'])
    ui_specs = [module.SMOKE_SPEC] if module.needs_ui_smoke(material) or impact.PROFILE in layout.get('consumers', []) else []
    for consumer in ui_scope['consumers']:
        if consumer == 'frontend/H5/app/MyPage.tsx':
            ui_specs.extend((*module.AUTH_SPECS, module.SMOKE_SPEC))
            continue
        consumer_mode, specs = module.select([consumer], False)
        if consumer_mode != 'selected' or not specs:
            return fallback(f'共享 UI 消费者缺少浏览器映射：{consumer}')
        ui_specs.extend(specs)
    # 每个源码都须有映射，防止混合差异里已知路径掩盖未知路径。
    for path in browser_material:
        if path.startswith(('frontend/src/', 'frontend/H5/', 'backend/app/')) and not cosmetic:
            if path == 'backend/app/customers/shared/list_filters.py':
                continue
            if module.select([path], False)[0] != 'selected':
                return fallback(f'缺少浏览器影响映射：{path}')
    e2e_mode, e2e_paths = module.select(browser_material, False)
    e2e_paths.extend(ui_specs)
    customer_search = {'backend/app/customers/shared/list_filters.py', 'frontend/src/customers/shared/list/CustomerListSearch.tsx',
                       'frontend/src/customers/leads/useLeadCustomerSearch.ts'}
    if customer_search.intersection(material):
        e2e_paths.extend(module.TRADE_SPECS)
    if any(impact.import_source(path) for path in scoped):
        e2e_paths = list(dict.fromkeys([*e2e_paths, *impact.IMPORT_SPECS]))
    if e2e_mode == 'all':
        return fallback('浏览器测试影响范围无法收窄')
    if cosmetic:
        severity = 'P3'
        extra = (module.SMOKE_SPEC,)
    elif any(path not in shared_ui and path not in finance_paths and path.startswith(('frontend/src/finance/', 'frontend/H5/finance/',
                              'frontend/src/business/shared/operations/', 'frontend/H5/business/shared/operations/',
                              'frontend/src/business/shared/sale/', 'frontend/src/business/shared/rebate/',
                              'frontend/src/business/shared/cancellation/', 'frontend/src/business/installments/',
                              'frontend/H5/business/installments/'))
             for path in material):
        return fallback('核心资金或订单操作变更')
    elif set(material).issubset(customer_search):
        severity = 'P2'
        extra = ()
    else:
        severity = 'P0' if scoped or business_ui else 'P1'
        extra = ()
    styles_only = bool(material) and all(path.endswith('.css') for path in material)
    if styles_only and shared_ui:
        severity = 'P3'
    if styles_only and not e2e_paths:
        return fallback('样式缺少页面映射')
    if not all((ROOT / spec).is_file() for spec in (*extra, *e2e_paths)):
        return fallback('必要浏览器规格缺失')
    e2e_paths = list(dict.fromkeys([*e2e_paths, *extra]))
    core = not (cosmetic or styles_only) and any(
        path.startswith(('frontend/src/', 'frontend/H5/', 'tests/frontend/module/', 'tests/backend/integration/'))
        for path in material
    )
    if not e2e_paths and not core:
        return fallback('浏览器测试范围为空')
    e2e_mode = 'selected'
    return {'mode': 'selected', 'severity': severity, 'base': base, 'paths': paths,
            'impact_scope': '业务组件引用链' if business_ui else 'module',
            **({'ui_consumers': ui_scope['consumers']} if shared_ui else {}),
            'backend_paths': sorted(set(backend_paths)), 'frontend_paths': sorted(set(frontend_paths)),
            'e2e_mode': e2e_mode, 'e2e_paths': e2e_paths, 'e2e_core': core,
            'e2e_grep': browser_filter(e2e_paths, core)}


def resume_context(production: dict) -> str:
    cache = gate_cache_module()
    env = cache.execution_environment(dict(os.environ))
    return cache.digest({"production": production, "environment": cache.environment_digest(ROOT, env)})


def verify_resume_context(log: str, production: dict) -> None:
    if "backend_image" in production:
        values = re.findall(r"^续跑环境 SHA256: ([0-9a-f]{64})$", log, re.M)
        if values != [resume_context(production)]:
            raise ValueError("续跑环境或线上镜像、增量、迁移版本变化，禁止复用")


def gate_environment(cache_module) -> dict:
    base_env = cache_module.execution_environment(dict(os.environ))
    # 嵌套预热不能继承外层 pytest 的节点清单、JUnit 输出位置和选测参数。
    # file_evidence 只在调用方没有自定义 PYTEST_ADDOPTS 时生成这组参数。
    if base_env.pop("HEIJIN_CASE_PLAN", None) and "-p backend_cases" in base_env.get("PYTEST_ADDOPTS", ""):
        base_env.pop("PYTEST_ADDOPTS")
    # 生产 SSH 路由不传给本机测试，提交预检与发布使用同一组真实进程变量。
    for key in ("HEIJIN_RELEASE_USE_TUN", "HEIJIN_RELEASE_SSH_BIND_IP"):
        base_env.pop(key, None)
    for key in ("PYTHONPATH", "DATABASE_URL", "TEST_DATABASE_URL", "E2E_DATABASE_URL", "BASE_URL", "BASELINE_DB",
                "HEIJIN_COMMIT_WARMUP", "HEIJIN_WARM_QUEUE", "HEIJIN_BROWSER_REPORT", "HEIJIN_WEB_REPORT",
                "HEIJIN_WEB_PLAN", "HEIJIN_VITEST_CASES", "HEIJIN_WARM_PARALLEL", "HEIJIN_E2E_SHARDS", "TEST_CHANGED_PATHS", "TEST_CHANGED_PATHS_FILE", "HEIJIN_UI_GUARD_DIR"):
        base_env.pop(key, None)
    base_env["TEST_REDIS_URL"] = "redis://127.0.0.1:6389/0"
    return base_env


def full_stage_logs(report: Path, text: str, output: str, previous: str, version: str, production: dict) -> dict:
    """缓存命中的阶段必须回查当时绑定的原始证据，不能只看本轮的复用标记。"""
    logs = {}
    cached = []
    for title in ('后端全量', '前端全量'):
        statuses = re.findall(rf'^\| {title} \| (通过|复用通过|失败|未执行|运行中) \|$', text, re.M)
        if statuses == ['通过']:
            logs[title] = output
        elif statuses == ['复用通过'] and f'==> {title}（复用已通过结果）' in output:
            cached.append(title)
        else:
            raise ValueError('复用报告缺少唯一的全量通过记录')
    if not cached:
        return logs
    plan = release_test_plan(previous, production)
    if plan['mode'] != 'full':
        raise ValueError('复用来源不是全量计划')
    module = gate_cache_module()
    cache = module.GateCache(ROOT, previous, version, plan, gate_environment(module), report.parent)
    if text.splitlines().count(f"| 阶段缓存计划 SHA256 | `{cache.context['plan']}` |") != 1:
        raise ValueError('复用阶段计划不一致')
    commands = {name: (cwd, args) for name, cwd, args in gate_commands(plan, selection_dir=report.parent)}
    for title in cached:
        proof = cache.lookup(title, *commands[title])
        if not proof:
            raise ValueError(f'{title}复用来源缺失或已失效')
        rows = re.findall(rf'^\| {title} \| ([^|\n]+) \| `([0-9a-f]{{64}})` \| `([0-9a-f]{{64}})` \|$', text, re.M)
        batch = Path(proof.get('source_report', proof['report'])).parent.name
        if rows != [(batch, proof['report_sha256'], proof['log_sha256'])]:
            raise ValueError(f'{title}复用来源批次或摘要不一致')
        source = Path(proof['log']).read_text(encoding='utf-8')
        verify_resume_context(source, production)
        logs[title] = source
    return logs


def resume_evidence(report: Path, log: Path, commit: str, version: str, production: dict) -> dict:
    """只复用有完整记录的已通过全量阶段；失败与未运行的浏览器规格重新执行。"""
    report_text = report.read_text(encoding='utf-8')
    log_text = log.read_text(encoding='utf-8')
    def field(label: str) -> str:
        values = re.findall(rf'^\| {re.escape(label)} \| `([^`]+)` \|$', report_text, re.M)
        if len(values) != 1:
            raise ValueError(f'复用报告缺少唯一的{label}')
        return values[0]
    verify_resume_context(log_text, production)
    previous, base = field('候选提交'), field('基准提交')
    if not re.fullmatch(r'[0-9a-f]{40}', previous) or base != production.get('commit') or field('ERP 版本') != version:
        raise ValueError('复用报告与当前线上基准或版本不一致')
    if (f"线上版本: {production['version']}；候选版本: {version}；提交: {previous}" not in log_text
            or f'全量测试报告：{report.resolve()}' not in log_text
            or not all(f'==> {stage}' in log_text for stage in ('后端全量', '前端全量', '浏览器 E2E'))):
        raise ValueError('复用日志与报告并非同一次发布验证')
    if report_text.splitlines().count('| 风险等级 | P0 |') != 1:
        raise ValueError('复用报告缺少唯一的 P0 记录')
    logs = full_stage_logs(report, report_text, log_text, previous, version, production)
    browser_status = re.findall(r'^\| 浏览器 E2E \| (通过|失败) \|$', report_text, re.M)
    if len(browser_status) != 1:
        raise ValueError('复用报告缺少浏览器阶段结果')
    if not re.search(r'(?m)^[ \t]*\d+ passed(?:, \d+ subtests? passed)? in [\d.]+s\b', logs['后端全量']) or len(
            re.findall(r'Tests\s+\d+ passed \(\d+\)', logs['前端全量'])) < 4:
        raise ValueError('复用日志缺少完整前后端测试结果')
    paths = [] if previous == commit else release_diff_paths(previous, commit)
    if paths is None:
        raise ValueError('无法确认复用提交至候选的完整差异')
    harmless = {'scripts/ops/local_release.py', 'tests/backend/unit/system/release/test_release_local_contract.py',
                'docs/发布流程.md', 'docs/测试流程.md', 'docs/testing/测试规范.md',
                'docs/testing/测试用例库.csv', 'docs/testing/测试用例库.md'}
    if "backend_image" in production:
        harmless = {"docs/testing/测试用例库.csv", "docs/testing/测试用例库.md", "docs/testing/测试场景映射.csv"}
    if any(p not in harmless and not p.startswith('tests/e2e/') for p in paths):
        raise ValueError('复用基准后存在影响已通过阶段的变更')
    if any(p.startswith('tests/e2e/') and not p.endswith('.spec.ts') for p in paths):
        raise ValueError('浏览器测试公共代码变更不能复用失败阶段')
    e2e_paths = {p for p in paths if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
    merged = re.search(r'^Running (\d+) tests using \d+ workers\s*$', log_text, re.M)
    if not merged:
        raise ValueError('浏览器全量报告不完整')
    summary = log_text[merged.end():]
    failures = list(re.finditer(r'^\s*(\d+) failed\s*$', summary, re.M))
    if bool(failures) != (browser_status == ['失败']):
        raise ValueError('浏览器失败清单与报告不一致')
    if failures:
        tail = summary[failures[-1].end():]
    else:
        footer = re.search(r'^\s*(?:\d+ skipped|\d+ passed\b)', summary, re.M)
        if not footer:
            raise ValueError('浏览器通过清单缺失')
        tail = summary[footer.start():]
    failed_count = int(failures[-1].group(1)) if failures else 0
    configured_skips = re.search(r'^\s*(\d+) skipped\s*$', tail, re.M)
    if configured_skips and int(configured_skips.group(1)):
        raise ValueError('核心浏览器用例不允许跳过')
    skipped = re.search(r'^\s*(\d+) did not run\s*$', tail, re.M)
    passed = re.search(r'^\s*(\d+) passed\b', tail, re.M)
    failure_paths = re.findall(r'\[chromium\] › \.\./tests/e2e/([^ :]+\.spec\.ts):\d+:\d+', tail[:passed.start()] if passed else '')
    if not passed or len(failure_paths) != failed_count or int(passed.group(1)) + len(failure_paths) + (int(skipped.group(1)) if skipped else 0) != int(merged.group(1)):
        raise ValueError('浏览器测试数量或失败清单不一致')
    e2e_paths.update('tests/e2e/' + p for p in failure_paths)
    # 有未运行用例时，重跑其所属完整分片，避免误把未执行视为通过。
    if skipped and int(skipped.group(1)):
        if not failures:
            raise ValueError('浏览器通过报告包含未执行用例')
        prefix = log_text[:merged.start()]
        shard_results = list(re.finditer(r'^\s*(\d+) failed\s*$', prefix, re.M))
        found_shard = False
        for index, result in enumerate(shard_results):
            section = prefix[result.end():shard_results[index + 1].start() if index + 1 < len(shard_results) else len(prefix)]
            missing = re.search(r'^\s*(\d+) did not run\s*$', section, re.M)
            ok = re.search(r'^\s*(\d+) passed\b', section, re.M)
            if not missing or not ok:
                continue
            total = int(result.group(1)) + int(missing.group(1)) + int(ok.group(1))
            matches = re.findall(r'\[(\d+)/' + str(total) + r'\] \[chromium\] › \.\./tests/e2e/([^ :]+\.spec\.ts):', prefix)
            if {int(n) for n, _ in matches} != set(range(1, total + 1)):
                raise ValueError('未运行测试所属分片无法确认')
            e2e_paths.update('tests/e2e/' + path for _, path in matches)
            found_shard = True
        if not found_shard:
            raise ValueError('未运行测试所属分片无法确认')
    # 未变更规格可精确到声明行。参数化用例同一行的所有场景一起重跑。
    if failed_count and not skipped and "backend_image" in production:
        locations = re.findall(r'\[chromium\] › \.\./tests/e2e/([^ :]+\.spec\.ts):(\d+):\d+', tail[:passed.start()])
        if len(locations) == failed_count and not paths and all(int(line) > 0 for _, line in locations):
            e2e_paths = {f"tests/e2e/{path}:{line}" for path, line in locations}
    if any('..' in PurePosixPath(p).parts or not (ROOT / p.split(':')[0]).is_file() for p in e2e_paths):
        raise ValueError('浏览器复测规格缺失')
    return {'commit': previous, 'report': str(report.resolve()), 'report_sha256': sha256(report),
            'log': str(log.resolve()), 'log_sha256': sha256(log), 'paths': paths, 'e2e_paths': sorted(e2e_paths)}



def find_resume_evidence(commit: str, version: str, production: dict) -> dict | None:
    reports = ROOT / 'outputs' / 'local-release' / 'reports'
    history = sorted(reports.glob(f'{version}-*/release-test-report.md'), reverse=True,
                     key=lambda item: item.parent.name.rsplit('-', 2)[-2])
    for index, report in enumerate(history):
        log = report.with_name('gate.log')
        try:
            evidence = resume_evidence(report, log, commit, version, production)
        except (ValueError, OSError, subprocess.CalledProcessError):
            continue
        for retry in history[:index]:
            result = retry.with_name('browser.json')
            if not result.is_file():
                continue
            try:
                matches = re.findall(r'^\| 候选提交 \| `([0-9a-f]{40})` \|$', retry.read_text(encoding='utf-8'), re.M)
                if len(matches) != 1:
                    continue
                original = resume_evidence(report, log, matches[0], version, production)
                browser = browser_resume_evidence(retry, retry.with_name('gate.log'), result, commit, version, production, original)
            except (ValueError, OSError, KeyError, TypeError, subprocess.CalledProcessError):
                continue
            return {**evidence, 'browser': browser, 'e2e_paths': browser['e2e_paths']}
        return evidence
    return None


def browser_resume_evidence(report: Path, log: Path, result: Path, commit: str, version: str, production: dict, original: dict) -> dict:
    """按 Playwright 结构化结果复用上一轮通过的规格，失败规格整文件重跑。"""
    report_text, log_text = report.read_text(encoding='utf-8'), log.read_text(encoding='utf-8')
    def field(label: str) -> str:
        values = re.findall(rf'^\| {re.escape(label)} \| `([^`]+)` \|$', report_text, re.M)
        if len(values) != 1:
            raise ValueError(f'浏览器报告缺少唯一的{label}')
        return values[0]
    verify_resume_context(log_text, production)
    previous = field('候选提交')
    if (not re.fullmatch(r'[0-9a-f]{40}', previous) or field('基准提交') != production.get('commit')
            or field('ERP 版本') != version or field('复用提交') != original['commit']
            or field('复用报告 SHA256') != original['report_sha256'] or field('复用日志 SHA256') != original['log_sha256']):
        raise ValueError('浏览器报告与原始证据或线上基准不一致')
    if any(report_text.count(line) != 1 for line in ('| 风险等级 | P0 |', '| 后端全量 | 复用通过 |', '| 前端全量 | 复用通过 |')):
        raise ValueError('浏览器报告阶段状态不完整')
    if (f"线上版本: {production['version']}；候选版本: {version}；提交: {previous}" not in log_text
            or f'全量测试报告：{report.resolve()}' not in log_text or '==> 浏览器 E2E' not in log_text):
        raise ValueError('浏览器日志与报告并非同一次执行')
    data = json.loads(result.read_text(encoding='utf-8'))
    stats, argv = data['stats'], data['config']['argv']
    def timestamp(value: str) -> datetime:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('浏览器证据时间缺少时区')
        return parsed
    def report_time(label: str) -> datetime:
        matches = re.findall(rf'^\| {label} \| ([^|]+) \|$', report_text, re.M)
        if len(matches) != 1:
            raise ValueError('浏览器报告时间不完整')
        return timestamp(matches[0].strip())
    started, ended = report_time('开始时间'), report_time('结束时间')
    result_start = timestamp(stats['startTime'])
    if not (started <= result_start <= ended) or not (0 <= stats['duration'] <= (ended - result_start).total_seconds() * 1000 + 2000):
        raise ValueError('浏览器结果时间与报告不一致')
    browser_status = '失败' if stats['unexpected'] else '通过'
    if (report_text.count(f'| 浏览器 E2E | {browser_status} |') != 1 or stats['skipped'] != 0 or stats['flaky'] != 0
            or (stats['unexpected'] and not re.search(rf'^\s*{stats["unexpected"]} failed\s*$', log_text, re.M))
            or not re.search(rf'^\s*{stats["expected"]} passed\b', log_text, re.M)):
        raise ValueError('浏览器结果存在遗漏或与日志不一致')
    expected_specs = set(original['e2e_paths'])
    if any(':' in path for path in expected_specs):
        raise ValueError('按行复测失败时沿用原始完整清单重新复测')
    argument_specs = {'tests/e2e/' + arg for arg in argv if isinstance(arg, str) and arg.endswith('.spec.ts')}
    if argument_specs != expected_specs:
        raise ValueError('浏览器执行范围与原计划不一致')
    actual_specs, failed_specs = set(), set()
    counts = {'expected': 0, 'unexpected': 0}
    def visit(suite: dict, parent: str = '') -> None:
        name = suite.get('file', parent)
        for spec in suite.get('specs', []):
            path = 'tests/e2e/' + spec.get('file', name)
            actual_specs.add(path)
            for test in spec.get('tests', []):
                status, runs = test.get('status'), test.get('results', [])
                if status not in counts or len(runs) != 1:
                    raise ValueError('浏览器测试结果缺失或存在重试')
                if status == 'expected' and runs[0].get('status') != 'passed':
                    raise ValueError('浏览器通过记录不一致')
                if status == 'unexpected':
                    if runs[0].get('status') not in {'failed', 'timedOut'}:
                        raise ValueError('浏览器失败记录不一致')
                    failed_specs.add(path)
                counts[status] += 1
        for child in suite.get('suites', []):
            visit(child, name)
    for suite in data['suites']:
        visit(suite)
    if actual_specs != expected_specs or counts != {'expected': stats['expected'], 'unexpected': stats['unexpected']}:
        raise ValueError('浏览器结果数量或规格不完整')
    paths = [] if previous == commit else release_diff_paths(previous, commit)
    if paths is None:
        raise ValueError('无法确认浏览器续跑后的完整差异')
    harmless = {'scripts/ops/local_release.py', 'tests/backend/unit/system/release/test_release_local_contract.py',
                'docs/发布流程.md', 'docs/测试流程.md', 'docs/testing/测试规范.md',
                'docs/testing/测试用例库.csv', 'docs/testing/测试用例库.md'}
    if "backend_image" in production:
        harmless = {"docs/testing/测试用例库.csv", "docs/testing/测试用例库.md", "docs/testing/测试场景映射.csv"}
    if any(path not in harmless and not (path.startswith('tests/e2e/') and path.endswith('.spec.ts')) for path in paths):
        raise ValueError('浏览器续跑后存在无法复用的变更')
    failed_specs.update(path for path in paths if path.startswith('tests/e2e/'))
    if any(not (ROOT / path).is_file() for path in failed_specs):
        raise ValueError('浏览器复测规格缺失')
    return {'commit': previous, 'report': str(report.resolve()), 'report_sha256': sha256(report),
            'log': str(log.resolve()), 'log_sha256': sha256(log), 'result': str(result.resolve()),
            'result_sha256': sha256(result), 'paths': paths, 'e2e_paths': sorted(failed_specs)}


def validate_resume_evidence(plan: dict, commit: str, version: str, production: dict) -> None:
    evidence = plan['resume']
    expected = resume_evidence(Path(evidence['report']), Path(evidence['log']), commit, version, production)
    if 'browser' in evidence:
        browser = evidence['browser']
        original = resume_evidence(Path(evidence['report']), Path(evidence['log']), browser['commit'], version, production)
        checked = browser_resume_evidence(Path(browser['report']), Path(browser['log']), Path(browser['result']), commit, version, production, original)
        expected['browser'] = checked
        expected['e2e_paths'] = checked['e2e_paths']
    if evidence != expected:
        raise ValueError('复用测试证据或范围发生变化')


def gate_cache_module():
    spec = importlib.util.spec_from_file_location('release_gate_cache', Path(__file__).with_name('release') / 'gate_cache.py')
    if spec is None or spec.loader is None:
        raise RuntimeError('阶段缓存模块无法加载')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def validate_stage_cache(plan: dict, commit: str, version: str | None) -> None:
    proofs = plan.get('stage_cache', {})
    if not isinstance(proofs, dict) or plan.get('fresh_checks', True) is not True:
        raise ValueError('阶段缓存计划格式无效')
    if not proofs:
        return
    cache = gate_cache_module()
    commands = {title: cache.command_descriptor(ROOT, ROOT / '<RUN>', cwd, args)
                for title, cwd, args in gate_commands(plan, selection_dir=ROOT / '<RUN>')}
    if '前端全量' in commands and '前端全量' not in proofs:
        commands.update(dict.fromkeys(cache.WEB_LAYERS, commands['前端全量']))
    for title, proof in proofs.items():
        cache.validate_evidence(proof, ROOT, commit, version, plan)
        if title != proof['stage'] or title not in commands or proof['command'] != commands[title]:
            raise ValueError('阶段缓存命令与当前测试计划不一致')


def finder_test_plan(source: str, commit: str, version: str, production: dict) -> dict:
    """保留线上至候选的完整差异，仅用同基准 P0 证据抵扣已覆盖部分。"""
    if not isinstance(source, str) or not re.fullmatch('[0-9a-f]{40}', source):
        raise ValueError('找号复用需要完整的全量验证提交号')
    delta = runpy.run_path(str(ROOT / 'scripts/ops/release/finder_delta.py'))
    original = release_test_plan(source, production)
    current = release_test_plan(commit, production)
    if any(p.get('mode') != 'full' or p.get('severity') != 'P0' or not p.get('base') or not p.get('paths')
           for p in (original, current)):
        raise ValueError('找号补测需要同一线上基准及完整 P0 范围')
    paths = release_diff_paths(source, commit)
    receipts = production.get('increments', {}).get('commits', [])
    extra = delta['receipt_chain'](ROOT, source, commit, receipts)
    module = gate_cache_module()
    cache = module.GateCache(ROOT, source, version, original, gate_environment(module), ROOT / '<RUN>')
    proof = delta['full_proof'](module, cache, gate_commands(original))
    tests = delta['selected_tests'](ROOT, PY313)
    return dict(current, mode='selected', impact_scope='找号增量、配置、核心冒烟及发布规则',
                finder_delta=dict(proof, increments=extra, paths=paths), reason='已核验 P0 全量，补测后续找号增量',
                backend_paths=tests, frontend_paths=tests, e2e_mode='none', e2e_paths=[])


def validate_test_plan(plan: dict, commit: str, production: dict, version: str | None = None) -> None:
    base_plan = {key: value for key, value in plan.items() if key not in {'resume', 'stage_cache', 'fresh_checks'}}
    if 'finder_delta' in base_plan:
        if not version or not isinstance(base_plan['finder_delta'], dict) or 'resume' in plan or 'fresh_checks' in plan:
            raise ValueError('找号复用计划格式无效')
        expected = finder_test_plan(base_plan['finder_delta'].get('commit'), commit, version, production)
    elif 'warm_previous' in base_plan:
        if not isinstance(base_plan['warm_previous'], dict) or 'resume' in plan or plan.get('fresh_checks'):
            raise ValueError('增量预热来源无效')
        expected = warm_test_plan(commit, production, pinned=base_plan['warm_previous'])
    else:
        expected = release_test_plan(commit, production)
        if base_plan.get('mode') == 'incremental':
            if plan.get('fresh_checks'):
                raise ValueError('强制重跑不能使用逐项复用计划')
            expected = incremental_execution(expected)
    if base_plan != expected:
        raise ValueError('发布包测试计划与线上提交及完整差异不一致')
    validate_stage_cache(plan, commit, version)
    if 'resume' in plan:
        if plan.get('mode') != 'full' or not version:
            raise ValueError('复用仅适用于完整发布验证')
        validate_resume_evidence(plan, commit, version, production)


def release_versions(commit: str, version: str, production: dict) -> dict:
    def pc_version(revision: str, legacy: str) -> str:
        if not git('ls-tree', '--name-only', revision, '--', 'frontend/VERSION'):
            return legacy
        value = git('show', f'{revision}:frontend/VERSION').strip()
        if not re.fullmatch(r'\d+\.\d+\.\d+', value):
            raise ValueError('PC 版本格式无效')
        return value

    def h5_version(revision: str) -> str:
        value = git('show', f'{revision}:frontend/H5/VERSION').strip()
        if not re.fullmatch(r'\d+\.\d+\.\d+', value):
            raise ValueError('H5 版本格式无效')
        return value

    after = h5_version(commit)
    pc_before = production['version']
    before = None
    base = production.get('commit')
    if isinstance(base, str) and re.fullmatch(r'[0-9a-f]{40}', base):
        try:
            before = h5_version(base)
            pc_before = pc_version(base, pc_before)
        except (subprocess.SubprocessError, ValueError):
            pass
    return {'pc_before': pc_before, 'pc_after': pc_version(commit, version),
            'h5_before': before, 'h5_after': after}


def tooling_commands(plan: dict) -> list[tuple[str, Path, list[str]]]:
    frontend = ROOT / 'frontend'
    commands = [
        ('测试依赖', ROOT, ['python3', 'backend/scripts/setup_test_environment.py', '--check']),
        ('后端选测', ROOT, ['bash', 'scripts/ops/test-local.sh', *plan['backend_paths'], '-q']),
        ('前端类型检查', frontend, ['npm', 'run', 'check']),
        ('前端选测', frontend, ['npm', 'run', 'test:unit', '--', *plan['frontend_paths']]),
    ]
    if plan['e2e_paths']:
        cases = plan.get('e2e_cases', {})
        specs = [str(PurePosixPath(path).relative_to('tests/e2e')) + (f':{line}' if line else '')
                 for path in plan['e2e_paths'] for line in cases.get(path, [None])]
        args = ['python3', '../scripts/ops/test-e2e-parallel.py', '--selected-cases']
        commands.append(('浏览器 E2E', frontend, [*args, *specs]))
    commands.append(('前端生产构建', frontend, ['npm', 'run', 'build']))
    return commands


def gate_commands(plan: dict | None = None, *, selection_dir: Path = Path('.')) -> list[tuple[str, Path, list[str]]]:
    if plan and plan.get('tooling_only'):
        return tooling_commands(plan)
    backend = ROOT / "backend"
    frontend = ROOT / "frontend"
    venv = backend / ".venv" / "bin"
    selected = bool(plan and plan.get('mode') == 'selected')
    unit = bool(plan and plan.get('mode') == 'unit')
    backend_args = [PY313, 'run_regression.py', 'changed' if selected else 'ci', '--backend-only', '--parallel']
    frontend_args = ['npm', 'run', 'test:full:all']
    if selected:
        backend_args = ['env', 'CI=true', 'HEIJIN_LOCAL_RELEASE=1', *backend_args,
                        '--changed-paths-file', str(selection_dir / 'backend-paths.json')]
    frontend_selected = selected or bool(plan and plan.get('frontend_incremental'))
    if frontend_selected:
        frontend_paths_file = selection_dir / 'frontend-paths.json'
        frontend_args = ['env', 'ERP_RELEASE_GATE=1', f'TEST_CHANGED_PATHS_FILE={frontend_paths_file}', 'npm', 'run', 'test:changed']
    backend_test = ("后端单元测试", ROOT, ["bash", "scripts/ops/test-local.sh", "tests/backend/unit", "-n", "4", "--dist=loadfile", "-q"]) if unit else (
        "后端选测" if selected else "后端全量", backend, backend_args,
    )
    if plan and plan.get('backend_special'):
        parallel = ['-n', '4', '--dist=loadfile'] if plan.get('scoped_sources') and len(plan['backend_paths']) >= 32 else []
        backend_test = ('后端选测', ROOT, ['bash', 'scripts/ops/test-local.sh', *plan['backend_paths'], *parallel, '-q'])
    if frontend_selected and plan.get('version_supplement'):
        frontend_args = ['npm', 'exec', '--', 'vitest', 'run', *plan['frontend_paths']]
    elif frontend_selected and plan.get('frontend_tooling'):
        frontend_args = ['npm', 'run', 'test:unit', '--', *plan['frontend_paths']]
    frontend_test = ("前端单元测试", frontend, ['npm', 'run', 'test:unit']) if unit else (
        "前端选测" if frontend_selected else "前端全量", frontend, frontend_args,
    )
    commands = [
        ("测试依赖", ROOT, ["python3", "backend/scripts/setup_test_environment.py", "--check"]),
        *STATIC_COMMANDS(backend, venv / "python3"),
        ("迁移基线", backend, ["bash", "scripts/check_baseline.sh"]),
        backend_test,
        ("前端类型检查", frontend, ["npm", "run", "check"]),
        frontend_test,
    ]
    if plan and plan.get('mode') == 'static':
        commands.remove(backend_test)
        commands.remove(frontend_test)
    elif plan and plan.get('frontend_only'):
        commands.remove(backend_test)
    elif selected and not plan.get('test_only'):
        # 使用发布计划已核对的完整消费者范围，不能只看原始 diff。
        backend_paths = plan.get('backend_paths', plan['paths'])
        frontend_paths = plan.get('frontend_paths', plan['paths'])
        if backend_paths and all(path.startswith(('frontend/', 'tests/frontend/', 'tests/e2e/')) for path in backend_paths):
            commands.remove(backend_test)
        # 接口契约可能改变前端请求和响应类型，保留前端门禁，由 test:changed 决定范围。
        contract = any(path.startswith('backend/app/') and re.search(
            r'/(auth|users|roles?|permissions?|routers?|schemas?|api)/|/[^/]*(router|schema|contract|permission|openapi|_api)[^/]*\.py$|/api\.py$',
            path, re.I) for path in frontend_paths)
        if frontend_paths and not contract and all(path.startswith(('backend/', 'tests/backend/', 'tests/e2e/')) for path in frontend_paths):
            commands.remove(frontend_test)
    if not unit and not (plan and plan.get('mode') == 'static'):
        independent = plan and plan.get('warm_previous', {}).get('browser_digest')
        e2e_mode = plan.get('e2e_mode', 'all') if selected or independent else 'all'
        if plan and plan.get('resume'):
            specs = [str(PurePosixPath(path).relative_to('tests/e2e')) for path in plan['resume']['e2e_paths']]
            commands.append(('浏览器 E2E', frontend, ['npm', 'run', 'test:e2e', '--', *specs]))
        elif e2e_mode == 'all':
            commands.append(('浏览器 E2E', frontend, ['npm', 'run', 'test:e2e:parallel']))
        elif e2e_mode == 'selected' and not plan.get('e2e_core') and plan.get('e2e_cases'):
            targets = [str(PurePosixPath(path).relative_to('tests/e2e')) + (f':{line}' if line else '')
                       for path in plan['e2e_paths'] for line in plan['e2e_cases'].get(path, [None])]
            commands.append(('浏览器 E2E', frontend, ['python3', '../scripts/ops/test-e2e-parallel.py',
                                                  '--selected-cases', *targets]))
        elif (e2e_mode == 'selected' and not plan.get('e2e_core') and len(plan.get('e2e_paths', [])) >= 2
              and plan.get('e2e_grep') == browser_filter(plan['e2e_paths'], False)):
            specs = [str(PurePosixPath(path).relative_to('tests/e2e')) for path in plan['e2e_paths']]
            commands.append(('浏览器 E2E', frontend, ['python3', '../scripts/ops/test-e2e-parallel.py',
                                                  '--selected-cases', *specs]))
        elif e2e_mode == 'selected' and plan.get('e2e_grep'):
            commands.append(('浏览器 E2E', frontend, ['npm', 'run', 'test:e2e', '--', '--grep', plan['e2e_grep']]))
        elif e2e_mode == 'selected':
            specs = [str(PurePosixPath(path).relative_to('tests/e2e')) for path in plan['e2e_paths']]
            commands.append(('浏览器 E2E', frontend, ['npm', 'run', 'test:e2e', '--', *specs]))
    if plan and plan.get('test_only'):
        commands = [entry for entry in commands if entry[0] not in {'后端选测', '前端选测'}]
        if plan['backend_tests']:
            commands.append(('后端选测', ROOT, ['bash', 'scripts/ops/test-local.sh', *plan['backend_tests'], '-q']))
        if any(path.startswith('tests/frontend/') for path in plan['frontend_paths']):
            commands.append(frontend_test)
    commands.append(('前端生产构建', frontend, ['npm', 'run', 'build']))
    return commands


def required_gates(plan: dict | None = None) -> list[str]:
    commands = gate_commands(plan) if plan else gate_commands()
    return ["依赖锁文件一致性", *[entry[0] for entry in commands],
            "线上结构恢复演练", "镜像架构和内容"]


def validate_bundle(directory: Path) -> dict:
    try:
        manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        version, commit = manifest["version"], manifest["commit"]
        production = manifest["production"]
        plan = manifest['test_plan']
        validate_test_plan(plan, commit, production, version)
        if manifest['versions'] != release_versions(commit, version, production):
            raise ValueError('发布包 PC 或 H5 版本与候选提交不一致')
        validate_candidate("dev", commit, commit, False, version, production["version"])
        for key in ("backend_image", "frontend_image"):
            if not re.fullmatch(r"sha256:[0-9a-f]{64}", production[key]):
                raise ValueError("旧镜像标识无效")
        validate_form_review(production["revision"], manifest["form_config_sha256"])
        expected = [f"heijin-local-{part}:{version}-{commit[:12]}" for part in ("backend", "frontend")]
        if manifest["images"] != expected or manifest["gates"] != required_gates(plan):
            raise ValueError("发布包缺少完整门禁或镜像标识不匹配")
        if not re.fullmatch(r"[0-9a-f]{64}", manifest["schema_sha256"]):
            raise ValueError("结构快照校验值无效")
        for name in ("images.tar.gz", "deployment.tar.gz"):
            checksum = manifest["sha256"][name]
            if not re.fullmatch(r"[0-9a-f]{64}", checksum) or sha256(directory / name) != checksum:
                raise ValueError(f"{name} 校验失败")
        with tarfile.open(directory / "deployment.tar.gz", "r:gz") as data:
            names = set()
            for member in data.getmembers():
                path = Path(member.name)
                allowed = member.name in {"VERSION", "deploy/docker-compose.yml", "deploy/scripts", "frontend/nginx.conf"} or member.name.startswith("deploy/scripts/")
                if (not allowed or ".." in path.parts or member.issym() or member.islnk()
                        or not (member.isfile() or member.isdir()) or path.name.startswith(".env")
                        or path.suffix in {".db", ".dump"} or "data" in path.parts or member.name in names):
                    raise ValueError("发布包包含不允许的文件")
                names.add(member.name)
            required = {"VERSION", "deploy/docker-compose.yml", "deploy/scripts/deploy.sh",
                        "deploy/scripts/backup_daily.sh", "deploy/scripts/publish_release_receipt.py", "frontend/nginx.conf"}
            if not required.issubset(names):
                raise ValueError("发布包缺少必需文件")
            version_file = data.extractfile("VERSION")
            if version_file is None or version_file.read().decode().strip() != version:
                raise ValueError("发布包中的版本不一致")
    except (KeyError, TypeError, OSError, UnicodeError, json.JSONDecodeError, tarfile.TarError) as exc:
        raise ValueError("发布包不完整或无法校验") from exc
    return manifest


def check_locks(env: dict[str, str]) -> None:
    """在临时目录重算两份锁文件，不覆盖工作区。"""
    tool = ROOT / "backend/.venv/bin/pip-compile"
    with tempfile.TemporaryDirectory(prefix="heijin-lockcheck-") as temp:
        root = Path(temp)
        (root / "backend").mkdir()
        for filename in ("requirements.txt", "requirements-dev.txt", "requirements.lock.txt", "requirements-dev.lock.txt"):
            shutil.copy2(ROOT / "backend" / filename, root / "backend" / filename)
        for args, output in (
            (["--no-emit-index-url", "--output-file=backend/requirements.lock.txt", "--strip-extras", "backend/requirements.txt"], "requirements.lock.txt"),
            (["--no-emit-index-url", "--allow-unsafe", "--constraint", "backend/requirements.lock.txt", "--output-file=backend/requirements-dev.lock.txt", "--strip-extras", "backend/requirements-dev.txt"], "requirements-dev.lock.txt"),
        ):
            call([str(tool), *args], cwd=root, env=env)
            if (root / "backend" / output).read_bytes() != (ROOT / "backend" / output).read_bytes():
                raise RuntimeError(f"{output} 与依赖声明不一致")


def schema_digest_bytes(data: bytes) -> str:
    normalized = b"\n".join(line for line in data.splitlines()
                             if not line.startswith((b"\\restrict ", b"\\unrestrict ")))
    return hashlib.sha256(normalized).hexdigest()


def production_schema_digest() -> str:
    command = '''cd /opt/heijin/deploy && docker compose exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -s --no-owner --no-privileges' '''
    data = subprocess.check_output([*ssh_command(), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", SSH_TARGET, command])
    return schema_digest_bytes(data)


DRILL_SOURCE_PATHS = (
    "VERSION", "backend/Dockerfile", "backend/requirements.lock.txt", "backend/alembic.ini",
    "backend/app", "backend/alembic", "backend/scripts/ensure_idempotency_records.py",
    "backend/scripts/maintenance/backfill_team_ownership.py",
    "backend/scripts/release_form_field_impact.py", "deploy/scripts/schema_diff.py",
)
DRILL_REQUIRED_FILES = {
    "VERSION", "backend/Dockerfile", "backend/requirements.lock.txt", "backend/alembic.ini",
    "backend/app/core/settings.py", "backend/alembic/env.py", "backend/scripts/ensure_idempotency_records.py",
    "backend/scripts/maintenance/backfill_team_ownership.py",
    "backend/scripts/release_form_field_impact.py", "deploy/scripts/schema_diff.py",
}


def validate_drill_source_archive(archive: Path) -> None:
    """演练包只允许候选源码，拒绝密钥、数据、链接和越界路径。"""
    seen: set[str] = set()
    files: set[str] = set()
    with tarfile.open(archive, "r:") as data:
        for member in data.getmembers():
            name = member.name.rstrip("/")
            path = PurePosixPath(name)
            allowed = ((member.isdir() and name == "backend/scripts/maintenance")
                       or name in DRILL_SOURCE_PATHS or name in {"backend", "backend/scripts", "deploy", "deploy/scripts"}
                       or name.startswith(("backend/app/", "backend/alembic/")))
            if (not allowed or path.is_absolute() or ".." in path.parts or name in seen
                    or member.issym() or member.islnk() or not (member.isfile() or member.isdir())
                    or any(part.startswith(".env") for part in path.parts)
                    or path.suffix in {".db", ".dump", ".sqlite", ".sqlite3"}
                    or "data" in path.parts):
                raise ValueError("演练源码包包含不允许的路径或文件")
            seen.add(name)
            if member.isfile():
                files.add(name)
    if not DRILL_REQUIRED_FILES.issubset(files):
        raise ValueError("演练源码包缺少必需文件")


def run_server_drill(commit: str) -> None:
    """仅上传候选源码；生产快照和临时库均留在服务器内。"""
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("无效的候选提交")
    token = secrets.token_hex(10)
    stage = f"/tmp/heijin-server-drill-{token}"
    ssh = [*ssh_command(), "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", SSH_TARGET]
    script = subprocess.check_output(["git", "show", f"{commit}:scripts/ops/production_drill_remote.sh"], cwd=ROOT)
    with tempfile.TemporaryDirectory(prefix="heijin-drill-source-") as temp:
        archive = Path(temp) / "source.tar"
        with archive.open("wb") as stream:
            subprocess.run(["git", "archive", "--format=tar", commit, *DRILL_SOURCE_PATHS], cwd=ROOT, stdout=stream, check=True)
        validate_drill_source_archive(archive)
        checksum = sha256(archive)
        call([*ssh, "mkdir", "-m", "700", stage])
        started = False
        try:
            with archive.open("rb") as stream:
                subprocess.run([*ssh, f"umask 077; cat > {shlex.quote(stage + '/source.tar')}"], stdin=stream, check=True)
            subprocess.run([*ssh, f"umask 077; cat > {shlex.quote(stage + '/drill.sh')}"], input=script, check=True)
            started = True
            args = ["bash", stage + "/drill.sh", token, checksum]
            subprocess.run([*ssh, " ".join(map(shlex.quote, args))], stdin=subprocess.DEVNULL, check=True)
        finally:
            if not started:
                cleanup = f"test ! -L {shlex.quote(stage)} && rm -rf -- {shlex.quote(stage)}"
                subprocess.run([*ssh, cleanup], stdin=subprocess.DEVNULL, check=False)


def check_production_schema(env: dict[str, str]) -> str:
    """在服务器内恢复生产快照并演练候选迁移；不下载生产数据。"""
    del env
    before = production_schema_digest()
    run_server_drill(git("rev-parse", "HEAD"))
    after = production_schema_digest()
    if before != after:
        raise RuntimeError("线上数据库结构在演练期间发生变化")
    return after


def start_parallel_gate(cwd: Path, args: list[str], env: dict[str, str]) -> subprocess.Popen:
    process = subprocess.Popen(args, cwd=cwd, env=env, start_new_session=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace", bufsize=1)
    capture_gate_output(process)
    return process


def stop_parallel_gates(processes: list[subprocess.Popen]) -> None:
    """只终止本次启动的进程组，并给临时测试库清理留出时间。"""
    groups = []
    for process in processes:
        try:
            os.killpg(process.pid, signal.SIGTERM)
            groups.append(process.pid)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + 15
    while groups and time.monotonic() < deadline:
        for process in processes:
            process.poll()
        remaining = []
        for group in groups:
            try:
                os.killpg(group, 0)
            except ProcessLookupError:
                continue
            except PermissionError:
                # macOS 在组退出期间可能短暂拒绝探测。继续回收和核对，实际发信号的权限错误仍上报。
                pass
            remaining.append(group)
        groups = remaining
        if groups:
            time.sleep(0.05)
    for group in groups:
        try:
            os.killpg(group, signal.SIGKILL)
        except ProcessLookupError:
            pass
    for process in processes:
        process.wait()


def run_serial_gate(cwd: Path, args: list[str], env: dict[str, str]) -> list[str]:
    process = start_parallel_gate(cwd, args, env)
    try:
        code = process.wait()
    except BaseException:
        stop_parallel_gates([process])
        finish_gate_output(process)
        raise
    locations = finish_gate_output(process)
    if code:
        exc = subprocess.CalledProcessError(code, args)
        exc.safe_locations = locations
        raise exc
    return locations


@contextmanager
def candidate_lock(commit: str):
    """正式准备和同一提交的本地预检共享锁，等待后重新读取阶段证据。"""
    import fcntl
    if not re.fullmatch('[a-f0-9]{40}', commit):
        raise ValueError('候选提交不完整')
    directory = ROOT / 'outputs/local-release/warm'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / (commit + '.lock')).open('a') as stream:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('同一提交正在验证，等待完成后核对证据', flush=True)
            fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def run_gates(commit: str, version: str, plan: dict | None = None, versions: dict | None = None,
              production_version: str | None = None, production: dict | None = None, *, warm=False, checkpoint=None) -> tuple[list[str], str]:
    if warm and (not production_version or not plan):
        raise ValueError("提交预检须提供已知基准和测试计划")
    started = datetime.now(timezone.utc)
    reports = ROOT / "outputs" / "local-release" / "reports"
    reports.mkdir(parents=True, exist_ok=True, mode=0o700)
    run_dir = Path(tempfile.mkdtemp(prefix=f"{version}-{commit[:12]}-{started:%Y%m%dT%H%M%SZ}-", dir=reports))
    def execute():
        with ExitStack() as cleanup:
            return execute_gates(commit, version, plan, versions, started, run_dir,
                                 warm=warm, checkpoint=checkpoint, cleanup=cleanup)

    if production_version is None:
        return execute()

    console = sys.stdout
    write_lock = threading.Lock()
    with (run_dir / "gate.log").open("x", encoding="utf-8", buffering=1) as evidence:
        class GateOutput:
            def write(self, data: str) -> int:
                with write_lock:
                    evidence.write(data)
                    return console.write(data)

            def flush(self) -> None:
                with write_lock:
                    evidence.flush()
                    console.flush()

        with redirect_stdout(GateOutput()):
            if production is not None:
                evidence.write(f"续跑环境 SHA256: {resume_context(production)}\n")
            evidence.write(f"线上版本: {production_version}；候选版本: {version}；提交: {commit}\n")
            return execute()


def stage_rows(statuses: dict[str, str], durations: dict[str, float]) -> list[str]:
    """日常检查和正式发布按计划顺序呈现，缓存验证依赖唯一的通过行。"""
    return [
        "", "| 阶段 | 结果 |", "| --- | --- |",
        *(f"| {title} | {status} |" for title, status in statuses.items()),
        "", "| 阶段耗时 | 秒 |", "| --- | ---: |",
        *(f"| {title} | {durations[title]:.1f} |" for title in statuses if title in durations),
    ]


WARM_WORKERS = 2
WARM_TESTS = frozenset({'后端全量', '后端选测', '后端单元测试', '前端全量', '前端选测', '前端单元测试', '浏览器 E2E'})


def parallel_gates_enabled(plan):
    return os.environ.get('HEIJIN_RELEASE_PARALLEL', '1') == '1' and not (plan and plan.get('resume'))


def execute_gates(commit: str, version: str, plan: dict | None, versions: dict | None,
                  started: datetime, run_dir: Path, *, cleanup: ExitStack, warm=False, checkpoint=None) -> tuple[list[str], str]:
    cache_module = gate_cache_module()
    base_env = gate_environment(cache_module)
    env = dict(base_env)
    env["PYTHONPATH"] = os.pathsep.join((str(ROOT / "dependencies/python313-runtime"), str(ROOT / "backend")))
    env["PYTHON"] = PY313
    env["BASELINE_DB"] = "heijin_erp_drill_" + secrets.token_hex(10)
    path = run_dir / "release-test-report.md"

    if plan and (plan['mode'] == 'selected' or plan.get('frontend_incremental')):
        for target in ('backend', 'frontend'):
            paths = plan.get(f'{target}_paths', plan['paths'])
            (run_dir / f'{target}-paths.json').write_text(json.dumps(paths, ensure_ascii=False), encoding='utf-8')
        commands = gate_commands(plan, selection_dir=run_dir)
    else:
        commands = gate_commands(plan) if plan else gate_commands()
    gates = ["依赖锁文件一致性", *[entry[0] for entry in commands], "线上结构恢复演练"]
    statuses = {gate: "未执行" for gate in gates}
    durations: dict[str, float] = {}
    failures: dict[str, str] = {}
    test_locations: dict[str, list[str]] = {}
    by_title = {title: (cwd, args) for title, cwd, args in commands}
    mode = plan['mode'] if plan else 'full'
    backend_titles = [*cache_module.STATIC_TITLES, "迁移基线"]
    if plan and plan.get('tooling_only'):
        backend_titles = []
    frontend_titles = ["前端类型检查"]
    backend_test = None
    for title in by_title:
        if title in {'后端选测', '后端单元测试', '后端全量'}:
            backend_test = title
            backend_titles.append(title)
        elif title in {'前端选测', '前端单元测试', '前端全量'}:
            frontend_titles.append(title)
    scope = '、'.join(group[-1] for group in (backend_titles, frontend_titles) if group)
    if "浏览器 E2E" in by_title:
        frontend_titles.append("浏览器 E2E")
    reused = {"后端全量", "前端全量"} if plan and plan.get('resume') else set()
    if reused and not plan["resume"]["e2e_paths"]:
        reused.add("浏览器 E2E")

    if plan is not None:
        plan.pop('stage_cache', None)
    cache = cache_module.GateCache(ROOT, commit, version, plan, base_env, run_dir)
    cache_enabled = plan is not None and (run_dir / 'gate.log').is_file()
    cache_misses = {}
    if cache_enabled and not plan.get('fresh_checks'):
        for title, cwd, args in commands:
            if title in reused or (title == '浏览器 E2E' and plan.get('resume')):
                continue
            proof = cache.lookup(title, cwd, args)
            if proof is not None:
                reused.add(title)
                plan.setdefault('stage_cache', {})[title] = proof
            elif cache.last_miss:
                cache_misses[title] = cache.last_miss
    elif cache_enabled:
        cache_misses = {title: '已要求强制重跑' for title, _, _ in commands if title in cache_module.CACHEABLE}

    def check_candidate() -> None:
        if git("rev-parse", "HEAD") != commit or git("status", "--porcelain", "--untracked-files=normal"):
            raise RuntimeError("门禁期间代码发生变化，发布中止")

    def run_step(title: str, action):
        if title in reused:
            try:
                check_candidate()
                proof = plan.get('stage_cache', {}).get(title) if plan else None
                if proof:
                    cache_module.validate_evidence(proof, ROOT, commit, version, plan)
            except BaseException as exc:
                statuses[title] = '失败'
                failures[title] = failure_detail(exc)
                raise
            statuses[title] = "复用通过"
            durations[title] = 0.0
            print(f"\n==> {title}（复用已通过结果）", flush=True)
            return None
        if cache_enabled and title in by_title:
            cwd, args = by_title[title]
            if warm and title in WARM_TESTS:
                _, command = cache.key(title, cwd, args)
                print(f'{title}阶段缓存核对：{cache.missing_reason(title, command)}', flush=True)
            cache.invalidate(title, cwd, args)
        print(f"\n==> {title}", flush=True)
        statuses[title] = "运行中"
        start = time.time()
        try:
            result = action()
            check_candidate()
            statuses[title] = "通过"
            return result
        except BaseException as exc:
            statuses[title] = "中断" if isinstance(exc, KeyboardInterrupt) else "失败"
            failures[title] = failure_detail(exc)
            raise
        finally:
            durations[title] = max(0.0, time.time() - start)

    def command_env(title: str) -> dict:
        if title == "前端生产构建":
            return {**base_env, "HEIJIN_UI_GUARD_DIR": str(run_dir), "VITE_API_BASE": "/api"}
        if title in {"前端类型检查", "前端选测"}:
            return {**base_env, "HEIJIN_UI_GUARD_DIR": str(run_dir), "ERP_RELEASE_GATE": "1"}
        return env if title in {"迁移基线", backend_test} else base_env

    # 分层证明只在同一候选、同一计划下复用。命令行由本次核验结果构造，绝不读取外部跳过清单。
    layer_hits = set()

    def stage_args(title, cwd, args):
        if title != '前端全量' or not cache_enabled or mode not in {'full', 'incremental'}:
            return args
        for layer, name in cache_module.WEB_LAYERS.items():
            proof = None if plan.get('fresh_checks') else cache.lookup(layer, cwd, args)
            if proof is not None:
                plan.setdefault('stage_cache', {})[layer] = proof
                layer_hits.add(name)
            else:
                cache.invalidate(layer, cwd, args)
        if not layer_hits:
            return args
        evidence = run_dir / 'frontend-layers.json'
        cache_module.atomic_json(evidence, {
            name: plan['stage_cache'][layer] for layer, name in cache_module.WEB_LAYERS.items()
            if name in layer_hits
        })
        return [*args, '--', f'--layer-evidence={evidence}']

    def run_backend(cwd, args, child_env):
        # 文件清单与缓存命令保持原样，仅在启动 pytest 前限制预热并发。
        if warm and 'run_regression.py' in args and '--parallel' in args:
            args = [arg for arg in args if arg != '--parallel']
            opts = child_env.get('PYTEST_ADDOPTS', '')
            child_env = dict(child_env, PYTEST_ADDOPTS=(opts + f' -n {WARM_WORKERS} --dist=loadfile').strip())
        elif warm and 'scripts/ops/test-local.sh' in args:
            args = list(args)
            if '-n' in args:
                args[args.index('-n') + 1] = str(WARM_WORKERS)
            elif child_env.get('HEIJIN_WARM_QUEUE'):
                args.extend(['-n', str(WARM_WORKERS), '--dist=loadfile'])
        return run_serial_gate(cwd, args, child_env)

    partial = (cache_enabled and (warm or mode == 'incremental' or (mode == 'selected' and plan.get('severity') == 'P0'))
               and not plan.get('fresh_checks') and not plan.get('resume') and not plan.get('finder_delta')
               and not plan.get('version_supplement'))

    def run_command(title: str) -> None:
        cwd, args = by_title[title]
        try:
            child_env = command_env(title)
            if warm:
                # 仅约束预检子进程，保留正式发布的调度和缓存身份。
                limit = str(WARM_WORKERS) if title in WARM_TESTS else "4"
                child_env = {**child_env, "HEIJIN_COMMIT_WARMUP": "1", "GOMAXPROCS": limit, "RAYON_NUM_THREADS": limit}
                if title == '浏览器 E2E':
                    child_env['HEIJIN_E2E_CONCURRENCY'] = limit
            if partial and not warm and title in WARM_TESTS:
                # 仅测试子进程启用逐项清单与结果报告，构建、锁校验和恢复演练不受影响。
                child_env = dict(child_env, HEIJIN_COMMIT_WARMUP='1')
            if partial and title in {'前端全量', '前端选测', '浏览器 E2E'}:
                if warm and getattr(checkpoint, 'state', None):
                    marker = 'browser-handoff.json' if title == '浏览器 E2E' else 'frontend-handoff.json'
                    child_env['HEIJIN_WARM_QUEUE'] = json.dumps([str(checkpoint.state), commit, str(run_dir / marker)])
                web = runpy.run_path(str(Path(__file__).with_name('release') / 'web_evidence.py'), run_name='warm_' + title)
                test_locations[title] = web['run_web'](
                    cache, cache_module, title, cwd, stage_args(title, cwd, args), child_env, run_serial_gate, check_candidate)
            elif partial and title in {'后端全量', '后端选测'}:
                if warm and getattr(checkpoint, 'state', None):
                    child_env['HEIJIN_WARM_QUEUE'] = json.dumps(
                        [str(checkpoint.state), commit, str(run_dir / 'handoff.json')])
                selected = runpy.run_path(str(Path(__file__).with_name('release') / 'file_evidence.py'), run_name='warm_backend')
                test_locations[title] = selected['run_selected'](
                    cache, cache_module, title, cwd, args, child_env, run_backend, check_candidate,
                    verified_ocr=getattr(checkpoint, 'verified_ocr', None))
            else:
                runner = run_backend if title == backend_test else run_serial_gate
                test_locations[title] = runner(cwd, stage_args(title, cwd, args), child_env)
        except subprocess.CalledProcessError as exc:
            test_locations[title] = getattr(exc, "safe_locations", [])
            raise

    def run_parallel() -> None:
        lanes = [deque(backend_titles), deque(frontend_titles)]
        running: dict[int, tuple[str, subprocess.Popen, float]] = {}
        interrupted = 0

        def terminate(signum, _frame):
            nonlocal interrupted
            if not interrupted:
                interrupted = signum

        previous_signals = {sig: signal.signal(sig, terminate) for sig in (signal.SIGINT, signal.SIGTERM)}
        try:
            while running or any(lanes):
                if interrupted:
                    raise SystemExit(128 + interrupted)
                for lane, titles in enumerate(lanes):
                    if interrupted:
                        raise SystemExit(128 + interrupted)
                    if lane in running or not titles:
                        continue
                    # 低配或繁忙机器只重叠静态检查。
                    if stagger_full and titles[0] == "前端全量" and (lanes[0] or 0 in running):
                        continue
                    title = titles.popleft()
                    cwd, args = by_title[title]
                    if title in reused:
                        run_step(title, lambda: None)
                        continue
                    if cache_enabled:
                        cache.invalidate(title, cwd, args)
                    print(f"\n==> {title}", flush=True)
                    statuses[title] = "运行中"
                    start = time.time()
                    try:
                        process = start_parallel_gate(cwd, stage_args(title, cwd, args), command_env(title))
                    except BaseException as exc:
                        statuses[title] = "中断" if isinstance(exc, KeyboardInterrupt) else "失败"
                        failures[title] = failure_detail(exc)
                        durations[title] = max(0.0, time.time() - start)
                        raise
                    running[lane] = (title, process, start)
                    if interrupted:
                        raise SystemExit(128 + interrupted)
                progressed = False
                for lane, (title, process, start) in list(running.items()):
                    code = process.poll()
                    if code is None:
                        continue
                    progressed = True
                    durations[title] = max(0.0, time.time() - start)
                    test_locations[title] = finish_gate_output(process)
                    if code:
                        statuses[title] = "失败"
                        failures[title] = f"命令退出码 {code}"
                        raise subprocess.CalledProcessError(code, process.args)
                    try:
                        check_candidate()
                    except BaseException as exc:
                        statuses[title] = "中断" if isinstance(exc, KeyboardInterrupt) else "失败"
                        failures[title] = failure_detail(exc)
                        raise
                    statuses[title] = "通过"
                    del running[lane]
                    print(f"✓ {title} ({durations[title]:.1f}s)", flush=True)
                if running and not progressed:
                    time.sleep(0.05)
            if interrupted:
                raise SystemExit(128 + interrupted)
        except BaseException:
            active = []
            for title, process, start in running.values():
                code = process.poll()
                durations[title] = max(0.0, time.time() - start)
                if statuses[title] in {"失败", "中断"}:
                    active.append(process)
                elif code is None:
                    statuses[title] = "中断"
                    active.append(process)
                else:
                    statuses[title] = "通过" if code == 0 else "失败"
                    if code:
                        active.append(process)
            stop_parallel_gates(active)
            for title, process, _ in running.values():
                test_locations[title] = finish_gate_output(process)
            raise
        finally:
            for sig, handler in previous_signals.items():
                # 首次终止信号决定退出码。保留处理器直至子进程回收和中断报告写完。
                if interrupted:
                    cleanup.callback(signal.signal, sig, handler)
                else:
                    signal.signal(sig, handler)

    handed_off = False
    stagger_full = mode == "full" and not GATE_PREVIEW["overlap_full_suites"]()
    parallel = not warm and not partial and parallel_gates_enabled(plan)
    tests = [title for title in by_title if title in WARM_TESTS]
    enabled = getattr(checkpoint, 'parallel', parallel_gates_enabled(plan)) if warm else parallel_gates_enabled(plan)
    overlap = (warm or partial) and enabled and len(tests) > 1
    warm_label = f'预热并行（每路最多 {WARM_WORKERS} 个 worker）' if warm else '发布增量核验 '

    def execute_title(title):
        if warm and title in WARM_TESTS and hasattr(checkpoint, 'lane'):
            with checkpoint.lane(title) as current:
                if not current:
                    statuses[title] = '已交接'
                    return
                run_step(title, lambda: run_command(title))
        else:
            run_step(title, lambda: run_command(title))

    def batch_results(batch):
        # 仅测试并发，进度、交接与失败判定由主线程按完成顺序处理。
        if len(batch) == 1:
            yield batch[0], lambda: execute_title(batch[0])
            return
        print(warm_label + ' ' + '、'.join(batch), flush=True)
        with ThreadPoolExecutor(max_workers=len(batch)) as pool:
            pending = {pool.submit(execute_title, name): name for name in batch}
            for future in as_completed(pending):
                yield pending[future], future.result

    succeeded = False
    try:
        if parallel and mode == "full":
            print("全量套件调度：" + ("错峰" if stagger_full else "并行"), flush=True)
        scheduled = ["测试依赖", *backend_titles, *frontend_titles, "前端生产构建"]
        if len(commands) != len(scheduled) or set(by_title) != set(scheduled):
            raise RuntimeError("发布门禁与执行计划不匹配")
        if not warm:
            run_step(gates[0], lambda: check_locks(base_env))
        run_step("测试依赖", lambda: run_command("测试依赖"))
        if parallel:
            run_parallel()
        else:
            first_failure = None
            batches = [[title] for title in list(by_title)[1:] if not overlap or title not in WARM_TESTS]
            if overlap:
                batches.insert(-1, tests)
            remaining = [name for batch in batches for name in batch]
            previous = '测试依赖'
            for batch in batches:
                if warm and checkpoint and checkpoint(previous, durations, remaining.copy()):
                    if first_failure:
                        raise first_failure
                    handed_off = True
                    return [], ''
                for title, finish in batch_results(batch):
                    remaining.remove(title)
                    previous = title
                    try:
                        finish()
                    except subprocess.CalledProcessError as exc:
                        if not warm or not 0 < exc.returncode < 128 or title in reused:
                            raise
                        check_candidate()
                        marker = 'handoff.json' if title.startswith('后端') else 'frontend-handoff.json'
                        if title == '浏览器 E2E':
                            marker = 'browser-handoff.json'
                        if (title in WARM_TESTS and checkpoint
                                and (run_dir / marker).is_file() and checkpoint(title + '交接', durations, remaining.copy())):
                            statuses[title] = '已交接'
                            failures.pop(title, None)
                            if first_failure:
                                raise first_failure
                            handed_off = True
                            return [], ''
                        first_failure = first_failure or exc
                        previous += '（失败）'
                        print(f'{title}失败，继续独立检查，本轮不能签发通过凭据', flush=True)
                    if overlap and title in tests and checkpoint and WARM_TESTS.intersection(remaining):
                        checkpoint(previous, durations, remaining.copy())
            if warm and checkpoint:
                checkpoint('预热失败' if first_failure else '前端生产构建', durations, [])
            if first_failure:
                raise first_failure
            if warm and getattr(checkpoint, 'handed_off', False):
                handed_off = True
                return [], ''
        if parallel:
            run_step("前端生产构建", lambda: run_command("前端生产构建"))
        # 测试失败不触碰生产快照。每个成功候选仍用当时的真实数据验证一次。
        schema_digest = "" if warm else run_step("线上结构恢复演练", lambda: check_production_schema(env))
        succeeded = True
        return [gate for gate in gates if statuses[gate] in {"通过", "复用通过"}], schema_digest
    finally:
        finished = datetime.now(timezone.utc)
        result = ("预检通过" if warm else "通过") if succeeded else ("已交接" if handed_off else "失败")
        path_escapes = str.maketrans({'|': '&#124;', '\n': '&#10;', '\r': '&#13;'})
        changed_paths = ', '.join(item.translate(path_escapes) for item in plan.get('paths', [])) if plan else ''
        report = [
            "# ERP 提交预检（不含生产演练，不可部署）" if warm else "# ERP 发布前测试报告",
            "",
            "| 项目 | 内容 |",
            "| --- | --- |",
            f"| ERP 版本 | `{version}` |",
            f"| 风险等级 | {plan.get('severity', 'P0')} |" if plan else "| 风险等级 | P0 |",
            f"| 影响范围 | {plan.get('impact_scope', '全站或未明确')} |" if plan else "| 影响范围 | 全站或未明确 |",
            f"| PC 版本变化 | {versions['pc_before']} → {versions['pc_after']} |" if versions else "| PC 版本变化 | 未提供 |",
            f"| H5 版本变化 | {versions['h5_before'] or '线上版本无法确认'} → {versions['h5_after']} |" if versions else "| H5 版本变化 | 未提供 |",
            f"| 候选提交 | `{commit}` |",
            f"| 阶段缓存计划 SHA256 | `{cache.context['plan']}` |",
            f"| 阶段缓存复用 | {', '.join(sorted(plan.get('stage_cache', {}))) if plan else '无'} |",
            f"| 复用提交 | `{plan['resume']['commit']}` |" if plan and plan.get('resume') else "| 复用提交 | 无 |",
            f"| 复用报告 SHA256 | `{plan['resume']['report_sha256']}` |" if plan and plan.get('resume') else "| 复用报告 SHA256 | 无 |",
            f"| 复用日志 SHA256 | `{plan['resume']['log_sha256']}` |" if plan and plan.get('resume') else "| 复用日志 SHA256 | 无 |",
            f"| 浏览器核心标签 | {'@core' if plan and plan.get('e2e_core') else '无额外标签'} |",
            f"| 选测浏览器规格 | {', '.join(plan.get('e2e_paths', [])) or '无单独指定'} |" if plan else "| 选测浏览器规格 | 无单独指定 |",
            f"| 浏览器复测规格 | {', '.join(plan['resume']['e2e_paths'])} |" if plan and plan.get('resume') else "| 浏览器复测规格 | 按测试计划 |",
            f"| 浏览器复用提交 | `{plan['resume']['browser']['commit']}` |" if plan and plan.get('resume', {}).get('browser') else "| 浏览器复用提交 | 无 |",
            f"| 浏览器报告 SHA256 | `{plan['resume']['browser']['report_sha256']}` |" if plan and plan.get('resume', {}).get('browser') else "| 浏览器报告 SHA256 | 无 |",
            f"| 浏览器日志 SHA256 | `{plan['resume']['browser']['log_sha256']}` |" if plan and plan.get('resume', {}).get('browser') else "| 浏览器日志 SHA256 | 无 |",
            f"| 浏览器结果 SHA256 | `{plan['resume']['browser']['result_sha256']}` |" if plan and plan.get('resume', {}).get('browser') else "| 浏览器结果 SHA256 | 无 |",
            "| 通道 | 本地发布 |",
            f"| 门禁运行方式 | {warm_label if overlap else '前后端并行' if parallel else '串行'} |",
            f"| 范围 | {scope}、{'浏览器 E2E' if '浏览器 E2E' in by_title else '无浏览器 E2E'}及发布预检 |",
            f"| 基准提交 | `{plan.get('base') or '线上提交无法确认' if plan else '未提供'}` |",
            f"| 全量原因 | {(plan.get('reason') or ('线上提交无法确认' if plan.get('mode') == 'full' and not plan.get('base') else '无')) if plan else '未提供'} |",
            f"| 变更文件 | {(changed_paths or '无法确认或无变更') if plan else '未提供'} |",
            f"| 开始时间 | {started.isoformat(timespec='seconds')} |",
            f"| 结束时间 | {finished.isoformat(timespec='seconds')} |",
            f"| 门禁总耗时 | {(finished - started).total_seconds():.1f} 秒 |",
            f"| 结果 | {result} |",
            *stage_rows(statuses, durations),
        ]
        if plan and 'finder_delta' in plan:
            delta = plan['finder_delta']
            report += ['', '### 已验证全量与后续找号增量', '',
                       f"- 全量来源 `{delta['commit']}`，包含前后端和浏览器",
                       f"- 原始报告 SHA256 `{delta['report_sha256']}`",
                       f"- 原始日志 SHA256 `{delta['log_sha256']}`",
                       "- 后续增量 " + "、".join(delta['increments']),
                       "- 本次选测 " + "、".join(plan['backend_paths'])]
        if cache_misses:
            report += ['', '| 未复用阶段 | 原因 |', '| --- | --- |']
            for title, reason in cache_misses.items():
                report.append(f'| {title} | {reason} |')
        if failures:
            report += ["", "| 失败阶段 | 安全定位信息 |", "| --- | --- |"]
            for gate, detail in failures.items():
                report.append(f"| {gate} | {detail} |")
        for gate in gates:
            if statuses[gate] == "失败" and test_locations.get(gate):
                report += ["", f"### {gate}：失败用例及断言位置", ""]
                for item in test_locations[gate]:
                    report.append(f"- `{item}`")
                    assertion = safe_assertion_source(item)
                    if assertion:
                        report.append(f"  - 断言（字面量已隐藏）：`{assertion}`")
        if plan and plan.get('e2e_reused'):
            report += ['', '沿用已通过的核心浏览器规格', *(f"- `{p}`" for p in plan['e2e_reused'])]
        if plan and plan.get('frontend_incremental'):
            report += ['', f"前端增量选测 {len(plan['frontend_paths'])} 个测试文件",
                       *(f"- `{p}`" for p in plan['frontend_paths'])]
        if plan and plan.get('backend_special'):
            heading = '后端关联测试' if plan.get('scoped_sources') else '后端业务测试沿用已验证结果，补测范围：'
            report += ['', heading, *(f"- `{p}`" for p in plan['backend_paths'])]
        if plan and plan.get('warm_previous'):
            report += ['', f"增量预热基准 `{plan['warm_previous']['commit']}`，证据摘要 `{plan['warm_previous']['digest']}`",
                       f"本段选测 {plan['warm_severity']}，变更文件 {len(plan['warm_paths'])} 个",
                       *(f"- `{item}`" for item in plan['warm_paths'])]
        if plan and plan.get('stage_cache'):
            sources = sorted({p['warm_source'] for p in plan['stage_cache'].values() if 'warm_source' in p})
            if sources:
                report.append('升版复用的预热提交 ' + '、'.join(sources))
            report += ['', '| 复用阶段 | 来源批次 | 报告 SHA256 | 日志 SHA256 |', '| --- | --- | --- | --- |']
            for title, proof in sorted(plan['stage_cache'].items()):
                source_report = proof.get('source_report', proof['report'])
                report.append(f"| {title} | {Path(source_report).parent.name} | `{proof['report_sha256']}` | `{proof['log_sha256']}` |")
        if plan and plan.get('resume') and statuses.get('浏览器 E2E') in {'通过', '失败'}:
            result = ROOT / 'frontend/test-results/playwright-report.json'
            if result.is_file() and result.stat().st_mtime >= started.timestamp():
                shutil.copyfile(result, run_dir / 'browser.json')
        layers = set()
        if cache_enabled and statuses.get('前端全量') in {'通过', '失败', '中断'}:
            sys.stdout.flush()
            layers = cache_module.passed_layers((run_dir / 'gate.log').read_text())
            layers = {t for t in layers if cache_module.WEB_LAYERS[t] not in layer_hits}
            if layers:
                report += ['', '| 前端分层 | 结果 |', '| --- | --- |', *(f'| {t} | 通过 |' for t in sorted(layers))]
        path.write_text("\n".join(report) + "\n", encoding="utf-8")
        print(f"\n全量测试报告：{path}", flush=True)
        if cache_enabled and git('rev-parse', 'HEAD') == commit and not git('status', '--porcelain', '--untracked-files=normal'):
            sys.stdout.flush()
            for layer in layers:
                cache.record(layer, *by_title['前端全量'], path, run_dir / 'gate.log')
            for title, cwd, args in commands:
                if title == '前端全量' and layer_hits:
                    continue  # 混合来源逐层保留，不写成一次完整实跑。
                if statuses[title] == '通过' and not (title == '浏览器 E2E' and plan.get('resume')):
                    cache.record(title, cwd, args, path, run_dir / 'gate.log')


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_images(source: Path, tags: list[str], *, cache_only=False) -> None:
    """同一份提交归档只构建一次，任一平台检查失败均禁止导出。"""
    def build(part, tag):
        output = ["--output=type=cacheonly"] if cache_only else ["--load", "-t", tag]
        call(["docker", "buildx", "build", "--platform", "linux/amd64", *output,
              "-f", str(source / part / "Dockerfile"), str(source)])
        if cache_only:
            return
        arch = call(["docker", "image", "inspect", "--format", "{{.Architecture}}", tag], capture=True)
        if arch != "amd64":
            raise RuntimeError(f"{tag} 架构不是 amd64")

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(build, ("backend", "frontend"), tags))


def bundle_receipt(manifest: dict) -> Path:
    cache = gate_cache_module()
    return cache.shared_directory() / "packages" / (cache.digest(manifest) + ".json")


def verified_bundle_context(manifest: dict) -> bool:
    try:
        receipt = json.loads(bundle_receipt(manifest).read_text())
        return receipt == {"context": resume_context(manifest["production"])}
    except (OSError, ValueError):
        return False


def recent_drill(manifest: dict) -> bool:
    """仅代码和文档等不涉及生产数据的发布允许短时复核，未知范围重新演练。"""
    production = manifest["production"]
    base = production.get("commit")
    plan = manifest.get("test_plan", {})
    if (not base or plan.get("base") != base or plan.get("fresh_checks")
            or not production.get("revision") or not manifest.get("drill_completed_at")):
        return False
    try:
        age = time.time() - float(manifest["drill_completed_at"])
    except (TypeError, ValueError, OverflowError):
        return False
    if not 0 <= age <= 900 or not verified_bundle_context(manifest):
        return False
    paths = release_diff_paths(base, manifest["commit"])
    if not paths or not all(path == "VERSION" or path.startswith(("frontend/", "tests/", "docs/"))
                            for path in paths):
        return False
    return migration_scripts().get_current_head() == production["revision"]


def reusable_images(root: Path, commit: str, version: str, production: dict, plan: dict | None) -> tuple[Path, dict] | None:
    """只复用已验包的同一提交产物。新一轮测试、结构演练和发布清单仍独立生成。"""
    if not plan or plan.get("fresh_checks") or not production.get("backend_image"):
        return None
    candidates = sorted(root.glob(f"{version}-{commit[:12]}-*/manifest.json"),
                        key=lambda f: f.stat().st_mtime_ns, reverse=True)
    for path in candidates[:3]:
        try:
            old = validate_bundle(path.parent)
            if (old["commit"] == commit and old["version"] == version and old["production"] == production
                    and old.get("image_member_sizes") and verified_bundle_context(old)):
                return path.parent, old
        except (ValueError, OSError, RuntimeError, subprocess.SubprocessError, tarfile.TarError):
            continue
    return None


def build_package(commit: str, version: str, production: dict[str, str], gates: list[str], schema_digest: str, form_digest: str | None, plan: dict | None = None, versions: dict | None = None) -> Path:
    drill_completed_at = time.time()
    out_root = ROOT / "outputs" / "local-release"
    out_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    output = out_root / f"{version}-{commit[:12]}-{secrets.token_hex(4)}"
    output.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix="heijin-release-") as temp:
        source = Path(temp) / "source"
        source.mkdir()
        archive = Path(temp) / "source.tar"
        with archive.open("wb") as stream:
            subprocess.run(["git", "archive", "--format=tar", commit], cwd=ROOT, stdout=stream, check=True)
        with tarfile.open(archive) as data:
            data.extractall(source, filter="data")
        tags = [f"heijin-local-{part}:{version}-{commit[:12]}" for part in ("backend", "frontend")]
        prior = reusable_images(out_root, commit, version, production, plan)
        if prior:
            prior, previous = prior
            print(f"复用已验包镜像：{prior.name}", flush=True)
            images = output / "images.tar.gz"
            shutil.copyfile(prior / images.name, images)
            if sha256(images) != previous["sha256"][images.name]:
                raise ValueError("复用镜像在复制期间发生变化")
            layer_sizes = previous["image_member_sizes"]
        else:
            build_images(source, tags)
            inspect_script = r'''set -eu
sp="$(python3 -c 'import site; print(site.getsitepackages()[0])')"
test -d "$sp"
test "$(find "$sp" -name '*.pyc' | wc -l | tr -d ' ')" -eq 0
test "$(find "$sp" -maxdepth 1 \( -iname 'uvloop*' -o -iname 'httptools*' -o -iname 'watchfiles*' \) | wc -l | tr -d ' ')" -eq 0
! command -v strip >/dev/null 2>&1
'''
            call(["docker", "run", "--rm", "--network", "none", "--entrypoint", "sh", tags[0], "-c", inspect_script])
            images = output / "images.tar.gz"
            with tempfile.TemporaryFile() as raw:
                subprocess.run(["docker", "save", *tags], stdout=raw, check=True)
                layer_sizes = IMAGE_LAYERS["pack"](raw, images)
        deployment = output / "deployment.tar.gz"
        with tarfile.open(deployment, "w:gz") as data:
            for name in ("VERSION", "deploy/docker-compose.yml", "deploy/scripts", "frontend/nginx.conf"):
                data.add(source / name, arcname=name)
        with tarfile.open(deployment, "r:gz") as data:
            for member in data.getmembers():
                path = Path(member.name)
                if (member.issym() or member.islnk() or ".." in path.parts or
                        path.name.startswith(".env") or path.suffix in {".db", ".dump"} or "data" in path.parts):
                    raise RuntimeError("发布包包含链接、敏感配置或数据文件，已中止")
        manifest = {
            "version": version, "commit": commit, "production": production,
            "created_at": datetime.now(timezone.utc).isoformat(), "gates": [*gates, "镜像架构和内容"],
            "image_member_sizes": layer_sizes,
            "drill_completed_at": drill_completed_at,
            "images": tags, "schema_sha256": schema_digest, "form_config_sha256": form_digest,
            "sha256": {images.name: sha256(images), deployment.name: sha256(deployment)},
        }
        if plan is not None:
            manifest['test_plan'] = plan
        if versions is not None:
            manifest['versions'] = versions
        (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        try:
            gate_cache_module().atomic_json(bundle_receipt(manifest), {"context": resume_context(production)})
        except OSError:
            print("无法保存本机发布包凭据，后续重新构建和演练", flush=True)
    return output


def deploy_package(directory: Path, manifest: dict, production: dict[str, str]) -> None:
    commit, version = candidate_state(production)
    if (commit, version) != (manifest["commit"], manifest["version"]) or production != manifest["production"]:
        raise ValueError("发布包与当前候选提交或线上状态不一致")
    env = dict(os.environ)
    for key in ("PYTHONPATH", "DATABASE_URL", "TEST_DATABASE_URL", "E2E_DATABASE_URL", "BASE_URL"):
        env.pop(key, None)
    env["PYTHONPATH"] = os.pathsep.join((str(ROOT / "dependencies/python313-runtime"), str(ROOT / "backend")))
    if recent_drill(manifest):
        print("==> 复核本次准备期间已通过的恢复演练及实时结构摘要", flush=True)
        schema_digest = production_schema_digest()
    else:
        print("==> 再次执行线上结构恢复演练", flush=True)
        schema_digest = check_production_schema(env)
    if schema_digest != manifest["schema_sha256"]:
        raise ValueError("线上数据库结构已变化，请重新运行本地门禁")
    if candidate_state(production) != (commit, version) or remote_state() != production:
        raise ValueError("候选提交或线上状态在演练期间发生变化")
    archive_bytes = sum((directory / name).stat().st_size for name in ("images.tar.gz", "deployment.tar.gz"))
    call([*ssh_command(), "-o", "BatchMode=yes", SSH_TARGET,
          "if test -f /usr/local/lib/heijin-image-retention/retention.py; then "
          f"python3 -B /usr/local/lib/heijin-image-retention/retention.py preflight {archive_bytes}; fi"])
    stage = call([*ssh_command(), "-o", "BatchMode=yes", SSH_TARGET, "mktemp", "-d", "/tmp/heijin-local-cd.XXXXXXXXXX"], capture=True)
    if not re.fullmatch(r"/tmp/heijin-local-cd\.[A-Za-z0-9]{10}", stage):
        raise ValueError("服务器返回了不安全的临时目录")
    ssh = [*ssh_command(), "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", SSH_TARGET]
    print("==> 核对镜像层并补传缺失内容", flush=True)
    images = directory / "images.tar.gz"
    IMAGE_LAYERS["upload"](ssh, stage, images, manifest.get("image_member_sizes", [images.stat().st_size]),
                           manifest["sha256"]["images.tar.gz"])
    with (directory / "deployment.tar.gz").open("rb") as stream:
        subprocess.run([*ssh, f"umask 077; cat > {stage}/deployment.tar.gz"], stdin=stream, check=True)
    args = [stage, version, commit, production["version"], production["backend_image"],
            production["frontend_image"], manifest["sha256"]["images.tar.gz"],
            manifest["sha256"]["deployment.tar.gz"], schema_digest, manifest["form_config_sha256"] or "-",
            production["revision"], hashlib.sha256(json.dumps(production["increments"], sort_keys=True).encode()).hexdigest(),
            sha256(INVENTORY)]
    with INVENTORY.open("rb") as stream:
        subprocess.run([*ssh, f"umask 077; cat > {stage}/inventory.py"], stdin=stream, check=True)
    command = "python3 - " + " ".join(shlex.quote(value) for value in args)
    script = subprocess.check_output(["git", "show", f"{commit}:scripts/ops/local_release_apply.py"], cwd=ROOT)
    print("==> 执行部署并核对健康状态", flush=True)
    subprocess.run([*ssh_command(), "-o", "BatchMode=yes", "-o", "ServerAliveInterval=15", SSH_TARGET, command],
                   input=script, check=True)
    history = f"/opt/heijin/releases/local-{version}-{commit[:12]}/release.json"
    try:
        release = json.loads(call([*ssh_command(), "-o", "BatchMode=yes", SSH_TARGET, "cat", history], capture=True))
    except (subprocess.CalledProcessError, json.JSONDecodeError) as exc:
        raise RuntimeError("部署命令已完成，但服务器发布记录无法读取；请先检查线上状态") from exc
    if release.get("version") != version or release.get("commit") != commit:
        raise RuntimeError("服务已更新，但服务器发布记录无法核对；请先检查线上状态")
    save_warm_baseline(commit)
    try:
        call([sys.executable, "scripts/ops/release/record_release_published.py", version, "--at", release["published_at"]])
    except (subprocess.CalledProcessError, KeyError) as exc:
        raise RuntimeError("服务已更新，但本地发布记录写入失败；请先检查线上状态") from exc
    cleanup = f"import shutil; shutil.rmtree({stage!r})"
    try:
        call([*ssh_command(), "-o", "BatchMode=yes", SSH_TARGET, "python3", "-c", shlex.quote(cleanup)])
    except subprocess.CalledProcessError:
        print(f"警告：发布已完成，临时目录未清理：{stage}", file=sys.stderr)
    print("本地发布记录已更新；请提交并同步版本记录。", flush=True)


def warm_baseline_file():
    """同一远端仓库与生产目标的各个检出共用已验证部署基准。"""
    cache = gate_cache_module()
    origin = git('remote', 'get-url', 'origin').strip()
    return cache.shared_directory() / 'production-baselines' / (cache.digest([origin, SSH_TARGET]) + '.json')


def save_warm_baseline(commit):
    if not re.fullmatch(r'[a-f0-9]{40}', commit):
        raise ValueError('生产提交无效')
    gate_cache_module().atomic_json(warm_baseline_file(), {'commit': commit})


def available_direct_addresses(preferred: str) -> list[str]:
    if not re.fullmatch(r"en[0-9]+", preferred):
        raise ValueError("直连网卡必须为物理以太网接口，例如 en0")
    interfaces = [preferred]
    try:
        output = subprocess.check_output(["networksetup", "-listallhardwareports"], text=True, stderr=subprocess.DEVNULL, timeout=10)
        interfaces.extend(re.findall(r"(?m)^Device:\s*(en[0-9]+)\s*$", output))
    except (OSError, subprocess.SubprocessError):
        pass
    addresses = []
    for interface in dict.fromkeys(interfaces):
        try:
            address = subprocess.check_output(["ipconfig", "getifaddr", interface], text=True, stderr=subprocess.DEVNULL, timeout=5).strip()
            ipaddress.IPv4Address(address)
            if address not in addresses:
                addresses.append(address)
        except (OSError, subprocess.SubprocessError, ValueError):
            continue
    return addresses


def select_production_route(route: str, interface: str) -> dict[str, str]:
    os.environ.pop("HEIJIN_RELEASE_SSH_BIND_IP", None)
    os.environ.pop("HEIJIN_RELEASE_USE_TUN", None)
    if route in ("tun", "auto"):
        try:
            verify_tun_route()
            os.environ["HEIJIN_RELEASE_USE_TUN"] = "1"
            state = remote_state()
            print("发布连接路径：TUN", flush=True)
            return state
        except (ValueError, RuntimeError, OSError, subprocess.SubprocessError):
            os.environ.pop("HEIJIN_RELEASE_USE_TUN", None)
            if route == "tun":
                raise
            print("TUN 预检失败，尝试直连", flush=True)
    if route == "direct":
        if not re.fullmatch(r"en[0-9]+", interface):
            raise ValueError("直连网卡必须为物理以太网接口，例如 en0")
        address = subprocess.check_output(["ipconfig", "getifaddr", interface], text=True, timeout=10).strip()
        ipaddress.IPv4Address(address)
        os.environ["HEIJIN_RELEASE_SSH_BIND_IP"] = address
        state = remote_state()
        print("发布连接路径：直连", flush=True)
        return state
    for address in available_direct_addresses(interface):
        os.environ["HEIJIN_RELEASE_SSH_BIND_IP"] = address
        try:
            state = remote_state()
            print("发布连接路径：直连", flush=True)
            return state
        except (ValueError, RuntimeError, OSError, subprocess.SubprocessError):
            continue
    os.environ.pop("HEIJIN_RELEASE_SSH_BIND_IP", None)
    raise RuntimeError("TUN 与可用物理网卡均无法完成生产预检")


def gate_preview(candidate: dict, production: dict) -> dict:
    """只对当前提交估时。脏工作区不声明任何阶段可复用。"""
    commit = candidate['source_commit']
    if candidate.get('production_in_source') != 'ancestor' or git('rev-parse', 'HEAD') != commit:
        return {'unavailable': '本地 HEAD 与候选不一致或线上基准未确认'}
    dirty = bool(git('status', '--porcelain', '--untracked-files=normal'))
    plan = release_test_plan(commit, production) if dirty else warm_test_plan(commit, production)
    reusable = []
    version = candidate.get('suggested_patch_version')
    static = (not dirty and GATE_PREVIEW['static_scope'](plan)
              and git('show', f'{commit}:VERSION') == production['version'])
    if static:
        version = production['version']
    warm_source = None
    if not dirty and version:
        module = gate_cache_module()
        directory = ROOT / '<RUN>'
        actual = git('show', f'{commit}:VERSION').strip()
        # 升版前按实际受测版本核对，只预估允许跨版继承的已完成预热。
        pending = actual == production['version'] and actual != version
        cache = module.GateCache(ROOT, commit, actual if pending else version, plan, gate_environment(module), directory)
        for title, cwd, args in gate_commands(plan, selection_dir=directory):
            proof = cache.lookup(title, cwd, args)
            if proof and (not pending or cache.warmed(proof)):
                reusable.append(title)
                warm_source = commit if pending else proof.get('warm_source', warm_source)
    result = GATE_PREVIEW['estimate'](ROOT, plan, required_gates(plan), reusable)
    result['candidate_version'] = version
    if plan.get('warm_previous'):
        result.update(warm_previous=plan['warm_previous']['commit'], warm_paths=plan['warm_paths'])
    if warm_source:
        result['warm_source'] = warm_source
    if static:
        result['static_inspect'] = 'scripts/ops/incremental_release.py static --inspect'
    result['cache_check'] = ('工作区有未提交修改，不计复用' if dirty else
                             '同版本静态候选，仅预估常规流程，静态产物和线上基准需单独核对' if static else
                             '已核对预热，限单次升版及更新说明，准备时重新校验' if warm_source else
                             '按建议版本核对阶段缓存，准备时重新校验' if version else '无建议版本，不计复用')
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("plan", "check", "prepare", "deploy"))
    parser.add_argument("--source-commit", help="plan 时指定本次提交；默认 HEAD，不要求工作区干净")
    parser.add_argument("bundle", nargs="?", type=Path, help="deploy 时指定 prepare 生成的目录")
    parser.add_argument("--ssh-route", choices=("auto", "tun", "direct"), default="auto", help="auto 先 TUN 后直连；tun 使用 TUN；direct 使用物理网卡直连")
    parser.add_argument("--ssh-interface", default="en0", help="direct 模式的物理网卡，默认 en0")
    parser.add_argument("--finder-baseline", help="已完成 P0 全量的线上找号增量来源提交，仅 prepare")
    parser.add_argument("--no-resume", action="store_true", help="强制重新执行检查，不复用阶段证据")
    parser.add_argument("--resume-report", type=Path, help="复用的完整发布报告")
    parser.add_argument("--resume-log", type=Path, help="报告对应的完整执行日志")
    parser.add_argument("--browser-resume-report", type=Path, help="上一轮浏览器续跑的报告")
    parser.add_argument("--browser-resume-log", type=Path, help="上一轮浏览器续跑的日志")
    parser.add_argument("--browser-resume-json", type=Path, help="上一轮 Playwright 结构化报告")
    args = parser.parse_args()
    if args.finder_baseline is not None and (
        args.action != 'prepare' or args.no_resume or args.resume_report or args.resume_log
        or args.browser_resume_report or args.browser_resume_log or args.browser_resume_json
    ):
        parser.error("找号补测仅用于 prepare，不与其他复用参数混用")
    if args.source_commit is not None and args.action != "plan":
        parser.error("--source-commit 仅用于 plan")
    if args.action == "plan" and (args.bundle is not None or args.no_resume or args.resume_report or args.resume_log
                                  or args.browser_resume_report or args.browser_resume_log or args.browser_resume_json):
        parser.error("plan 仅核对基准，不接收发布包或检查复用参数")
    preflight_started = time.perf_counter()
    production = select_production_route(args.ssh_route, args.ssh_interface)
    if args.action == "plan":
        remote = call(["git", "ls-remote", "--exit-code", "origin", "refs/heads/dev"], capture=True).split()[0]
        plan = candidate_preflight_module().inspect_candidate(ROOT, args.source_commit or "HEAD", remote, production)
        if "increments" in production:
            plan["increments"] = RECONCILE(ROOT, production["increments"], args.source_commit or "HEAD")
        plan['gate_preview'] = gate_preview(plan, production)
        plan["preflight_seconds"] = round(time.perf_counter() - preflight_started, 3)
        print(json.dumps(plan, ensure_ascii=False, indent=2), flush=True)
        print("仅完成只读基准核对；未创建隔离目录、测试、构建、推送或部署。", flush=True)
        return 0
    if "increments" in production:
        result = RECONCILE(ROOT, production["increments"], stage=args.action == "prepare")
        if result["missing"]:
            raise ValueError("候选缺少增量，请先执行 prepare：" + str(result["missing"]))
        print("增量源码核对通过", result["included"], flush=True)
    if args.action == "deploy":
        if args.no_resume or args.resume_report or args.resume_log or args.browser_resume_report or args.browser_resume_log or args.browser_resume_json:
            raise ValueError("部署时不能替换复用证据")
        if args.bundle is None:
            raise ValueError("deploy 需要指定本地发布包目录")
        manifest = validate_bundle(args.bundle.resolve())
        deploy_package(args.bundle.resolve(), manifest, production)
        return 0
    if args.bundle is not None:
        raise ValueError("仅 deploy 可以指定发布包")
    commit, version = candidate_state(production)
    print(f"线上版本: {production['version']}；候选版本: {version}；提交: {commit}", flush=True)
    if args.action == "check":
        print("候选版本与提交检查通过；尚未运行完整门禁，也未部署。")
        return 0
    form_digest = audit_production_form_cleanup(production["revision"]) if crosses_form_cleanup(production["revision"]) else None
    validate_form_review(production["revision"], form_digest)
    if args.finder_baseline is not None:
        plan = finder_test_plan(args.finder_baseline, commit, version, production)
        print(f"已核验全量基准 {args.finder_baseline}，找号补测 {len(plan['backend_paths'])} 个文件", flush=True)
    elif args.no_resume or args.resume_report:
        plan = release_test_plan(commit, production)
    else:
        plan = warm_test_plan(commit, production)
    if args.no_resume:
        plan['fresh_checks'] = True
    if args.no_resume and (args.resume_report or args.resume_log):
        raise ValueError('强制重跑不能同时指定复用证据')
    if args.resume_report or args.resume_log:
        if not args.resume_report or not args.resume_log or plan['mode'] != 'full':
            raise ValueError("复用需要完整报告、日志和全量发布计划")
        plan['resume'] = resume_evidence(args.resume_report, args.resume_log, commit, version, production)
    elif plan['mode'] in {'full', 'incremental'} and not plan.get('warm_previous') and not args.no_resume:
        evidence = find_resume_evidence(commit, version, production)
        if evidence is not None:
            plan['mode'] = 'full'
            plan['resume'] = evidence
            print(f"复用本机已通过门禁：{evidence['report']}", flush=True)
    browser_inputs = (args.browser_resume_report, args.browser_resume_log, args.browser_resume_json)
    if any(browser_inputs):
        if not all(browser_inputs) or not args.resume_report or 'resume' not in plan:
            raise ValueError('浏览器续跑需要原始报告及完整的浏览器证据')
        browser_report = args.browser_resume_report
        browser_text = browser_report.read_text(encoding='utf-8')
        matches = re.findall(r'^\| 候选提交 \| `([0-9a-f]{40})` \|$', browser_text, re.M)
        if len(matches) != 1:
            raise ValueError('浏览器报告缺少候选提交')
        original = resume_evidence(args.resume_report, args.resume_log, matches[0], version, production)
        browser = browser_resume_evidence(*browser_inputs, commit, version, production, original)
        plan['resume']['browser'] = browser
        plan['resume']['e2e_paths'] = browser['e2e_paths']
    versions = release_versions(commit, version, production)
    with candidate_lock(commit):
        gates, schema_digest = run_gates(commit, version, plan, versions, production["version"], production)
    if remote_state() != production:
        raise RuntimeError("线上状态在检查期间发生变化，已中止")
    if candidate_state(production) != (commit, version):
        raise RuntimeError("候选提交发生变化，已中止")
    output = build_package(commit, version, production, gates, schema_digest, form_digest, plan, versions)
    print(f"\n本地 CI 完成，待审核发布包：{output}\n尚未部署生产。")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, RuntimeError, subprocess.CalledProcessError, OSError) as exc:
        print(f"本地发布准备中止：{exc}", file=sys.stderr)
        raise SystemExit(1)
