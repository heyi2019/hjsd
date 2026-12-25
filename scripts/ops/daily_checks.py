#!/usr/bin/env python3
"""在提交前执行与发布相同的 P2 工具专项，绝不修改真实索引、分支或生产环境。"""
from __future__ import annotations

import argparse
import json
import runpy
from contextlib import contextmanager, redirect_stdout
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

import local_release as release


@contextmanager
def isolated_index(root: Path):
    """候选树只写入临时对象目录，连未跟踪的测试文件也参与核对。"""
    def git(*args, data=None):
        return subprocess.run(['git', *args], cwd=root, check=True, stdout=subprocess.PIPE,
                              input=data, timeout=60).stdout

    if git('ls-files', '-u'):
        raise ValueError('存在未解决冲突')
    tracked = git('ls-files', '-z', '--cached')
    objects = git('rev-parse', '--path-format=absolute', '--git-path', 'objects').decode().strip()
    with tempfile.TemporaryDirectory(prefix='daily-tree-') as directory:
        path = Path(directory)
        (path / 'objects').mkdir()
        env = {'GIT_INDEX_FILE': str(path / 'index'), 'GIT_OBJECT_DIRECTORY': str(path / 'objects'),
               'GIT_ALTERNATE_OBJECT_DIRECTORIES': objects}
        old = {k: os.environ.get(k) for k in env}
        if any(old.values()):
            raise ValueError('当前已使用自定义 Git 索引或对象目录')
        try:
            os.environ.update(env)

            def snapshot():
                git('read-tree', 'HEAD')
                paths = git('ls-files', '-z', '--modified', '--others', '--exclude-standard')
                # 实际索引中新增后又被忽略的文件也不能漏掉。
                additions = set(tracked.split(b'\0')) - set(git('ls-files', '-z', '--cached').split(b'\0'))
                paths += b''.join(p + b'\0' for p in sorted(additions) if p)
                if paths:
                    git('update-index', '--add', '--remove', '-z', '--stdin', data=paths)
                return git('write-tree').decode().strip()

            yield snapshot
        finally:
            for key, value in old.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value


class Output:
    def __init__(self, stream):
        self.console, self.stream = sys.stdout, stream

    def write(self, data):
        self.stream.write(data)
        return self.console.write(data)

    def flush(self):
        self.stream.flush()
        self.console.flush()


def run(base: str, version: str, fresh: bool = False, preview: bool = False) -> None:
    root = release.ROOT
    head = release.git('rev-parse', 'HEAD')
    release.git('merge-base', '--is-ancestor', base, head)
    module = release.gate_cache_module()
    env = release.gate_environment(module)
    with isolated_index(root) as snapshot:
        tree = snapshot()
        paths = subprocess.check_output(['git', 'diff', '--no-renames', '--name-only', '-z', base, tree],
                                        cwd=root).decode().rstrip('\0').split('\0')
        plan = release.classify_test_paths(base, tree, paths, browser_only=False)
        if not plan.get('tooling_only') or plan['severity'] != 'P2':
            raise ValueError('范围不属于 P2 工具专项，请沿用对应发布门禁')
        if preview:
            helpers = runpy.run_path(str(root / 'scripts/ops/release/gate_preview.py'))
            commands = release.gate_commands(plan)
            cache = module.GateCache(root, tree, version, plan, env, root / '<RUN>')
            reused = [name for name, cwd, args in commands if not fresh and cache.lookup(name, cwd, args)]
            counts = helpers['collect_tooling'](root, plan, commands, env)
            if snapshot() != tree or release.git('rev-parse', 'HEAD') != head:
                raise RuntimeError('清单收集期间工作区已改变，请重新预检')
            result = helpers['estimate'](root, plan, release.required_gates(plan), reused)
            result.update(case_counts=counts, total_cases=sum(counts.values()),
                          pending_cases=sum(n for title, n in counts.items() if title not in reused))
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return
        reports = root / 'outputs/local-release/reports'
        reports.mkdir(parents=True, exist_ok=True)
        batch = Path(tempfile.mkdtemp(prefix='daily-', dir=reports))
        cache = module.GateCache(root, tree, version, plan, env, batch)
        passed = []
        report, log = batch / 'release-test-report.md', batch / 'gate.log'

        def check():
            if (release.git('rev-parse', 'HEAD') != head or snapshot() != tree
                    or module.environment_digest(root, env) != cache.context['environment']):
                raise RuntimeError('日常检查期间代码、依赖或环境变化，本轮不写入复用证据')

        with log.open('x', encoding='utf-8') as stream, redirect_stdout(Output(stream)):
            print(f'日常专项，基准: {base}；候选版本: {version}；提交: {tree}（临时树）')
            try:
                for title, cwd, args in release.gate_commands(plan, selection_dir=batch):
                    if title == '前端生产构建':
                        continue
                    check()
                    if not fresh and cache.lookup(title, cwd, args):
                        print(f'==> {title}（复用通过）')
                        continue
                    cache.invalidate(title, cwd, args)
                    print(f'==> {title}', flush=True)
                    stage_env = env.copy()
                    if title == '后端选测':
                        stage_env.update(PYTHONPATH=os.pathsep.join((str(root / 'dependencies/python313-runtime'),
                                                                    str(root / 'backend'))),
                                         PYTHON=release.PY313, BASELINE_DB='heijin_erp_drill_' + os.urandom(10).hex())
                    release.run_serial_gate(cwd, args, stage_env)
                    check()
                    passed.append((title, cwd, args))
            finally:
                check()
                rows = ['# 日常专项检查（非发布包）', f'| ERP 版本 | `{version}` |', f'| 候选提交 | `{tree}` |',
                        f'| 工作区基准 | `{head}` |', f'| 阶段缓存计划 SHA256 | `{cache.context["plan"]}` |']
                rows.extend(f'| {title} | 通过 |' for title, _, _ in passed)
                report.write_text('\n'.join(rows) + '\n', encoding='utf-8')
                print(f'日常专项报告：{report}', flush=True)
                for title, cwd, args in passed:
                    if title in module.CACHEABLE and not cache.record(title, cwd, args, report, log):
                        raise RuntimeError(f'{title} 已运行但证据未保存')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', help='离线核对时指定已确认的线上提交，同时指定 --version')
    parser.add_argument('--version', help='目标发布版本')
    parser.add_argument('--fresh', action='store_true', help='强制重测')
    parser.add_argument('--preview', action='store_true', help='只收集专项用例并预估门禁和打包时间')
    args = parser.parse_args()
    if args.base:
        base = release.git('rev-parse', '--verify', '--end-of-options', args.base + '^{commit}')
        version = args.version
    else:
        production = release.select_production_route('auto', 'en0')
        base = production['commit']
        major, minor, patch = production['version'].split('.')
        version = args.version or f'{major}.{minor}.{int(patch) + 1}'
    if not re.fullmatch(r'[0-9a-f]{40}', base) or not re.fullmatch(r'\d+\.\d+\.\d+', version or ''):
        parser.error('需要有效的线上提交及目标版本')
    run(base, version, args.fresh, args.preview)


if __name__ == '__main__':
    main()
