"""各测试运行器共用的逐项通过记录。与主凭据一起原子写入，不保留环境值或请求参数。"""
from contextlib import contextmanager
import fcntl
import hashlib
import json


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
