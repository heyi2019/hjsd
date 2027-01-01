"""各测试运行器共用的逐项通过记录。与主凭据一起原子写入，不保留环境值或请求参数。"""
from contextlib import contextmanager
import fcntl
import hashlib
import json
import subprocess


MIGRATION_ENV = 'backend/alembic/env.py'


def migration_versions(root, tree, commit):
    """只重建迁移入口的旧普通文件指纹，其他输入始终使用候选树。"""
    current = tree.get(MIGRATION_ENV, '')
    if not current.startswith('100644 blob '):
        return ()
    versions = {current}
    try:
        rows = subprocess.check_output(
            ['git', 'log', '--first-parent', '--raw', '--no-abbrev', '--format=', '-3',
             commit, '--', MIGRATION_ENV], cwd=root, timeout=10, text=True, stderr=subprocess.DEVNULL)
        for row in rows.splitlines():
            if row.startswith(':100644 100644 ') and row.endswith('\t' + MIGRATION_ENV):
                versions.add('100644 blob ' + row.split()[2])
    except (OSError, subprocess.SubprocessError):
        pass
    return sorted(versions)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


@contextmanager
def locked(path):
    """锁住读改写，避免并行批次互相覆盖。文件替换时锁文件的 inode 不变。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix('.lock').open('a') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


class EvidenceHistory:
    """以运行器、目标及完整输入寻址。只从通过主记录校验的凭据加载历史。"""

    limit = 8

    def __init__(self, namespace, data):
        self.namespace = namespace
        self.entries = {}
        saved = data.get('history')
        if not isinstance(saved, dict):
            return
        rows = saved.get('rows')
        if isinstance(rows, dict) and saved.get('digest') == digest([namespace, data.get('digest'), rows]):
            self.entries = rows

    def get(self, target, inputs):
        rows = self.entries.get(target)
        if isinstance(rows, list):
            key = digest([self.namespace, target, inputs])
            for row in rows:
                if isinstance(row, list) and len(row) == 2 and row[0] == key:
                    return row[1]
        return None

    def match(self, target, inputs, current):
        """只接受当前或历史中完整匹配的输入。调用者先校验主凭据与候选依赖。"""
        if inputs is None:
            return None
        if current == inputs:
            return 'current'
        if self.get(target, inputs) == inputs:
            return 'history'
        return None

    def put(self, target, inputs, value):
        key = digest([self.namespace, target, inputs])
        rows = self.entries.get(target, [])
        keep = [r for r in rows if isinstance(r, list) and len(r) == 2 and r[0] != key]
        self.entries[target] = [[key, value], *keep[:self.limit - 1]]

    def remove(self, target, inputs):
        if target in self.entries:
            key = digest([self.namespace, target, inputs])
            self.entries[target] = [r for r in self.entries[target] if r[0] != key]

    def attach(self, data):
        if self.entries:
            data['history'] = {'rows': self.entries, 'digest': digest([self.namespace, data['digest'], self.entries])}
        return data


def changed_fields(previous, current):
    """报告同时变化的各输入分组，不输出环境值。"""
    return [name for name in current if previous.get(name) != current[name]] + sorted(previous.keys() - current.keys())

def pending_targets(planned, reused):
    """运行器决定收集范围。未被收集的旧结果不能抵扣新计划。"""
    planned, reused = set(planned), set(reused)
    if not reused <= planned:
        raise ValueError('计划外复用目标')
    return planned - reused


def verify_execution(pending, executed, *, complete=True):
    """补测必须与命中互斥；失败或交接只保留已经核验的子集。"""
    expected, observed = set(pending), set(executed)
    if len(observed) != len(executed) or not observed <= expected or (complete and observed != expected):
        raise ValueError(f'补测清单不一致：计划 {len(expected)}，实际 {len(executed)}，'
                         f'额外 {len(observed - expected)}，缺少 {len(expected - observed)}')
