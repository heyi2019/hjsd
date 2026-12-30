"""预热专用。只撤回尚未派发的 pytest 文件，已派发的文件自然结束。"""
import json
import os
from pathlib import Path
import re
import subprocess
import time


def is_document(path):
    return (path in {'.github/pull_request_template.md', 'AGENTS.md', 'README.md', 'tests/README.md'}
            or (path.startswith('docs/') and path.endswith(('.md', '.txt')) and path != 'docs/版本管理.md'))


def queued_descendant(state, current, latest):
    if latest == current or not isinstance(latest, str) or not re.fullmatch('[a-f0-9]{40}', latest):
        return False
    try:
        repo = state.parents[2]
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=repo, timeout=10, stderr=subprocess.DEVNULL)
        if git('rev-parse', 'refs/heads/dev').decode().strip() != latest:
            return False
        git('merge-base', '--is-ancestor', current, latest)
        paths = git('diff', '--name-only', '--no-renames', '-z', current, latest).decode().split('\0')
        return any(p and p not in {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION', 'docs/版本管理.md'}
                   and not is_document(p) for p in paths)
    except (IndexError, OSError, UnicodeError, subprocess.SubprocessError):
        return False


def pytest_xdist_make_scheduler(config, log):
    if not os.environ.get('HEIJIN_WARM_QUEUE') or config.getvalue('dist') != 'loadfile':
        return None
    from xdist.scheduler.loadfile import LoadFileScheduling

    folder, current, marker = json.loads(os.environ['HEIJIN_WARM_QUEUE'])
    state = Path(folder)

    class WarmScheduler(LoadFileScheduling):
        next_check = 0

        def drain_if_superseded(self):
            now = time.monotonic()
            if not self.workqueue or now < self.next_check:
                return
            self.next_check = now + 2
            try:
                latest = json.loads((state / 'pending.json').read_text())['commit']
                if queued_descendant(state, current, latest):
                    Path(marker).write_text(json.dumps({'commit': latest, 'pending': list(self.workqueue)}))
                    self.workqueue.clear()
            except (OSError, KeyError, TypeError, ValueError):
                return

        def mark_test_complete(self, node, item_index, duration=0):
            self.drain_if_superseded()
            super().mark_test_complete(node, item_index, duration)

    return WarmScheduler(config, log)


# xdist 取首个非空结果。仅在 pytest -p 加载时抢先判断，普通执行返回 None，
# 让仓库 conftest 继续调度。队列脚本与浏览器通过 runpy 加载时无需安装 pytest。
if __name__ == 'warm_scheduler':
    import pytest

    pytest.hookimpl(tryfirst=True)(pytest_xdist_make_scheduler)


def pytest_sessionfinish(session, exitstatus):
    # 让 pytest 正常关闭并写完 JUnit，同时禁止将部分结果当作完整通过。
    if not exitstatus and not hasattr(session.config, 'workerinput') and os.environ.get('HEIJIN_WARM_QUEUE'):
        marker = json.loads(os.environ['HEIJIN_WARM_QUEUE'])[2]
        if Path(marker).exists():
            session.exitstatus = 1


if __name__ == '__main__':
    # Vitest 在文件完成的边界询问同一套 dev 队列规则。
    folder, current, marker = json.loads(os.environ['HEIJIN_WARM_QUEUE'])
    state = Path(folder)
    try:
        latest = json.loads((state / 'pending.json').read_text())['commit']
        if queued_descendant(state, current, latest):
            Path(marker).write_text(json.dumps({'commit': latest}))
    except (OSError, KeyError, TypeError, ValueError):
        pass
