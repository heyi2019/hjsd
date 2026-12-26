"""逐阶段校验候选或已核实的工具专项输入；构建和生产演练不缓存。"""
from __future__ import annotations

from datetime import datetime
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
CACHEABLE = frozenset({
    *STATIC_TITLES, '迁移基线', '后端全量', '后端选测', '后端单元测试',
    '前端类型检查', '前端全量', '前端选测', '前端单元测试', '浏览器 E2E',
})
EXECUTION_FIELDS = {'resume', 'stage_cache', 'fresh_checks'}
INVOCATION_LABELS = frozenset({'CODEX_TOOL_CALL_ID', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID'})


def execution_environment(environment: dict) -> dict:
    """调用关联标签不进入测试进程；权限、网络及未知变量继续保留。"""
    return {key: value for key, value in environment.items() if key not in INVOCATION_LABELS}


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


def environment_digest(root: Path, environment: dict) -> str:
    ignored = {'BASELINE_DB', '_', 'SHLVL', 'PWD', 'OLDPWD', 'TERM_SESSION_ID'} | INVOCATION_LABELS
    def local_path(value):
        # 仅归一化本次 checkout 的路径；外部工具和其他环境变量保持原值。
        return value.replace(str(root) + os.sep, '<ROOT>' + os.sep)
    path_keys = {'PATH', 'VIRTUAL_ENV', 'PYTHON', 'NODE_PATH'}
    env = {key: local_path(value) if key in path_keys else value
           for key, value in environment.items() if key not in ignored}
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
    return digest({'env': env, 'dependencies': dependencies, 'executables': executables,
                   'python': sys.version, 'platform': sys.platform, 'cpu_count': os.cpu_count(), 'day': datetime.now().astimezone().date().isoformat(), 'timezone': time.tzname})


# 仅对显式工具专项启用内容绑定。默认包含整棵树，按已核实的依赖排除无关测试。
_STAGE_EXCLUDES = {
    '后端选测': (),
    '前端类型检查': ('tests/backend/', 'tests/e2e/'),
    '前端选测': ('tests/backend/unit/system/release/',),
    '浏览器 E2E': ('tests/backend/unit/', 'tests/frontend/unit/'),
}


def stage_inputs(root: Path, commit: str, plan: dict | None, title: str) -> str | None:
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


def validate_evidence(proof: dict, root: Path, commit: str, version: str, plan: dict | None) -> None:
    try:
        context, title = proof['context'], proof['stage']
        if not isinstance(context, dict):
            raise ValueError('阶段缓存上下文格式无效')
        inputs = stage_inputs(root, commit, plan, title)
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
        label = '日常专项报告' if inputs and text.startswith('# 日常专项检查（非发布包）') else '全量测试报告'
        if (f'候选版本: {version}；提交: {commit}' not in output or f'==> {title}' not in output
                or f'{label}：{source_report}' not in output):
            raise ValueError('阶段日志与报告不是同一批次')
    except (KeyError, TypeError, OSError, UnicodeError) as exc:
        raise ValueError('阶段证据缺失或无效') from exc


class GateCache:
    def __init__(self, root: Path, commit: str, version: str, plan: dict | None, environment: dict, run_dir: Path):
        self.root, self.run_dir, self.plan = root, run_dir, plan
        self.context = {'schema': SCHEMA, 'commit': commit, 'version': version,
                        'plan': scope_digest(plan), 'environment': environment_digest(root, environment)}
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
                            {'context': self.context, 'command': command})
            except OSError:
                pass  # 诊断索引不参与成功证据判定。

    def missing_reason(self, title, command):
        try:
            previous = json.loads((self.directory.parent / 'last-stage' / f'{digest(title)}.json').read_text())
            labels = {'commit': '候选提交变化', 'version': '版本变化',
                      'plan': '选测范围或线上基准变化', 'environment': '依赖、环境或日期变化'}
            changed = [label for key, label in labels.items() if previous['context'][key] != self.context[key]]
            if previous['command'] != command:
                changed.append('阶段命令变化')
            return '；'.join(changed) or '旧结果已作废或通过证据缺失'
        except (ValueError, OSError, TypeError, KeyError):
            return '无匹配通过记录（首次执行或缓存已清理）'

    def lookup(self, title, cwd, args):
        self.last_miss = None
        if title not in CACHEABLE:
            self.last_miss = '该阶段必须每次执行'
            return None
        key, command = self.key(title, cwd, args)
        try:
            proof = json.loads((self.directory/f'{key}.json').read_text())
        except FileNotFoundError:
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
        except (OSError, ValueError, TypeError):
            return None
        return proof
