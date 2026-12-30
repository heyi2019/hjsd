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


def consume(receipt, keys, fingerprints=None):
    try:
        data = json.loads(receipt.read_text())
        if data['digest'] == digest(data['passed']):
            hits = {p: key for p, key in keys.items() if data['passed'].get(p) == key}
            if fingerprints is not None:
                explain_misses(data, fingerprints, hits)
            return hits
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        pass
    finally:
        receipt.unlink(missing_ok=True)
    if fingerprints is not None:
        print(f'前端补测原因 找不到匹配凭据或校验失败 {len(keys)}', flush=True)
    return {}


def save(module, receipt, passed, fingerprints=None):
    if passed:
        module.atomic_json(receipt, {'passed': passed, 'digest': digest(passed), 'inputs': fingerprints})


def frontend_keys(tree, graph, identity):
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
    local = set(graph['local'])
    excluded = local | auxiliary
    shared = digest([identity, sorted(local), {p: oid for p, oid in tree.items() if p not in excluded}])
    tools = digest({p: tree[p] for p in auxiliary})
    inputs = {p: [shared, tree[p], digest({d: tree[d] for d in files}), tools if p in external else None]
              for p, files in graph['deps'].items()}
    return {p: digest([p, values]) for p, values in inputs.items()}, inputs


def explain_misses(data, fingerprints, hits):
    previous = data.get('inputs') or {}
    counts = {}
    for path in fingerprints.keys() - hits.keys():
        if path not in data['passed']:
            reason = '无通过记录'
        elif path not in previous:
            reason = '旧版凭据'
        else:
            labels = ('公共输入', '测试文件', '引用依赖', '工具或文档')
            reason = next((label for label, old, new in zip(labels, previous[path], fingerprints[path])
                           if old != new), '凭据不一致')
        counts[reason] = counts.get(reason, 0) + 1
    if counts:
        print('前端补测原因 ' + json.dumps(counts, ensure_ascii=False, sort_keys=True), flush=True)


def run_web(cache, module, title, cwd, args, env, runner, check):
    root, ctx = cache.root, cache.context
    browser = title == '浏览器 E2E'
    full = title == '前端全量'
    fingerprints = None
    if not (root / '.git').exists():
        return runner(cwd, args, env)
    identity = [title, ctx['environment'], ctx['version'], cache.plan.get('base')]
    directory = Path(tempfile.mkdtemp(prefix='web-', dir=cache.run_dir))
    try:
        listing = subprocess.check_output(['git', 'ls-tree', '-rz', ctx['commit']], cwd=root, timeout=20)
        tree = {p: meta for entry in listing.decode().split('\0') if entry
                for meta, p in [entry.split('\t', 1)]}
        if browser:
            evidence = runpy.run_path(str(Path(__file__).with_name('browser_evidence.py')))
            targets = args[3:] if '--selected-cases' in args else args[args.index('--') + 1:] if '--' in args else []
            expected = evidence['collect'](targets, directory / 'list.json', env)
            keys = browser_keys(root, tree, identity, expected)
        else:
            if full:
                files = {p for p in tree if re.fullmatch(r'tests/frontend/.*\.(test|spec)\.tsx?', p)}
            else:
                select = runpy.run_path(str(Path(__file__).with_name('file_evidence.py')))['_targets']
                files = select(title, cwd, args, env, tree)
                identity.append('test:changed' if 'test:changed' in args else 'test:unit')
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
    hits = consume(receipt, keys, fingerprints)
    label = 'E2E 用例' if browser else title + '文件'
    print(f'{label}：复用 {len(hits)}，执行 {len(keys)-len(hits)}，共 {len(keys)}', flush=True)
    if hits.keys() == keys.keys():
        check()
        save(module, receipt, hits, fingerprints)
        return []
    if browser:
        return run_cases(module, receipt, keys, hits, expected, evidence, directory, cwd, args, env, runner, check)

    marker = cache.run_dir / 'frontend-handoff.json'
    if full:
        plan = directory / 'plan.json'
        module.atomic_json(plan, dict(directory=str(directory), marker=str(marker), hits=sorted(hits)))
        env = dict(env, HEIJIN_WEB_PLAN=str(plan))
    else:
        env = dict(env, HEIJIN_WEB_REPORT=str(directory / 'selected.json'))
        args = [*args, *(['--', '--'] if 'test:changed' in args else []), '--reporter=default',
                f'--reporter={root}/frontend/scripts/testing/warm-reporter.mjs',
                *[f'--exclude={p}' for p in sorted(hits)]]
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


def browser_keys(root, tree, identity, expected):
    specs = {p for p in tree if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
    select = runpy.run_path(str(root / 'scripts/ops/e2e_test_scope.py'))['select']
    shared, scoped = {}, {p: {} for p in specs}
    for path, oid in tree.items():
        if path in specs or path in {'docs/testing/测试用例库.csv', 'docs/testing/测试用例库.md'}:
            continue
        if path.startswith(('backend/app/', 'frontend/src/', 'frontend/H5/')):
            mode, consumers = select([path], False)
            if mode == 'selected' and set(consumers) <= specs:
                for spec_path in consumers:
                    scoped[spec_path][path] = oid
                continue
        shared[path] = oid
    common = digest([identity, sorted(specs), shared])
    inputs = {p: digest(files) for p, files in scoped.items()}
    parts = json.loads(subprocess.check_output(
        ['node', 'frontend/scripts/testing/e2e-case-impact.mjs', '--warm-keys'], cwd=root,
        input=json.dumps(sorted(specs)), text=True, timeout=30))
    keys = {}
    for key, (location, _) in expected.items():
        path = 'tests/e2e/' + location[0]
        spec = parts.get(path, {})
        body = spec.get('lines', {}).get(str(location[1]))
        source = [spec['common'], body] if body else tree[path]
        keys[digest(key)] = digest([common, inputs[path], key, location[0], location[3:], source])
    return keys


def run_cases(module, receipt, keys, hits, expected, evidence, directory, cwd, args, env, runner, check):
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
        save(module, receipt, {**hits, **passed})
    if failure:
        raise failure
    return result
