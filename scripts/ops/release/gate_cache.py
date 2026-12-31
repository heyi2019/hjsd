"""逐阶段校验候选或已核实的工具专项输入；构建和生产演练不缓存。"""
from __future__ import annotations

from datetime import datetime, timedelta
from functools import lru_cache
import csv
import io
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import sys
import subprocess
import tempfile
import time

STATIC_SCRIPT = Path(__file__).resolve().parents[3] / "backend/scripts/checks/static_gates.py"
STATIC_TITLES = tuple(runpy.run_path(str(STATIC_SCRIPT))["STATIC_GATES"])

SCHEMA = 2
WEB_LAYERS = {f"前端分层 {name}": name for name in ("fast", "quick", "react", "react-deep")}
CACHEABLE = frozenset({
    *WEB_LAYERS, *STATIC_TITLES, '迁移基线', '后端全量', '后端选测', '后端单元测试',
    '前端类型检查', '前端全量', '前端选测', '前端单元测试', '浏览器 E2E',
})
EXECUTION_FIELDS = {'resume', 'stage_cache', 'fresh_checks'}
TOOL_CHANNELS = frozenset({
    'CODEX_MCP_PARENT_PID', 'CODEX_MCP_PARENT_BINDING', 'CODEX_APP_TOOLS_PIPE_PATH',
    'BROWSER_USE_ACCESS_EXECUTOR_ID', 'BROWSER_USE_ACCESS_PIPE_PATH',
})
INVOCATION_LABELS = TOOL_CHANNELS | frozenset({'CODEX_TOOL_CALL_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID'})


# 提交隔离目录和调用方暂存标记不传给测试。TMPDIR、工具配置、权限及未知设置保留。
SCRATCH_LABELS = frozenset({'D', 'SCRATCH_DIR', 'STAGING_INDEX', 'COMMIT_TMPDIR'})


def execution_environment(environment: dict) -> dict:
    """执行和指纹使用同一份环境，避免隐藏仍能改变测试行为的变量。"""
    child = {key: value for key, value in environment.items()
             if key not in INVOCATION_LABELS and key not in SCRATCH_LABELS
             and not key.startswith(('HEIJIN_SCRATCH_', 'CODEX_SCRATCH_'))}
    # 本地无沙箱启动器有时额外注入默认标签。仅从实际子进程移除此精确值，
    # 不改父进程、受限配置、网络或身份变量，仍以完整子进程环境计算指纹。
    if child.get('CODEX_PERMISSION_PROFILE') == ':danger-full-access':
        child.pop('CODEX_PERMISSION_PROFILE')
    return child


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def file_digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def shared_directory() -> Path:
    configured = os.environ.get('HEIJIN_RELEASE_GATE_CACHE_DIR')
    user = getattr(os, 'getuid', lambda: 0)()
    return (Path(configured) if configured else Path(tempfile.gettempdir()) / f'heijin-release-gate-cache-{user}').resolve()


def atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f'.{path.name}-{secrets.token_hex(4)}.tmp')
    try:
        temporary.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True) + '\n')
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def scope_digest(plan: dict | None) -> str:
    return digest({key: value for key, value in (plan or {}).items() if key not in EXECUTION_FIELDS})


def command_descriptor(root: Path, run_dir: Path, cwd: Path, args: list[str]) -> dict:
    def normalize(value):
        return str(value).replace(str(run_dir), '<RUN>').replace(str(root), '<ROOT>')
    return {'cwd': normalize(cwd), 'args': [normalize(arg) for arg in args]}


def environment_digests(root: Path, environment: dict, *, diagnostics=None, backend_calendar=None) -> tuple[str, str | None]:
    ignored = {'BASELINE_DB', '_', 'SHLVL', 'PWD', 'OLDPWD', 'TERM_SESSION_ID', 'HEIJIN_RELEASE_GATE_CACHE_DIR'}
    def local_path(value):
        # 仅归一化本次 checkout 的路径；外部工具和其他环境变量保持原值。
        return value.replace(str(root) + os.sep, '<ROOT>' + os.sep)
    path_keys = {'PATH', 'VIRTUAL_ENV', 'PYTHON', 'NODE_PATH'}
    env = {key: local_path(value) if key in path_keys else value
           for key, value in execution_environment(environment).items() if key not in ignored}
    dependencies = {}
    for name in ('.env', 'backend/.env', '.env.test', 'node_modules/.package-lock.json'):
        path = root / name
        dependencies[name] = file_digest(path) if path.is_file() else None
    for folder in [root / 'dependencies/python313-runtime', *(root/'backend/.venv/lib').glob('python*/site-packages')]:
        if folder.is_dir():
            dependencies[str(folder.relative_to(root))] = [(str(p.relative_to(folder)), file_digest(p)) for p in sorted(folder.glob('*.dist-info/METADATA'))]
    executables = {}
    for name in [sys.executable, shutil.which('node'), str(root/'backend/.venv/bin/python3')]:
        if name and Path(name).exists():
            stat = Path(name).stat()
            executables[local_path(name)] = [stat.st_size, stat.st_mtime_ns]
    today = datetime.now().astimezone().date()
    inputs = {'env': env, 'dependencies': dependencies, 'executables': executables,
              'python': sys.version, 'platform': sys.platform, 'cpu_count': os.cpu_count(),
              'day': today.isoformat(), 'timezone': time.tzname}
    if diagnostics is not None:
        # 只存分组摘要，诊断索引不参与通过判定，不记录变量值或密钥。
        labels = {'env': '进程环境', 'dependencies': '依赖文件', 'executables': '解释器',
                  'python': 'Python 版本', 'platform': '系统', 'cpu_count': 'CPU 数量',
                  'day': '日期', 'timezone': '时区'}
        diagnostics.update({labels[key]: digest(value) for key, value in inputs.items()})
        for label, fields in (('环境变量', env), ('依赖', dependencies), ('解释器', executables)):
            diagnostics.update({f'{label} {name}': digest(value) for name, value in fields.items()})
    stable = digest(inputs)
    # 用相同依赖快照和当前工具通道核对旧记录，不从历史记录反推或替换配置。
    channels = {key: os.environ[key] for key in TOOL_CHANNELS if key in os.environ}
    channels.update({key: environment[key] for key in TOOL_CHANNELS if key in environment})
    legacy = dict(inputs, env={**env, **channels}) if channels else None
    if backend_calendar is not None:
        # 后端及 Web 逐项凭据共用。用本机相同环境重算旧键，绝不从缓存读取并信任环境。
        # 只提供给登记过的离线发布契约。其他测试和整阶段签名保留实际执行环境。
        scheduling = {'GOMAXPROCS', 'RAYON_NUM_THREADS', 'VITEST_MAX_WORKERS',
                      'HEIJIN_E2E_CONCURRENCY', 'HEIJIN_RELEASE_PARALLEL'}
        offline = dict(inputs, env={k: v for k, v in env.items() if k not in scheduling})
        backend_calendar['offline'] = {'day': digest(offline),
                                       'neutral': digest({k: v for k, v in offline.items() if k != 'day'})}
        backend_calendar['neutral'] = digest({k: v for k, v in inputs.items() if k != 'day'})
        backend_calendar['previous'] = [
            digest(dict(snapshot, day=(today - timedelta(days=n)).isoformat()))
            for n in range(1, 8) for snapshot in (inputs, legacy) if snapshot is not None
        ]
    return stable, digest(legacy) if legacy else None


def environment_digest(root: Path, environment: dict) -> str:
    return environment_digests(root, environment)[0]


# 工具专项仍按实际选测路径分别绑定。
_STAGE_EXCLUDES = {
    '后端选测': (),
    '前端类型检查': ('tests/backend/', 'tests/e2e/'),
    '前端选测': ('tests/backend/unit/system/release/',),
    '浏览器 E2E': ('tests/backend/unit/', 'tests/frontend/unit/'),
}


# 全量阶段只排除已核实无关的内容。保留文件名和模式，新增、删除、改名仍重验。
_BACKEND = frozenset((*STATIC_TITLES, '迁移基线', '后端全量'))
_RUNNERS = {
    'frontend/scripts/testing/test-full-sharded.mjs',
    'frontend/scripts/testing/test-full-sharded-scheduling.mjs',
    'frontend/scripts/testing/test-full-sharded-scheduling.d.mts',
}
_PANEL_TEST = 'tests/backend/unit/settings/lists/test_list_scope_ui_parity.py'


def independent_ui(path: str) -> bool:
    if not path.startswith(('frontend/src/shared/ui/', 'frontend/H5/shared/ui/')):
        return False
    return path.endswith(('.tsx', '.css')) and not re.search(
        r'auth|login|permission|role|security|user|team|money|password|token', path, re.I)


@lru_cache(maxsize=8)
def full_inputs(root: Path, commit: str, legacy=False, *, file_tests=()) -> dict[str, str]:
    """只缓存不可变 Git 对象的计算结果，不缓存通过状态、环境或报告校验。"""
    if not (root / '.git').exists():
        return {}

    def read(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=30, stderr=subprocess.DEVNULL)

    try:
        rows = read('ls-tree', '-rz', commit).split(b'\0')
        files = {}
        for row in rows:
            if row:
                meta, path = row.split(b'\t', 1)
                files[path.decode()] = meta
        if not files:
            return {}
        # 服务器的列表列一致性测试会读取桌面面板，标签、导入模板等也属于跨端契约。
        panels = read('show', f'{commit}:{_PANEL_TEST}').decode() if _PANEL_TEST in files else None
        server, browser, web, types = (hashlib.sha256() for _ in range(4))
        # 文件续跑逐个核对测试内容，共同输入仍保留路径、权限与跨端契约。
        per_file = frozenset(file_tests)
        for path, meta in files.items():
            name = path.encode() + b'\0'
            complete = name + meta + b'\0'
            if not meta.startswith(b'100644 blob '):
                for stage in (server, browser, web, types):
                    stage.update(complete)
                continue
            runner = path in _RUNNERS
            unit = path.startswith('tests/frontend/unit/') and path.endswith(('.test.ts', '.test.tsx'))
            view = path.startswith(('frontend/src/', 'frontend/H5/')) and path.endswith(('.tsx', '.css'))
            # 旧批次仅按当时的输入规则验原始记录，后续差异始终按当前规则检查。
            isolated = (not path.startswith(('frontend/src/shared/', 'frontend/src/settings/imports/'))
                        if legacy else independent_ui(path) or not path.startswith((
                            'frontend/src/shared/', 'frontend/H5/shared/', 'frontend/src/settings/imports/')))
            independent = (view and panels and "PANEL_SOURCES" in panels and path.removeprefix('frontend/src/') not in panels
                           and isolated)
            if path == 'docs/testing/测试用例库.csv':
                # 后端记录器依赖后端编号，不能忽略后端行或列结构。
                data = io.StringIO(read('show', f'{commit}:{path}').decode('utf-8-sig'), newline='')
                table = csv.reader(data, strict=True)
                header = next(table)
                index = header.index('自动化测试文件及函数')
                records = [row for row in table if not row[index].startswith('tests/frontend/')]
                server.update(name + digest([header, records]).encode())
            else:
                server.update(name if path in per_file or runner or unit or independent or path == 'docs/testing/测试用例库.md' else complete)
            generated = path in {'docs/testing/测试用例库.md', 'docs/testing/测试用例库.csv'}
            browser.update(name if generated or runner or unit or path.startswith('tests/backend/unit/') else complete)
            web.update(name if path.startswith('tests/backend/unit/') else complete)
            types.update(name if generated or (runner and path.endswith(".mjs")) or
                         path.startswith(('tests/backend/', 'tests/e2e/')) else complete)
        return {**dict.fromkeys(_BACKEND, server.hexdigest()), '前端全量': web.hexdigest(),
                '前端类型检查': types.hexdigest(), '浏览器 E2E': browser.hexdigest()}
    except (OSError, subprocess.SubprocessError, UnicodeError, ValueError, IndexError, StopIteration, csv.Error):
        return {}  # 输入不明时仅允许原候选原计划命中。


def stage_inputs(root: Path, commit: str, plan: dict | None, title: str, *, legacy=False) -> str | None:
    if (plan and plan.get('mode') in {'full', 'incremental'} and plan.get('severity') == 'P0'
            and re.fullmatch('[0-9a-f]{40}', plan.get('base') or '')
            and re.fullmatch('[0-9a-f]{40}', commit) and title in CACHEABLE):
        tree = full_inputs(root, commit, legacy).get(title)
        if tree:
            scope = {k: v for k, v in plan.items() if k not in EXECUTION_FIELDS | {'paths', 'reason'}}
            scope['mode'] = 'full'  # 核验同一完整清单，调度方式不改变阶段输入。
            return digest({'full_tree': tree, 'scope': scope, 'stage': title})
        return None
    if (not plan or plan.get('tooling_only') is not True or plan.get('mode') != 'selected'
            or plan.get('severity') != 'P2' or title not in _STAGE_EXCLUDES
            or not re.fullmatch('[0-9a-f]{40}', plan.get('base') or '')
            or not re.fullmatch('[0-9a-f]{40}', commit)):
        return None
    try:
        tree = subprocess.check_output(['git', 'ls-tree', '-rz', commit], cwd=root, timeout=30,
                                       stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError('无法核实阶段依赖树') from exc
    if not tree:
        raise ValueError('阶段依赖树为空')
    exclude = tuple(p.encode() for p in _STAGE_EXCLUDES[title])
    files = [row for row in tree.split(b'\0') if row and not row.split(b'\t', 1)[1].startswith(exclude)]
    scope = {k: v for k, v in plan.items()
             if k not in EXECUTION_FIELDS | {'paths', 'backend_paths', 'frontend_paths', 'e2e_paths', 'e2e_cases', 'e2e_mode'}}
    fields = {'后端选测': ('backend_paths',), '前端选测': ('frontend_paths',),
              '浏览器 E2E': ('e2e_paths', 'e2e_cases', 'e2e_mode')}
    scope.update({k: plan.get(k) for k in fields.get(title, ())})
    return digest({'scope': scope, 'tree': hashlib.sha256(b'\0'.join(files)).hexdigest()})


def evidence_key(context, title, command, inputs):
    binding = context if inputs is None else {
        'schema': SCHEMA, 'version': context['version'], 'environment': context['environment'], 'inputs': inputs,
    }
    return digest({'context': binding, 'stage': title, 'command': command})


VERSION_FILES = {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION'}
RELEASE_FILES = VERSION_FILES | {'docs/版本管理.md'}


def warm_receipt(commit):
    return shared_directory() / 'warm-release' / f'{commit}.json'


@lru_cache(maxsize=32)
def version_parent(root, commit, version):
    """只接受一次普通升版提交。校验 Git 对象，不依赖工作区或提交说明。"""
    if not re.fullmatch('[0-9a-f]{40}', commit) or not (root / '.git').exists():
        return None

    def read(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=30, stderr=subprocess.DEVNULL).decode()

    try:
        parents = read('show', '-s', '--format=%P', commit).split()
        if len(parents) != 1:
            return None
        parent = parents[0]
        paths = set(read('diff', '--name-only', '-z', '--no-renames', parent, commit).rstrip('\0').split('\0'))
        if 'VERSION' not in paths or not paths <= RELEASE_FILES:
            return None
        for path in paths:
            if not read('ls-tree', commit, '--', path).startswith('100644 blob '):
                return None
            value = read('show', f'{commit}:{path}')
            if path in VERSION_FILES:
                if not re.fullmatch(r'\d+\.\d+\.\d+\n?', value):
                    return None
                if path == 'VERSION' and value.strip() != version:
                    return None
            else:
                old = read('show', f'{parent}:{path}')
                header, marker, history = old.partition('## 版本发布记录\n')
                prefix = header + marker
                if not marker or not value.startswith(prefix) or not value.endswith(history):
                    return None
                addition = value[len(prefix):len(value) - len(history)].strip()
                if not addition.startswith(f'### V{version}\n') or addition.count('### V') != 1:
                    return None
        previous = read('show', f'{parent}:VERSION').strip()
        if tuple(map(int, version.split('.'))) > tuple(map(int, previous.split('.'))):
            return parent, previous
    except (ValueError, OSError, subprocess.SubprocessError):
        pass
    return None


def warm_scope(plan):
    scope = {k: v for k, v in plan.items() if k not in EXECUTION_FIELDS}
    if scope.get('mode') == 'incremental':
        scope['mode'] = 'full'
    scope['paths'] = [p for p in scope['paths'] if p not in RELEASE_FILES]
    return scope


def warm_stage(root, commit, version, plan, title):
    parent = version_parent(root, commit, version)
    if not parent or not plan or plan.get('fresh_checks') or plan.get('resume'):
        raise ValueError('候选不满足升版复用条件')
    source, previous = parent
    receipt = json.loads(warm_receipt(source).read_text())
    original = receipt['plan']
    if (not isinstance(original, dict) or not original.get('base') or warm_scope(original) != warm_scope(plan)
            or receipt['commit'] != source or receipt['version'] != previous):
        raise ValueError('预热基准或选测范围变化')
    return source, previous, original, receipt['stages'][title]


def backend_reference(root, source, base, version, environment, commands):
    """只接受原始全量后端通过记录，允许同批前端未通过，禁止把后端专项升级成业务基准。"""
    plan = {'mode': 'full', 'severity': 'P0', 'base': base}
    directory = root / '<RUN>'
    title, cwd, args = next(c for c in commands(plan, selection_dir=directory) if c[0] == '后端全量')
    command = command_descriptor(root, directory, cwd, args)
    stable, old = environment_digests(root, environment)
    for fingerprint, legacy in ((stable, False), (stable, True), (old, False)):
        if fingerprint is None:
            continue
        context = {'version': version, 'environment': fingerprint}
        inputs = stage_inputs(root, source, plan, title, legacy=legacy)
        if not inputs:
            return None
        key = evidence_key(context, title, command, inputs)
        file = shared_directory() / 'entries' / f'{key}.json'
        if not file.is_file():
            if (shared_directory() / 'generations' / f'{key}.json').exists():
                return None
            continue
        proof = json.loads(file.read_text())
        if (proof['key'] != key or proof['context']['commit'] != source or 'warm_source' in proof
                or proof['command'] != command or proof['context']['environment'] != context['environment']):
            return None
        validate_evidence(proof, root, source, version, plan, legacy=legacy)
        return {'commit': source, 'digest': digest(proof), 'backend_only': True}
    return None


FULL_WEB = {'前端全量': ['npm', 'run', 'test:full:all'], '浏览器 E2E': ['npm', 'run', 'test:e2e:parallel']}


def suite_plan_file(source, title):
    return shared_directory() / 'suite-plans' / (digest([source, title]) + '.json')


def suite_digest(root, source, base, version, environment, commands, title):
    """索引仅用于定位原计划。完整命令、源提交、环境、报告和作废状态均重新验证。"""
    plan = {'mode': 'full', 'severity': 'P0', 'base': base}
    directory = root / '<RUN>'
    entry = next(c for c in commands(plan, selection_dir=directory) if c[0] == title)
    index = suite_plan_file(source, title)
    if index.exists():
        plan = json.loads(index.read_text())
        if plan.get('base') != base or entry not in commands(plan, selection_dir=directory):
            return None
    cache = GateCache(root, source, version, plan, environment, directory)
    proof = cache.lookup(*entry)
    if proof and proof['context']['commit'] == source and 'warm_source' not in proof:
        return digest(proof)
    return None


def verified_history(root, source, base, version, environment, commands, diff_paths, browser_sources=None):
    """逐段核对 Git 祖先、变更清单和原始测试证据，拒绝缺失、过期及已作废的批次。"""
    directory = root / '<RUN>'
    seen = set()
    link = None
    expected = None
    while True:
        if source in seen or not re.fullmatch('[0-9a-f]{40}', source):
            raise ValueError('预热来源无效')
        seen.add(source)
        receipt = json.loads(warm_receipt(source).read_text())
        current = {'commit': source, 'digest': digest(receipt)}
        if expected is not None and current != expected:
            raise ValueError('预热链已变化')
        link = link or current
        plan = receipt['plan']
        if (receipt['commit'] != source or receipt['version'] != version or plan['base'] != base
                or not plan['paths'] or plan['paths'] != diff_paths(base, source)):
            raise ValueError('线上基准或完整差异不符')
        cache = GateCache(root, source, version, plan, environment, directory)
        required = {title: (cwd, args) for title, cwd, args in commands(plan, selection_dir=directory)
                    if title in CACHEABLE}
        if not required or set(required) != set(receipt['stages']):
            raise ValueError('预热阶段不完整')
        for title, (cwd, args) in required.items():
            proof = cache.lookup(title, cwd, args)
            if not proof or receipt['stages'][title] != {'key': proof['key'], 'digest': digest(proof)}:
                raise ValueError('预热阶段证据已失效')
        if browser_sources is not None and required.get('浏览器 E2E', (None, None))[1] == ['npm', 'run', 'test:e2e:parallel']:
            browser_sources.add(source)
        expected = plan.get('warm_previous')
        if expected is None:
            return link
        previous = expected['commit']
        if (not re.fullmatch('[0-9a-f]{40}', previous) or not plan['warm_paths']
                or diff_paths(previous, source) != plan['warm_paths']):
            raise ValueError('增量变更清单不完整')
        if expected.get('backend_only') or expected.get('web_only'):
            if expected.get('web_only'):
                if '后端全量' not in required or not (expected.get('frontend_digest') or expected.get('browser_digest')):
                    raise ValueError('缺少独立阶段证据')
                reference = {'commit': previous, 'web_only': True}
            else:
                reference = backend_reference(root, previous, base, version, environment, commands)
            for field, title in [('frontend_digest', '前端全量'), ('browser_digest', '浏览器 E2E')]:
                if reference and field in expected:
                    prefix = field.removesuffix('_digest')
                    position = prefix + '_commit'
                    origin = expected.get(position, previous)
                    if position in expected:
                        paths = prefix + '_changes'
                        if (not re.fullmatch('[0-9a-f]{40}', origin) or not diff_paths(base, origin)
                                or not expected.get(paths) or diff_paths(origin, source) != expected[paths]):
                            raise ValueError(f'{title} 祖先或累计差异不符')
                        reference.update({position: origin, paths: expected[paths]})
                    reference[field] = suite_digest(root, origin, base, version, environment, commands, title)
                    if not reference[field]:
                        raise ValueError(f'{title} 测试来源失效')
            if browser_sources is not None and expected.get('browser_digest'):
                browser_sources.add(expected.get('browser_commit', previous))
            if expected.get('web_only'):
                reference['digest'] = digest(reference)
            if expected != reference:
                raise ValueError('独立阶段测试来源失效')
            return link
        source = previous


def validate_evidence(proof: dict, root: Path, commit: str, version: str, plan: dict | None, *, legacy=False) -> None:
    try:
        context, title = proof['context'], proof['stage']
        if not isinstance(context, dict):
            raise ValueError('阶段缓存上下文格式无效')
        if 'warm_source' in proof:
            target_key = evidence_key(dict(context, commit=commit, version=version, plan=scope_digest(plan)),
                                      title, proof['command'], stage_inputs(root, commit, plan, title))
            commit, version, plan, ref = warm_stage(root, commit, version, plan, title)
            if (proof['warm_source'] != commit or ref['key'] != proof['key']
                    or ref['digest'] != digest({k: v for k, v in proof.items() if k != 'warm_source'})
                    or (shared_directory() / 'generations' / f'{target_key}.json').exists()):
                raise ValueError('升版来源变化或候选已执行独立检查')
        inputs = stage_inputs(root, commit, plan, title, legacy=legacy)
        if (proof['schema'] != SCHEMA or context.get('schema') != SCHEMA or title not in CACHEABLE
                or context['version'] != version or proof.get('inputs') != inputs
                or (inputs is None and (context['commit'] != commit or context['plan'] != scope_digest(plan)))
                or proof['key'] != evidence_key(context, title, proof['command'], inputs)):
            raise ValueError('阶段证据与候选或范围不一致')
        # 原报告始终保留实际受测提交或临时树，不能改写为后来的候选。
        commit = context['commit']
        report, log = Path(proof['report']), Path(proof['log'])
        reports = (root/'outputs/local-release/reports').resolve()
        snapshot = shared_directory() / 'reports'
        if any(not p.resolve().is_relative_to(reports) for p in (report, log)):
            if (report.resolve() != snapshot / proof['report_sha256'] / 'release-test-report.md'
                    or log.resolve() != snapshot / proof['log_sha256'] / 'gate.log'):
                raise ValueError('阶段证据不在发布报告或完整缓存快照目录')
        source_report = Path(proof.get('source_report', str(report)))
        source_log = Path(proof.get('source_log', str(log)))
        if source_report != report or source_log != log:
            origin = Path(proof['origin_root']) / 'outputs/local-release/reports'
            if any(not p.is_absolute() or not p.is_relative_to(origin) for p in (source_report, source_log)):
                raise ValueError('原始证据归属无效')
            # 原目录尚在时仍检查原件；目录已清理时依靠完整快照核验。
            if source_report.exists() or source_log.exists():
                if (file_digest(source_report) != proof['report_sha256']
                        or file_digest(source_log) != proof['log_sha256']):
                    raise ValueError('原始阶段证据内容变化')
        state = json.loads((shared_directory() / 'generations' / f"{proof['key']}.json").read_text())
        generation = proof.get('generation')
        if (not isinstance(generation, str) or not re.fullmatch(r'[0-9a-f]{32}', generation)
                or not isinstance(state, dict) or state.get('generation') != generation
                or (inputs is not None and state.get('source') != digest(context))):
            raise ValueError('成功证据已被更新的检查作废')
        if file_digest(report) != proof['report_sha256'] or file_digest(log) != proof['log_sha256']:
            raise ValueError('阶段证据内容变化')
        text, output = report.read_text(), log.read_text()
        for row in (f'| ERP 版本 | `{version}` |', f'| 候选提交 | `{commit}` |',
                    f'| 阶段缓存计划 SHA256 | `{context["plan"]}` |', f'| {title} | 通过 |'):
            if text.splitlines().count(row) != 1:
                raise ValueError('阶段证据缺少唯一的通过记录')
        if title in WEB_LAYERS and title not in passed_layers(output):
            raise ValueError('缺少完整的前端分层计数')
        label = '日常专项报告' if inputs and text.startswith('# 日常专项检查（非发布包）') else '全量测试报告'
        if (f'候选版本: {version}；提交: {commit}' not in output or f'==> {title}' not in output
                or f'{label}：{source_report}' not in output):
            raise ValueError('阶段日志与报告不是同一批次')
    except (KeyError, TypeError, OSError, UnicodeError) as exc:
        raise ValueError('阶段证据缺失或无效') from exc


def passed_layers(output: str) -> set[str]:
    """只有运行器确认进程成功且文件、用例完整通过时才会生成这一行。"""
    return {title for title in WEB_LAYERS if len(re.findall(
        rf'^==> {re.escape(title)} files=[1-9]\d* tests=[1-9]\d*$', output, re.M)) == 1}


class GateCache:
    def __init__(self, root: Path, commit: str, version: str, plan: dict | None, environment: dict, run_dir: Path):
        self.root, self.run_dir, self.plan = root, run_dir, plan
        self.environment_groups = {}
        self.backend_calendar = {}
        stable, self.legacy_environment = environment_digests(
            root, environment, diagnostics=self.environment_groups, backend_calendar=self.backend_calendar)
        self.context = {'schema': SCHEMA, 'commit': commit, 'version': version,
                        'plan': scope_digest(plan), 'environment': stable}
        self.directory = shared_directory() / 'entries'
        self.attempts = {}
        self.last_miss = None

    def key(self, title, cwd, args):
        command = command_descriptor(self.root, self.run_dir, cwd, args)
        inputs = stage_inputs(self.root, self.context['commit'], self.plan, title)
        return evidence_key(self.context, title, command, inputs), command

    def invalidate(self, title, cwd, args):
        if title in CACHEABLE:
            key, command = self.key(title, cwd, args)
            generation = secrets.token_hex(16)
            self.attempts[key] = generation
            try:
                atomic_json(shared_directory() / 'generations' / f'{key}.json', {'generation': generation, 'source': digest(self.context)})
                (self.directory/f'{key}.json').unlink(missing_ok=True)
            except OSError as exc:
                raise RuntimeError('无法持久化检查失效状态，请检查阶段缓存目录权限') from exc
            try:
                atomic_json(self.directory.parent / 'last-stage' / f'{digest(title)}.json',
                            {'context': self.context, 'command': command, 'groups': self.environment_groups, 'diagnostic_schema': 2})
            except OSError:
                pass  # 诊断索引不参与成功证据判定。

    def missing_reason(self, title, command):
        try:
            previous = json.loads((self.directory.parent / 'last-stage' / f'{digest(title)}.json').read_text())
            labels = {'commit': '候选提交变化', 'version': '版本变化',
                      'plan': '选测范围或线上基准变化', 'environment': '依赖、环境或日期变化'}
            changed = [label for key, label in labels.items() if previous['context'][key] != self.context[key]]
            groups = previous.get('groups')
            if isinstance(groups, dict) and labels['environment'] in changed:
                changed.extend(name + '变化' for name in sorted(groups.keys() | self.environment_groups.keys())
                               if groups.get(name) != self.environment_groups.get(name)
                               and (name in groups and name in self.environment_groups
                                    or previous.get('diagnostic_schema') == 2))
            if previous['command'] != command:
                changed.append('阶段命令变化')
            return '；'.join(changed) or '旧结果已作废或通过证据缺失'
        except (ValueError, OSError, TypeError, KeyError):
            return '无匹配通过记录（首次执行或缓存已清理）'

    def warmed(self, proof):
        try:
            receipt = json.loads(warm_receipt(self.context['commit']).read_text())
            return (receipt['commit'] == self.context['commit'] and receipt['version'] == self.context['version']
                    and scope_digest(receipt['plan']) == self.context['plan']
                    and receipt['stages'][proof['stage']]['digest'] == digest(proof))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return False

    def publish_warmup(self, commands):
        """完整预检通过后才登记原始证据，不能用部分成功的阶段拼出预热通过。"""
        stages = {}
        for title, cwd, args in commands:
            if title not in CACHEABLE:
                continue
            proof = self.lookup(title, cwd, args)
            if not proof or 'warm_source' in proof:
                return
            stages[title] = {'key': proof['key'], 'digest': digest(proof)}
        atomic_json(warm_receipt(self.context['commit']), {
            'commit': self.context['commit'], 'version': self.context['version'],
            'plan': {k: v for k, v in self.plan.items() if k not in EXECUTION_FIELDS},
            'stages': stages,
        })

    def lookup(self, title, cwd, args):
        self.last_miss = None
        if title not in CACHEABLE:
            self.last_miss = '该阶段必须每次执行'
            return None
        key, command = self.key(title, cwd, args)
        try:
            proof = json.loads((self.directory/f'{key}.json').read_text())
        except FileNotFoundError:
            try:
                source, _, _, ref = warm_stage(self.root, self.context['commit'], self.context['version'], self.plan, title)
                if not re.fullmatch('[0-9a-f]{64}', ref['key']):
                    raise ValueError('预热阶段键无效')
                key = ref['key']
                proof = json.loads((self.directory / f'{key}.json').read_text())
                proof['warm_source'] = source
            except (ValueError, OSError, TypeError, KeyError, AttributeError):
                self.last_miss = self.missing_reason(title, command)
                return None
        except (ValueError, OSError, TypeError):
            self.last_miss = '缓存索引损坏，重新执行检查'
            return None
        try:
            validate_evidence(proof, self.root, self.context['commit'], self.context['version'], self.plan)
            if (proof['context']['environment'] != self.context['environment']
                    or proof['command'] != command or proof['key'] != key):
                self.last_miss = '证据与当前候选、范围、环境或命令不一致'
                return None
            return proof
        except (ValueError, OSError, TypeError):
            self.last_miss = '证据不完整、内容变化或已被更新的检查作废'
            return None

    def record(self, title, cwd, args, report, log):
        if title not in CACHEABLE:
            return None
        key, command = self.key(title, cwd, args)
        if key not in self.attempts:
            self.invalidate(title, cwd, args)
        try:
            proof = {'schema': SCHEMA, 'context': self.context, 'stage': title, 'key': key, 'command': command,
                     'inputs': stage_inputs(self.root, self.context['commit'], self.plan, title),
                     'generation': self.attempts[key],
                     'report': str(report.resolve()), 'log': str(log.resolve()),
                     'report_sha256': file_digest(report), 'log_sha256': file_digest(log)}
            validate_evidence(proof, self.root, self.context['commit'], self.context['version'], self.plan)
        except (ValueError, OSError):
            return None
        try:
            generation_file = shared_directory() / 'generations' / f'{key}.json'
            generation = self.attempts[key]
            state = json.loads(generation_file.read_text())
            if not isinstance(state, dict) or state.get('generation') != generation:
                return None
            for source, checksum, name in ((report, proof['report_sha256'], 'release-test-report.md'),
                                            (log, proof['log_sha256'], 'gate.log')):
                target = shared_directory() / 'reports' / checksum / name
                target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                temporary = target.with_name('.' + secrets.token_hex(8) + '.tmp')
                try:
                    shutil.copyfile(source, temporary)
                    os.replace(temporary, target)
                finally:
                    temporary.unlink(missing_ok=True)
            proof.update(origin_root=str(self.root.resolve()), source_report=str(report.resolve()),
                         source_log=str(log.resolve()), generation=generation,
                         report=str(shared_directory() / 'reports' / proof['report_sha256'] / 'release-test-report.md'),
                         log=str(shared_directory() / 'reports' / proof['log_sha256'] / 'gate.log'))
            validate_evidence(proof, self.root, self.context['commit'], self.context['version'], self.plan)
            atomic_json(self.directory/f'{key}.json', proof)
            if FULL_WEB.get(title) == args and self.plan and self.plan.get('base'):
                atomic_json(suite_plan_file(self.context['commit'], title),
                            {k: v for k, v in self.plan.items() if k not in EXECUTION_FIELDS})
        except (OSError, ValueError, TypeError):
            return None
        return proof
