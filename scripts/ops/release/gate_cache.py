"""同一候选、范围及环境的逐阶段通过证据；构建和生产演练不缓存。"""
from __future__ import annotations

from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import secrets
import shutil
import sys
import time

SCHEMA = 1
CACHEABLE = frozenset({
    '后端静态检查', '导入分层', '共享层检查', '迁移基线', '后端全量', '后端选测', '后端单元测试',
    '前端类型检查', '前端全量', '前端选测', '前端单元测试', '浏览器 E2E',
})
EXECUTION_FIELDS = {'resume', 'stage_cache', 'fresh_checks'}


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def file_digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def scope_digest(plan: dict | None) -> str:
    return digest({key: value for key, value in (plan or {}).items() if key not in EXECUTION_FIELDS})


def command_descriptor(root: Path, run_dir: Path, cwd: Path, args: list[str]) -> dict:
    def normalize(value):
        return str(value).replace(str(run_dir), '<RUN>').replace(str(root), '<ROOT>')
    return {'cwd': normalize(cwd), 'args': [normalize(arg) for arg in args]}


def environment_digest(root: Path, environment: dict) -> str:
    ignored = {'BASELINE_DB', '_', 'SHLVL', 'PWD', 'OLDPWD', 'TERM_SESSION_ID'}
    env = {key: value for key, value in environment.items() if key not in ignored}
    dependencies = {}
    for name in ('.env', 'backend/.env', '.env.test', 'node_modules/.package-lock.json'):
        path = root / name
        dependencies[name] = file_digest(path) if path.is_file() else None
    for folder in [root / 'dependencies/python313-runtime', *(root/'backend/.venv/lib').glob('python*/site-packages')]:
        if folder.is_dir():
            dependencies[str(folder)] = [(str(p.relative_to(folder)), file_digest(p)) for p in sorted(folder.glob('*.dist-info/METADATA'))]
    executables = {}
    for name in [sys.executable, shutil.which('node'), str(root/'backend/.venv/bin/python3')]:
        if name and Path(name).exists():
            stat = Path(name).stat()
            executables[name] = [stat.st_size, stat.st_mtime_ns]
    return digest({'env': env, 'dependencies': dependencies, 'executables': executables,
                   'python': sys.version, 'platform': sys.platform, 'cpu_count': os.cpu_count(), 'day': datetime.now().astimezone().date().isoformat(), 'timezone': time.tzname})


def validate_evidence(proof: dict, root: Path, commit: str, version: str, plan: dict | None) -> None:
    try:
        context, title = proof['context'], proof['stage']
        if not isinstance(context, dict):
            raise ValueError('阶段缓存上下文格式无效')
        if (proof['schema'] != SCHEMA or context.get('schema') != SCHEMA or title not in CACHEABLE or context['commit'] != commit
                or context['version'] != version or context['plan'] != scope_digest(plan)
                or proof['key'] != digest({'context': context, 'stage': title, 'command': proof['command']})):
            raise ValueError('阶段证据与候选或范围不一致')
        report, log = Path(proof['report']), Path(proof['log'])
        reports = (root/'outputs/local-release/reports').resolve()
        if any(not p.resolve().is_relative_to(reports) for p in (report, log)):
            raise ValueError('阶段证据不在发布报告目录')
        if file_digest(report) != proof['report_sha256'] or file_digest(log) != proof['log_sha256']:
            raise ValueError('阶段证据内容变化')
        text, output = report.read_text(), log.read_text()
        for row in (f'| ERP 版本 | `{version}` |', f'| 候选提交 | `{commit}` |',
                    f'| 阶段缓存计划 SHA256 | `{context["plan"]}` |', f'| {title} | 通过 |'):
            if text.splitlines().count(row) != 1:
                raise ValueError('阶段证据缺少唯一的通过记录')
        if (f'候选版本: {version}；提交: {commit}' not in output or f'==> {title}' not in output
                or f'全量测试报告：{report}' not in output):
            raise ValueError('阶段日志与报告不是同一批次')
    except (KeyError, TypeError, OSError, UnicodeError) as exc:
        raise ValueError('阶段证据缺失或无效') from exc


class GateCache:
    def __init__(self, root: Path, commit: str, version: str, plan: dict | None, environment: dict, run_dir: Path):
        self.root, self.run_dir, self.plan = root, run_dir, plan
        self.context = {'schema': SCHEMA, 'commit': commit, 'version': version,
                        'plan': scope_digest(plan), 'environment': environment_digest(root, environment)}
        self.directory = root / 'outputs/local-release/gate-cache'

    def key(self, title, cwd, args):
        command = command_descriptor(self.root, self.run_dir, cwd, args)
        return digest({'context': self.context, 'stage': title, 'command': command}), command

    def invalidate(self, title, cwd, args):
        if title in CACHEABLE:
            key, _ = self.key(title, cwd, args)
            (self.directory/f'{key}.json').unlink(missing_ok=True)

    def lookup(self, title, cwd, args):
        if title not in CACHEABLE:
            return None
        key, command = self.key(title, cwd, args)
        try:
            proof = json.loads((self.directory/f'{key}.json').read_text())
            validate_evidence(proof, self.root, self.context['commit'], self.context['version'], self.plan)
            if proof['context'] != self.context or proof['command'] != command or proof['key'] != key:
                return None
            return proof
        except (ValueError, OSError, TypeError):
            return None

    def record(self, title, cwd, args, report, log):
        if title not in CACHEABLE:
            return None
        key, command = self.key(title, cwd, args)
        try:
            proof = {'schema': SCHEMA, 'context': self.context, 'stage': title, 'key': key, 'command': command,
                     'report': str(report.resolve()), 'log': str(log.resolve()),
                     'report_sha256': file_digest(report), 'log_sha256': file_digest(log)}
            validate_evidence(proof, self.root, self.context['commit'], self.context['version'], self.plan)
        except (ValueError, OSError):
            return None
        temporary = self.directory/f'.{key}-{secrets.token_hex(4)}.tmp'
        try:
            self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            temporary.write_text(json.dumps(proof, ensure_ascii=False, sort_keys=True)+'\n')
            os.replace(temporary, self.directory/f'{key}.json')
        except OSError:
            return None
        finally:
            if temporary.exists():
                temporary.unlink(missing_ok=True)
        return proof
