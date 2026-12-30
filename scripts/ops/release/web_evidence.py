"""仅提交预热使用的 Vitest 文件和 Playwright 用例凭据。"""
import hashlib
import json
from pathlib import Path
import re
import runpy
import subprocess
import tempfile


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def read_results(receipt):
    try:
        data = json.loads(receipt.read_text())
        if isinstance(data['passed'], dict) and data['digest'] == digest(data['passed']):
            return data
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def consume(receipt, keys, fingerprints=None, *, module=None, compatible=None, browser=False, paths=None):
    data = read_results(receipt)
    if data is None:
        if receipt.exists():
            print(('E2E 补测原因' if browser else '前端补测原因') + '：缓存损坏，重新核验', flush=True)
        data = {'passed': {}}
    hits = {p: key for p, key in keys.items() if data['passed'].get(p) == key}
    if compatible and (keys.keys() & data['passed'].keys()) - hits.keys():
        for prior in compatible():
            hits.update({p: keys[p] for p in keys.keys() & prior.keys() if prior[p] == data['passed'].get(p)})
            if hits.keys() == keys.keys():
                break
    label = 'E2E' if browser else '前端'
    known = len(keys.keys() & data['passed'].keys())
    print(f'{label}交接核对：范围内有记录 {known}，复用 {len(hits)}，失效 {known-len(hits)}，无记录 {len(keys)-known}', flush=True)
    if fingerprints is not None:
        reasons = explain_misses(data, fingerprints, hits, label)
        if paths:
            report = runpy.run_path(str(Path(__file__).with_name('file_evidence.py')))['report_sections']
            report('E2E用例' if browser else '前端文件', paths, hits, reasons)
    # 本轮之外的文件和用例继续保留，下次入选时重新核对摘要。
    other = {p: v for p, v in data['passed'].items() if p not in keys}
    if module:
        # 只撤回要重跑的旧结果。进程中断不能清掉此前已经核实的命中项。
        other.update(hits)
        inputs = {p: v for p, v in (data.get('inputs') or {}).items() if p in other}
        module.atomic_json(receipt, {'passed': other, 'digest': digest(other), 'inputs': inputs})
    else:
        receipt.unlink(missing_ok=True)
    return hits


def save(module, receipt, passed, fingerprints=None):
    if passed:
        saved = read_results(receipt) or {}
        merged = {**saved.get('passed', {}), **passed}
        inputs = {**(saved.get('inputs') or {}), **{p: fingerprints[p] for p in passed if fingerprints and p in fingerprints}}
        module.atomic_json(receipt, {'passed': merged, 'digest': digest(merged), 'inputs': inputs})


AUXILIARY_DOCS = {'docs/发布流程.md', 'tests/config/case_priority_reviews.csv'}


def non_runtime(path):
    return (path.startswith(('tests/backend/', 'tests/ui/'))
            or path.startswith('docs/') and path.endswith(('.md', '.csv', '.txt'))
            or path.startswith('tests/config/') and path.endswith('.py'))


# 仅登记导入图以外的读盘范围。工作流、Vitest 分层、构建配置和测试夹具已在共同输入中。
# 新增脚本读盘或改变扫描范围时同步更新此表。未登记的读盘用例保留完整校验。
SELECTOR = 'scripts/ops/e2e_test_scope.py'
WEB_CACHE = 'scripts/ops/release/web_evidence.py'
SYSTEM_TESTS = 'tests/frontend/unit/system/'
# 仅负责 Vitest 选测、分片和清单报告，不参与 Playwright 或业务模块加载。
VITEST_TOOLS = {
    'frontend/scripts/testing/test-full-sharded.mjs': SYSTEM_TESTS + 'test-full-sharded-scheduling.test.ts',
    'frontend/scripts/testing/warm-reporter.mjs': SYSTEM_TESTS + 'test-full-sharded-scheduling.test.ts',
    'frontend/scripts/testing/test-changed.mjs': SYSTEM_TESTS + 'test-changed.test.ts',
}
READER_INPUTS = {
    'tests/frontend/unit/settings/version_history/versionHistory.test.ts': (),  # 临时目录
    SYSTEM_TESTS + 'vite.config.test.ts': ('docs/版本管理.md',),
    SYSTEM_TESTS + 'playwright.config.test.ts': ('docs/版本管理.md',),
    SYSTEM_TESTS + 'release-workflow.test.ts': (),
    SYSTEM_TESTS + 'test-full-sharded-scheduling.test.ts': (),
    SYSTEM_TESTS + 'test-changed.test.ts': ('frontend/scripts/testing/shared-ui-impact.mjs',),
    SYSTEM_TESTS + 'ui-guards.test.ts': ('backend/app/domain/enums.py', 'docs/UI设计'),
    SYSTEM_TESTS + 'mock-specifier.test.ts': (),
    SYSTEM_TESTS + 'manifest-parity.test.ts': (),
}


def reader_digest(test, tree, auxiliary, local, fallback):
    if test not in READER_INPUTS:
        return fallback
    prefixes = READER_INPUTS[test]
    inputs = {p: tree[p] for p in auxiliary if p.startswith(prefixes)}
    if test == SYSTEM_TESTS + 'manifest-parity.test.ts':
        # 只检查后端业务与测试目录存在性，同目录的文件增删只在目录消失时影响它。
        inputs['directories'] = sorted({str(parent) for p in auxiliary
                                        if p.startswith(('backend/app/', 'tests/backend/'))
                                        for parent in Path(p).parents})
    if test in {SYSTEM_TESTS + 'manifest-parity.test.ts', SYSTEM_TESTS + 'mock-specifier.test.ts'}:
        inputs['frontend'] = sorted(local)
    return digest(inputs)


def frontend_keys(tree, graph, identity, *, legacy=False, previous=False, old_tools=False, old_runner=False):
    """只收窄已登记的非运行输入。运行器、依赖锁、配置和未知路径仍共同校验。"""
    if not isinstance(graph['externalTests'], list):
        raise ValueError('缺少可校验的读盘清单')
    external = set(graph['externalTests'])
    if not external <= graph['deps'].keys():
        raise ValueError('读盘测试清单与选测范围不符')
    auxiliary = {p for p in tree if (
        p.startswith('docs/testing/') and p.endswith(('.md', '.csv'))
        or p.startswith('tests/backend/') and Path(p).match('test_*.py')
        or p.startswith('scripts/ops/release/') and p.endswith('.py')
        or p in {'scripts/ops/local_release.py', 'scripts/ops/release_warmup.py',
                 'frontend/scripts/testing/shared-ui-impact.mjs'})}
    if not legacy:
        auxiliary.update(AUXILIARY_DOCS.intersection(tree))
    old = legacy or previous
    if not old:
        auxiliary.update(p for p in tree if non_runtime(p) or p.startswith(('tests/e2e/', 'backend/app/')))
    if not old and not old_tools and SELECTOR in tree:
        auxiliary.add(SELECTOR)
    local = set(graph['local'])
    scoped = not (old or old_tools or old_runner)
    if scoped:
        auxiliary.update(VITEST_TOOLS.keys() & tree.keys())
    excluded = local | auxiliary
    shared = digest([identity, sorted(local) if old else None, {p: oid for p, oid in tree.items() if p not in excluded}])
    tools = digest({p: tree[p] for p in auxiliary})
    if not old and external:
        # 目录扫描依赖文件集合。读盘范围不明时，依赖图已把全部本地文件列入 deps。
        tools = digest([tools, sorted(local)])
    readers = {p: tools if old else reader_digest(p, tree, auxiliary, local, tools) for p in external}
    # 规则专项通过 Python 子进程调用 select，不在 TS 导入图内。
    rule_test = SYSTEM_TESTS + 'test-changed.test.ts'
    if not old and not old_tools and rule_test in graph['deps']:
        readers[rule_test] = digest([readers.get(rule_test), tree.get(SELECTOR)])
    if scoped:
        for path, owner in VITEST_TOOLS.items():
            if path in tree and owner in graph['deps']:
                readers[owner] = digest([readers.get(owner), path, tree[path]])
    inputs = {}
    for p, files in graph['deps'].items():
        traced = graph.get('imports', {}).get(p)
        if not old and traced is not None and (p not in external or p in READER_INPUTS):
            if not set(traced) <= local:
                raise ValueError('前端导入闭包包含未登记文件')
            files = set(traced)
            if p == SYSTEM_TESTS + 'mock-specifier.test.ts':
                files.update(f for f in local if f.startswith('tests/frontend/'))
            if p in {SYSTEM_TESTS + 'ui-guards.test.ts', SYSTEM_TESTS + 'test-changed.test.ts'}:
                files.update(f for f in local if f.startswith('frontend/'))
        inputs[p] = [shared, tree[p], digest({d: tree[d] for d in files}), readers.get(p)]
    return {p: digest([p, values]) for p, values in inputs.items()}, inputs


def compatible_frontend(root, folder, tree, graph, identity, keys, passed):
    """旧交接文件名只定位 Git 树。旧键与新键须分别在原树和候选树上校验。"""
    pending = {p for p in passed.keys() & keys.keys() if passed[p] != keys[p]}
    if not pending:
        return {}
    # 按旧规则能直接核实的文件也可以升级，读盘测试仍必须匹配全部新输入。
    legacy, _ = frontend_keys(tree, graph, identity, legacy=True)
    hits = {p: keys[p] for p in pending if legacy[p] == passed[p]}
    pending.difference_update(hits)
    if not pending:
        return hits
    current, _ = frontend_keys(tree, graph, identity)
    for path in sorted((folder / 'handoffs').glob('*.json'), key=lambda f: f.stat().st_mtime, reverse=True)[:4]:
        if not re.fullmatch('[a-f0-9]{40}', path.stem):
            continue
        try:
            listing = subprocess.check_output(['git', 'ls-tree', '-rz', path.stem], cwd=root,
                                              stderr=subprocess.DEVNULL, timeout=10)
            before = {p: meta for row in listing.decode().split('\0') if row for meta, p in [row.split('\t', 1)]}
            # 只允许图外输入和已有测试正文变化。旧键核实原始通过，新键复核所有实际依赖。
            changed = {p for p in tree.keys() | before.keys() if tree.get(p) != before.get(p)}
            def outside_graph(p):
                return (p in AUXILIARY_DOCS or non_runtime(p) or p.startswith(('tests/e2e/', 'scripts/ops/release/', 'backend/app/'))
                        or p in {'scripts/ops/local_release.py', 'scripts/ops/release_warmup.py',
                                 'frontend/scripts/testing/shared-ui-impact.mjs'}
                        or p in before and p in tree and p.startswith('tests/frontend/') and p in graph['local'])
            if not all(map(outside_graph, changed)):
                continue
            old, _ = frontend_keys(before, graph, identity, legacy=True)
            prior, _ = frontend_keys(before, graph, identity, previous=True)
            upgraded, _ = frontend_keys(before, graph, identity)
        except (ValueError, KeyError, OSError, subprocess.SubprocessError):
            continue
        hits.update({p: keys[p] for p in pending if passed[p] in (old[p], prior[p])
                     and upgraded[p] == current[p]})
        pending.difference_update(hits)
        if not pending:
            break
    return hits


def explain_misses(data, fingerprints, hits, label):
    previous = data.get('inputs') or {}
    counts, reasons = {}, {}
    for path in fingerprints.keys() - hits.keys():
        if path not in data['passed']:
            reason = '无通过记录'
        elif path not in previous:
            reason = '旧版凭据'
        else:
            labels = (('公共输入', '业务依赖', '用例标题或位置', '规格或回调') if label == 'E2E'
                      else ('公共输入', '测试文件', '引用依赖', '工具或文档'))
            reason = next((field for field, old, new in zip(labels, previous[path], fingerprints[path])
                           if old != new), '凭据不一致')
        reasons[path] = reason
        counts[reason] = counts.get(reason, 0) + 1
        if label == '前端':
            print(f'前端补测文件 {path} {reason}', flush=True)
    if counts:
        print(('E2E 补测原因 ' if label == 'E2E' else '前端补测原因 ') + json.dumps(counts, ensure_ascii=False, sort_keys=True), flush=True)
    return reasons


def web_identity(title, context):
    # 只用于提交预热。同一 Vitest 项目由仓库分层配置决定，全量和选测共用文件证明。
    suite = 'playwright' if title == '浏览器 E2E' else 'vitest'
    return ['web-v2', suite, context['environment'], context['version']]


def migrate_web(cache, module, receipt, tree, keys, fingerprints, graph, expected):
    """仅在首次建立新版索引时尝试迁移。旧环境及旧输入必须在当前候选独立重算匹配。"""
    if receipt.exists():
        return
    ctx = cache.context
    environments = {ctx['environment'], getattr(cache, 'legacy_environment', None)} - {None}
    scopes = [('浏览器 E2E',)] if expected is not None else [
        ('前端全量',), ('前端选测', 'test:changed'), ('前端选测', 'test:unit')]
    verified = {}
    for environment in environments:
        for title, *suffix in scopes:
            identity = [title, environment, ctx['version'], cache.plan.get('base'), *suffix]
            data = read_results(receipt.parent / (digest(identity) + '.json'))
            if not data:
                continue
            if expected is not None:
                old = browser_keys(cache.root, tree, identity, expected, previous=True)
            else:
                old, _ = frontend_keys(tree, graph, identity, previous=True)
            passed = data['passed']
            verified.update({k: keys[k] for k in keys if old[k] == passed.get(k)})
            if title == '前端全量':
                matches = compatible_frontend(cache.root, receipt.parent, tree, graph, identity, old, passed)
                verified.update({k: keys[k] for k in matches})
    if verified:
        save(module, receipt, verified, fingerprints)
        print(f'旧版预热凭据独立核验通过 {len(verified)} 项', flush=True)


def tool_snapshots(root, commit, tree, paths, *, limit):
    if not all(tree.get(p, '').startswith('100644 blob ') for p in paths):
        return
    try:
        # 覆盖当前旧格式及队列合并前的最近工具变更。不读取或执行历史脚本。
        revisions = subprocess.check_output(
            ['git', 'log', '--first-parent', f'-{limit}', '--format=%H', commit, '--', *paths],
            cwd=root, stderr=subprocess.DEVNULL, text=True, timeout=10).splitlines()
        for rev in [None, *revisions]:
            prior = tree
            if rev:
                rows = subprocess.check_output(['git', 'ls-tree', '-rz', rev + '^', '--', *paths],
                                               cwd=root, stderr=subprocess.DEVNULL, timeout=10)
                old = {p: meta for row in rows.decode().split('\0') if row for meta, p in [row.split('\t', 1)]}
                if not all(old.get(p, '').startswith('100644 blob ') for p in paths):
                    continue
                prior = {**tree, **old}
            yield prior
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        return


def prior_runner_keys(root, commit, tree, identity, graph, expected, parts=None):
    """核验旧公共指纹。只恢复调度脚本的历史对象，业务输入始终来自当前候选。"""
    def rebuild(snapshot):
        if graph is None:
            return browser_keys(root, snapshot, identity, expected, old_runner=True, parts=parts)
        return frontend_keys(snapshot, graph, identity, old_runner=True)[0]

    for prior in tool_snapshots(root, commit, tree, sorted(VITEST_TOOLS), limit=1):
        changed = {p for p in VITEST_TOOLS if tree[p] != prior[p]}
        keys = rebuild(prior)
        if graph is not None and changed:
            blocked = {VITEST_TOOLS[p] for p in changed} | (set(graph['externalTests']) - READER_INPUTS.keys())
            for test, deps in graph['deps'].items():
                if test in blocked or changed.intersection(deps):
                    keys.pop(test, None)
        yield keys


def prior_tool_keys(root, commit, tree, identity, graph, expected, parts=None):
    """旧版把选测工具计入公共输入。只重建这些字段，其他输入必须与候选树完全一致。"""
    paths = [SELECTOR, WEB_CACHE] if graph is None else [SELECTOR]
    for prior in tool_snapshots(root, commit, tree, paths, limit=2):
        if graph is None:
            if parts is None:
                parts = browser_parts(root, tree)
            yield browser_keys(root, prior, identity, expected, old_tools=True, parts=parts)
        else:
            keys, _ = frontend_keys(prior, graph, identity, old_tools=True)
            if prior[SELECTOR] != tree[SELECTOR]:
                keys.pop(SYSTEM_TESTS + 'test-changed.test.ts', None)
                for test in set(graph['externalTests']) - READER_INPUTS.keys():
                    keys.pop(test, None)
            yield keys


def scheduling_keys(root, commit, tree, identity, graph, expected):
    """仅回退已核验的调度字段重算旧键。业务文件、专项和其他输入一律用候选版本。"""
    try:
        impact = runpy.run_path(str(Path(__file__).with_name('impact_scope.py')))
        paths = impact['SCHEDULING']
        # 中间提交可能被队列合并，取最近一次调度变化之前的版本，其他输入不回退。
        change = subprocess.check_output(['git', 'log', '--first-parent', '-1', '--format=%H', commit,
                                          '--', *sorted(paths)], cwd=root, stderr=subprocess.DEVNULL,
                                         timeout=10, text=True).strip()
        if not re.fullmatch('[a-f0-9]{40}', change):
            return {}
        base = change + '^'
        rows = subprocess.check_output(['git', 'ls-tree', '-rz', base, '--', *sorted(paths)],
                                       cwd=root, stderr=subprocess.DEVNULL, timeout=10)
        old = {p: meta for row in rows.decode().split('\0') if row for meta, p in [row.split('\t', 1)]}
        changed = {p for p in paths if tree.get(p) != old.get(p)}
        if not changed or any(not all(t.get(p, '').startswith('100644 blob ') for t in (tree, old))
                              for p in changed):
            return {}
        if not impact['verified_scheduling'](root, base, commit, changed):
            return {}
        prior = {**tree, **old}
        if graph is None:
            return browser_keys(root, prior, identity, expected)
        keys, _ = frontend_keys(prior, graph, identity)
        return {p: k for p, k in keys.items() if p not in graph['externalTests']
                and p in graph.get('imports', {}) and not changed.intersection(graph['deps'][p])}
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return {}


def shared_browser_keys(root, commit, tree, identity, expected):
    """只替换共享模块的旧对象。每条未受影响的规格仍须匹配其他全部输入和原始通过记录。"""
    try:
        scope = runpy.run_path(str(Path(__file__).parents[1] / 'e2e_test_scope.py'))
        path = scope['INSTALLMENT_SHARED']
        if path not in tree:
            return {}
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=root, timeout=15, stderr=subprocess.DEVNULL,
                                           text=True).strip()
        change = git('log', '--first-parent', '-1', '--format=%H', commit, '--', path)
        if not re.fullmatch('[a-f0-9]{40}', change):
            return {}
        base = change + '^'
        old = git('ls-tree', base, '--', path).partition('\t')[0]
        if not old.startswith('100644 blob ') or not tree[path].startswith('100644 blob '):
            return {}
        queries = git('diff', '--name-only', '--no-renames', base, commit, '--',
                      'backend/app/business/installments/queries/').splitlines()
        selected = scope['installment_scope'](root, base, commit, [path, *queries])
        if not selected:
            return {}
        print('E2E 共享查询调用方 ' + '、'.join(selected['callers']), flush=True)
        prior = {**tree, path: old}
        cases = selected.get('cases', {})
        if cases:
            for query in queries:
                previous = git('ls-tree', base, '--', query).partition('\t')[0]
                if not previous.startswith('100644 blob ') or not tree[query].startswith('100644 blob '):
                    return {}
                prior[query] = previous
        old_keys = browser_keys(root, prior, identity, expected)
        hits = {}
        for key, (loc, _) in expected.items():
            spec = 'tests/e2e/' + loc[0]
            if spec not in selected['specs'] or spec in cases and loc[1] not in cases[spec]:
                hits[digest(key)] = old_keys[digest(key)]
        return hits
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        return {}


def run_web(cache, module, title, cwd, args, env, runner, check):
    root, ctx = cache.root, cache.context
    browser = title == '浏览器 E2E'
    full = title == '前端全量'
    fingerprints = None
    if not (root / '.git').exists():
        return runner(cwd, args, env)
    identity = web_identity(title, ctx)
    expected = data = parts = None
    directory = Path(tempfile.mkdtemp(prefix='web-', dir=cache.run_dir))
    try:
        listing = subprocess.check_output(['git', 'ls-tree', '-rz', ctx['commit']], cwd=root, timeout=20)
        tree = {p: meta for entry in listing.decode().split('\0') if entry
                for meta, p in [entry.split('\t', 1)]}
        if browser:
            evidence = runpy.run_path(str(Path(__file__).with_name('browser_evidence.py')), run_name='warm_browser_evidence')
            targets = args[3:] if '--selected-cases' in args else args[args.index('--') + 1:] if '--' in args else []
            expected = evidence['collect'](targets, directory / 'list.json', env)
            fingerprints = {}
            parts = browser_parts(root, tree)
            keys = browser_keys(root, tree, identity, expected, fingerprints=fingerprints, parts=parts)
        else:
            if full:
                files = {p for p in tree if re.fullmatch(r'tests/frontend/.*\.(test|spec)\.tsx?', p)}
            else:
                select = runpy.run_path(str(Path(__file__).with_name('file_evidence.py')), run_name='warm_file_evidence')['_targets']
                files = select(title, cwd, args, env, tree)
            if not files:
                raise ValueError('未能展开文件清单')
            graph = subprocess.check_output(['node', 'frontend/scripts/testing/shared-ui-impact.mjs',
                                             str(root), '--warm-dependencies'], cwd=root, env=env,
                                            input=json.dumps(sorted(files)), text=True, timeout=60)
            data = json.loads(graph)
            if data['deps'].keys() != files:
                raise ValueError('依赖图缺少测试')
            keys, fingerprints = frontend_keys(tree, data, identity)
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError) as exc:
        print(f'{title}凭据无法核对，执行原计划：{exc}', flush=True)
        return runner(cwd, args, env)
    receipt = module.shared_directory() / 'web-results' / (digest(identity) + '.json')
    try:
        migrate_web(cache, module, receipt, tree, keys, fingerprints, data, expected)
    except (KeyError, ValueError, OSError, subprocess.SubprocessError):
        print('旧版预热记录无法核验，按当前清单补测', flush=True)
    # 首批全失败也要留下空索引，避免下一次重新引入已撤回的旧记录。
    if not receipt.exists():
        module.atomic_json(receipt, {'passed': {}, 'digest': digest({}), 'inputs': {}})
    paths = ({digest(k): 'tests/e2e/' + loc[0] for k, (loc, _) in expected.items()} if browser
             else {p: p for p in keys})
    def compatible():
        yield from prior_runner_keys(root, ctx['commit'], tree, identity, data, expected, parts)
        yield from prior_tool_keys(root, ctx['commit'], tree, identity, data, expected, parts)
        if browser:
            yield shared_browser_keys(root, ctx['commit'], tree, identity, expected)
        yield scheduling_keys(root, ctx['commit'], tree, identity, data, expected)

    hits = consume(receipt, keys, fingerprints, module=module, browser=browser, paths=paths,
                   compatible=compatible)
    label = 'E2E 用例' if browser else title + '文件'
    print(f'{label}：复用 {len(hits)}，执行 {len(keys)-len(hits)}，共 {len(keys)}', flush=True)
    if hits.keys() == keys.keys():
        check()
        save(module, receipt, hits, fingerprints)
        return []
    if browser:
        return run_cases(module, receipt, keys, hits, expected, evidence, directory, cwd, args, env, runner, check, fingerprints)

    marker = cache.run_dir / 'frontend-handoff.json'
    if full:
        plan = directory / 'plan.json'
        module.atomic_json(plan, dict(directory=str(directory), marker=str(marker), hits=sorted(hits)))
        env = dict(env, HEIJIN_WEB_PLAN=str(plan))
    else:
        pending = sorted(keys.keys() - hits.keys())
        env = dict(env, HEIJIN_WEB_REPORT=str(directory / 'selected.json'),
                   HEIJIN_WEB_EXPECTED=json.dumps(pending, ensure_ascii=False))
        if 'test:changed' in args:
            args = [*args, '--', '--']
        else:
            # _targets 只接受带明确文件或目录的 test:unit 命令。
            args = [*args[:args.index('--') + 1], *pending]
        args = [*args, '--reporter=default', f'--reporter={root}/frontend/scripts/testing/warm-reporter.mjs']
    failure = None
    try:
        result = runner(cwd, args, env)
    except subprocess.CalledProcessError as exc:
        if exc.returncode != 1:
            raise
        failure = exc
    check()
    passed = set()
    for name in ('fast', 'quick', 'react', 'react-deep', 'layers') if full else ('selected',):
        report = directory / (name + '.json')
        if report.exists():
            rows = json.loads(report.read_text())
            if not isinstance(rows, list) or not all(isinstance(p, str) for p in rows):
                raise ValueError('前端文件报告无效')
            passed.update(rows)
    verified = {**hits, **{p: keys[p] for p in passed if p in keys}}
    if marker.exists():
        # 交接清单仅用于复盘，永远不作为通过凭据读取。
        module.atomic_json(receipt.parent / 'handoffs' / (ctx['commit'] + '.json'),
                           {'commit': ctx['commit'], 'files': sorted(verified)})
        failure = failure or subprocess.CalledProcessError(1, args)
        print(f'前端交接：已验证 {len(verified)}，待验证 {len(keys)-len(verified)}', flush=True)
    if not failure or verified.keys() < keys.keys():
        save(module, receipt, verified, fingerprints)
    if failure:
        raise failure
    if verified.keys() != keys.keys():
        raise subprocess.CalledProcessError(1, args)
    return result


def browser_parts(root, tree):
    # 同一候选的规格与回调只解析一次，历史兼容核验共用这一份结果。
    specs = {p for p in tree if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
    return json.loads(subprocess.check_output(
        ['node', 'frontend/scripts/testing/e2e-case-impact.mjs', '--warm-keys'], cwd=root,
        input=json.dumps(sorted(specs)), text=True, timeout=30))


def browser_keys(root, tree, identity, expected, *, previous=False, fingerprints=None, old_tools=False, parts=None, old_runner=False):
    specs = {p for p in tree if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
    select = runpy.run_path(str(root / 'scripts/ops/e2e_test_scope.py'))['select']
    shared, scoped = {}, {p: {} for p in specs}
    for path, oid in tree.items():
        if not (previous or old_tools or old_runner) and path in VITEST_TOOLS:
            continue
        # 选择器每次按候选树重算业务映射。执行器、配置、规格正文和回调仍独立核验。
        if not previous and not old_tools and path in (SELECTOR, WEB_CACHE):
            continue
        if not previous and (non_runtime(path) or path.startswith('tests/frontend/')
                             or path == 'scripts/ops/release/gate_cache.py'):
            continue
        if (path in specs or path in AUXILIARY_DOCS or path.startswith(('docs/testing/', 'tests/backend/unit/system/'))
                or path in {'scripts/ops/release_warmup.py', 'scripts/ops/local_release.py',
                            'scripts/ops/release/backend_cases.py',
                            'scripts/ops/release/backend_evidence.py', 'scripts/ops/release/file_evidence.py',
                            'scripts/ops/release/impact_scope.py', 'scripts/ops/release/warm_scheduler.py'}):
            continue
        if path.startswith(('backend/app/', 'frontend/src/', 'frontend/H5/')):
            mode, consumers = select([path], False)
            if mode == 'selected' and set(consumers) <= specs:
                for spec_path in consumers:
                    scoped[spec_path][path] = oid
                continue
        shared[path] = oid
    common = digest([identity, sorted(specs) if previous else None, shared])
    inputs = {p: digest(files) for p, files in scoped.items()}
    if parts is None:
        parts = browser_parts(root, tree)
    keys = {}
    for key, (location, _) in expected.items():
        path = 'tests/e2e/' + location[0]
        spec = parts.get(path, {})
        body = spec.get('lines', {}).get(str(location[1]))
        source = [spec['common'], body] if body else tree[path]
        if fingerprints is not None:
            fingerprints[digest(key)] = [common, inputs[path], digest([location[0], location[3:]]), digest(source)]
        keys[digest(key)] = digest([common, inputs[path], key, location[0], location[3:], source])
    return keys


def run_cases(module, receipt, keys, hits, expected, evidence, directory, cwd, args, env, runner, check, fingerprints=None):
    pending = {k: v for k, v in expected.items() if digest(k) not in hits}
    report = directory / 'actual.json'
    parallel = 'test:e2e:parallel' in args or '--selected-cases' in args
    if hits:
        targets = directory / 'pending.txt'
        targets.write_text('\n'.join(evidence['retry_lines'](expected, set(pending))) + '\n')
        filters = [f'--test-list={targets}']
        selected = evidence['collect'](filters, directory / 'pending.json', env)
        if selected.keys() != pending.keys() or any(selected[k][0] != pending[k][0] for k in pending):
            raise ValueError('浏览器补测清单不匹配')
        args = ['npm', 'run', 'test:e2e', '--', *filters]
        parallel = False
    if parallel:
        env = dict(env, HEIJIN_BROWSER_REPORT=str(report))
    else:
        args = [*args, '--reporter=list,json']
        env = dict(env, PLAYWRIGHT_JSON_OUTPUT_FILE=str(report))
    failure = None
    try:
        result = runner(cwd, args, env)
    except subprocess.CalledProcessError as exc:
        if exc.returncode != 1:
            raise
        failure = exc
    check()
    try:
        actual = evidence['cases'](json.loads(report.read_text()))
        remaining = evidence['compare'](pending, actual)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise failure or subprocess.CalledProcessError(1, args) from exc
    # 分片入口已独立核对一次专项复跑。原始失败项不写入跨批次凭据。
    if remaining and not (parallel and '--selected-cases' in args):
        failure = failure or subprocess.CalledProcessError(1, args)
    if remaining or not failure:
        passed = {digest(k): keys[digest(k)] for k in pending.keys() - remaining}
        save(module, receipt, {**hits, **passed}, fingerprints)
    if failure:
        raise failure
    return result
