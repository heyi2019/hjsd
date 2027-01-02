"""仅提交预热使用的 Vitest 文件和 Playwright 用例凭据。"""
import ast
import json
from functools import lru_cache
from pathlib import Path
import re
import runpy
import subprocess
import tempfile


_store = runpy.run_path(str(Path(__file__).with_name('evidence_store.py')))
digest = _store['digest']
EvidenceHistory = _store['EvidenceHistory']
locked = _store['locked']


def read_results(receipt):
    try:
        data = json.loads(receipt.read_text())
        if isinstance(data['passed'], dict) and data['digest'] == digest(data['passed']):
            return data
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def consume(receipt, keys, fingerprints=None, *, module=None, unaffected=None, browser=False, paths=None, diagnostics=None):
    with locked(receipt):
        return _consume(receipt, keys, fingerprints, module, unaffected, browser, paths, diagnostics=diagnostics)


def _consume(receipt, keys, fingerprints, module, unaffected, browser, paths, *, preview=False, previous=None, diagnostics=None):
    data = read_results(receipt)
    if data is None:
        if receipt.exists():
            print(('E2E 补测原因' if browser else '前端补测原因') + '：缓存损坏，重新核验', flush=True)
        data = {'passed': previous or {}}
    hits = {}
    restored = 0
    history = EvidenceHistory(receipt.name, data if module else {})

    def match(candidates):
        nonlocal restored
        for target in (keys.keys() & candidates.keys()) - hits.keys():
            source = history.match(target, candidates[target], data['passed'].get(target))
            if source:
                hits[target] = keys[target]
                restored += int(source == 'history')

    match(keys)
    if unaffected and (keys.keys() & (data['passed'].keys() | history.entries.keys())) - hits.keys():
        for prior in unaffected():
            match(prior)
            if hits.keys() == keys.keys():
                break
    if module:
        for target, old in data['passed'].items():
            if (target in keys and old != keys[target] and isinstance(old, str)
                    and re.fullmatch('[a-f0-9]{64}', old)):
                history.put(target, old, old)
    label = 'E2E' if browser else '前端'
    if restored:
        print(f'{label}历史找回 {restored} 项', flush=True)
    known = len(keys.keys() & (data['passed'].keys() | hits.keys() | set(diagnostics or ())))
    print(f'{label}交接核对：范围内有记录 {known}，复用 {len(hits)}，失效 {known-len(hits)}，无记录 {len(keys)-known}', flush=True)
    reasons = {}
    if fingerprints is not None:
        reasons = explain_misses(data, fingerprints, hits, label, diagnostics)
        if paths:
            report = runpy.run_path(str(Path(__file__).with_name('file_evidence.py')))['report_sections']
            report('E2E用例' if browser else '前端文件', paths, hits, reasons)
    if preview:
        return keys, hits, reasons
    # 本轮之外的文件和用例继续保留，下次入选时重新核对摘要。
    other = {p: v for p, v in data['passed'].items() if p not in keys}
    if module:
        # 只撤回要重跑的旧结果。进程中断不能清掉此前已经核实的命中项。
        other.update(hits)
        inputs = {p: v for p, v in (data.get('inputs') or {}).items() if p in other}
        if fingerprints:
            inputs.update({p: fingerprints[p] for p in hits if p in fingerprints})
        module.atomic_json(receipt, history.attach({'passed': other, 'digest': digest(other), 'inputs': inputs}))
    else:
        receipt.unlink(missing_ok=True)
    return hits


def save(module, receipt, passed, fingerprints=None):
    if not passed:
        return
    with locked(receipt):
        saved = read_results(receipt) or {}
        history = EvidenceHistory(receipt.name, saved)
        for target, key in passed.items():
            old = saved.get('passed', {}).get(target)
            if old != key and isinstance(old, str) and re.fullmatch('[a-f0-9]{64}', old):
                history.put(target, old, old)
        merged = {**saved.get('passed', {}), **passed}
        inputs = {**(saved.get('inputs') or {}), **{p: fingerprints[p] for p in passed if fingerprints and p in fingerprints}}
        module.atomic_json(receipt, history.attach({'passed': merged, 'digest': digest(merged), 'inputs': inputs}))


AUXILIARY_DOCS = {'docs/发布流程.md', 'tests/config/case_priority_reviews.csv'}
PERFORMANCE_GATE = 'scripts/ops/performance_gate.py'
TYPE_ONLY_API = 'frontend/src/shared/api/types/common.ts'


@lru_cache(maxsize=64)
def type_only_blob(root, oid):
    """Only erase a TypeScript module when its Git blob has no runtime statements."""
    if not re.fullmatch('[a-f0-9]{40}', oid):
        return False
    try:
        source = subprocess.check_output(['git', 'cat-file', 'blob', oid], cwd=root, timeout=10, text=True)
        script = Path(root) / 'frontend/scripts/testing/performance-type-impact.mjs'
        result = subprocess.check_output(['node', str(script)], cwd=root, timeout=10,
                                         input=json.dumps([[source, source]]), text=True)
        return json.loads(result) == [True]
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def type_only_api(root, tree):
    meta = tree.get(TYPE_ONLY_API, '')
    return bool(root and meta.startswith('100644 blob ') and
                type_only_blob(str(root), meta.rsplit(' ', 1)[-1]))


def non_runtime(path):
    return (path.startswith(('tests/backend/', 'tests/ui/'))
            or path.startswith('docs/') and path.endswith(('.md', '.csv', '.txt'))
            or path.startswith('tests/config/') and path.endswith('.py'))


# 仅登记导入图以外的读盘范围。工作流、Vitest 分层、构建配置和测试夹具已在共同输入中。
# 新增脚本读盘或改变扫描范围时同步更新此表。未登记的读盘用例保留完整校验。
SELECTOR = 'scripts/ops/e2e_test_scope.py'
WEB_CACHE = 'scripts/ops/release/web_evidence.py'
BROWSER_TOOLS = {
    SELECTOR, WEB_CACHE, 'scripts/ops/release/warm_replay.py', 'scripts/ops/release/gate_cache.py', 'scripts/ops/release_warmup.py',
    'scripts/ops/local_release.py', 'scripts/ops/release/backend_cases.py', 'scripts/ops/release/evidence_store.py',
    'scripts/ops/release/backend_evidence.py', 'scripts/ops/release/file_evidence.py',
    'scripts/ops/release/impact_scope.py', 'scripts/ops/release/warm_scheduler.py',
}
SYSTEM_TESTS = 'tests/frontend/unit/system/'
# 仅负责 Vitest 选测、分片和清单报告，不参与 Playwright 或业务模块加载。
SCOPED_CHECKS = {
    'frontend/scripts/testing/typecheck.mjs': SYSTEM_TESTS + 'release-workflow.test.ts',
    'frontend/scripts/ui/ux-audit.mjs': SYSTEM_TESTS + 'test-changed.test.ts',
}
VITEST_TOOLS = {
    'frontend/scripts/testing/test-full-sharded.mjs': SYSTEM_TESTS + 'test-full-sharded-scheduling.test.ts',
    'frontend/scripts/testing/warm-case-runner.mjs': SYSTEM_TESTS + 'test-full-sharded-scheduling.test.ts',
    'frontend/scripts/testing/warm-reporter.mjs': SYSTEM_TESTS + 'test-full-sharded-scheduling.test.ts',
    'frontend/scripts/testing/test-changed.mjs': SYSTEM_TESTS + 'test-changed.test.ts',
}
READER_INPUTS = {
    'tests/frontend/unit/settings/version_history/versionHistory.test.ts': (),  # 临时目录
    SYSTEM_TESTS + 'vite.config.test.ts': ('docs/版本管理.md',),
    SYSTEM_TESTS + 'playwright.config.test.ts': ('docs/版本管理.md',),
    SYSTEM_TESTS + 'release-workflow.test.ts': (),
    SYSTEM_TESTS + 'performance-startup.test.ts': ('frontend/scripts/testing/performance/', PERFORMANCE_GATE),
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


DAILY_BROWSER = 'scripts/ops/test_e2e_changed.py'
GRAPH_TOOL = 'frontend/scripts/testing/shared-ui-impact.mjs'
PREVIEW_STYLES = {'frontend/src/business/shared/operations/profile-modal.css',
                  'frontend/src/workbench/artwork/ArtworkPage.css'}
PREVIEW = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'e2e_test_scope.py'))['PREVIEW']


LAYERS = 'frontend/scripts/testing/test-layers.mjs'


# Vitest 不启动数据库，Playwright 用 ORM 建库。保留显式导入、外部读盘和未知输入。
OFFLINE_TOOLS = ('scripts/ops/install_database_governance_hook.sh',
                 'backend/alembic/squashed_versions/', 'backend/alembic/versions/',
                 'backend/scripts/maintenance/', 'backend/scripts/checks/',
                 'frontend/scripts/testing/performance/', 'scripts/ops/check_operating_rollups.sql')


def frontend_keys(tree, graph, identity, *, legacy=False, case_keys=None, legacy_common=False, legacy_env=False,
                  shared_inputs=None, prior_tools=False, legacy_scope=False):
    """依赖图确定静态引用，额外核验读盘和子进程调用。"""
    if not isinstance(graph['externalTests'], list):
        raise ValueError('缺少可校验的读盘清单')
    external = set(graph['externalTests'])
    if not external <= graph['deps'].keys():
        raise ValueError('读盘测试清单与选测范围不符')
    local = set(graph['local'])
    checks = VITEST_TOOLS if legacy_scope else {**VITEST_TOOLS, **SCOPED_CHECKS}
    fixtures = set() if legacy_scope else set(graph.get('fixtures', ()))
    if any(not p.startswith('tests/fixtures/') or p not in tree for p in fixtures):
        raise ValueError('夹具范围与候选树不符')
    auxiliary = {p for p in tree if non_runtime(p) or p in AUXILIARY_DOCS or p in checks
                 or p.startswith(('tests/e2e/', 'backend/app/'))
                 or p.startswith('scripts/ops/release/') and p.endswith('.py')
                 or p in {SELECTOR, 'scripts/ops/local_release.py', 'scripts/ops/release_warmup.py',
                          'frontend/scripts/testing/shared-ui-impact.mjs'}}
    preview = set() if legacy else PREVIEW.intersection(graph.get('preview', ()))
    if not legacy and DAILY_BROWSER in tree:
        auxiliary.add(DAILY_BROWSER)
    styles = set() if legacy else PREVIEW_STYLES.intersection(graph.get('styles', ()))
    scoped = set(graph.get('scoped', ())) - {LAYERS}
    api = set(graph.get('api', ()))
    if 'api' in graph:
        styles.update(graph.get('styles', ()))
    if not legacy_common and type_only_api(graph.get('_root'), tree):
        auxiliary.add(TYPE_ONLY_API)
    if not legacy_common and PERFORMANCE_GATE in tree:
        auxiliary.add(PERFORMANCE_GATE)
    if not legacy_env and _store['MIGRATION_ENV'] in tree:
        auxiliary.add(_store['MIGRATION_ENV'])
    if not prior_tools:
        auxiliary.update(p for p in tree if p.startswith(OFFLINE_TOOLS))
    excluded = local | fixtures | auxiliary | preview | styles | scoped | api
    common = {p: oid for p, oid in tree.items() if p not in excluded}
    if shared_inputs is not None:
        shared_inputs.update(common)
    shared = digest([identity, None, common])
    # Unknown external readers still depend on every auxiliary input. Registered
    # readers narrow their own scope through reader_digest below.
    tools = digest({p: tree[p] for p in auxiliary})
    if external:
        # 目录扫描依赖文件集合。读盘范围不明时，依赖图已把全部本地文件列入 deps。
        tools = digest([tools, sorted(local)])
    readers = {p: reader_digest(p, tree, auxiliary, local, tools) for p in external}
    # 规则专项通过 Python 子进程调用 select，不在 TS 导入图内。
    rule_test = SYSTEM_TESTS + 'test-changed.test.ts'
    if rule_test in graph['deps']:
        readers[rule_test] = digest([readers.get(rule_test), tree.get(SELECTOR)])
    for path, owner in checks.items():
        if path in tree and owner in graph['deps']:
            readers[owner] = digest([readers.get(owner), path, tree[path]])
    inputs = {}
    for p, files in graph['deps'].items():
        traced = graph.get('imports', {}).get(p)
        if traced is not None and (p not in external or p in READER_INPUTS):
            if not set(traced) <= local:
                raise ValueError('前端导入闭包包含未登记文件')
            files = set(traced)
            if p == SYSTEM_TESTS + 'mock-specifier.test.ts':
                files.update(f for f in local if f.startswith('tests/frontend/'))
            if p in {SYSTEM_TESTS + 'ui-guards.test.ts', SYSTEM_TESTS + 'test-changed.test.ts'}:
                files.update(f for f in local if f.startswith('frontend/'))
        for paths, field in ((preview, 'previewDeps'), (styles, 'styleDeps'), (api, 'apiDeps')):
            if paths:
                files = set(files) | paths.intersection(graph.get(field, {}).get(p, paths))
        if scoped:
            fallback = scoped
            if not prior_tools and p in external and p in READER_INPUTS:
                # 已登记的读盘范围由 reader_digest 校验，静态图给出的显式引用始终保留。
                fallback = scoped - auxiliary
            files = set(files) | scoped.intersection(graph.get('scopedDeps', {}).get(p, fallback))
        # 同名文件用于补齐未解析引用。已追踪到具体组件的测试不依赖同名页面壳。
        if traced is None:
            files = set(files).union(graph.get('mirrors', {}).get(p, ()))
        if fixtures:
            deps = graph.get('fixtureDeps', {}).get(p, fixtures) if p not in external else fixtures
            if not set(deps) <= fixtures:
                raise ValueError('夹具引用未登记')
            files = set(files).union(deps)
        inputs[p] = [shared, tree[p], digest({d: tree[d] for d in files}), readers.get(p)]
        split = graph.get('bodies', {}).get(p)
        if case_keys is not None and split and traced is not None and p not in external:
            base = digest([shared, p, split['common'], readers.get(p), {d: tree[d] for d in files if d != p}])
            case_keys[p] = {name: digest([base, name, body]) for name, body in split['cases'].items()}
    return {p: digest([p, values]) for p, values in inputs.items()}, inputs


def explain_misses(data, fingerprints, hits, label, diagnostics=None):
    previous = data.get('inputs') or {}
    counts, reasons = {}, {}
    for path in fingerprints.keys() - hits.keys():
        if path not in data['passed']:
            reason = (diagnostics or {}).get(path, '无通过记录')
        elif path not in previous:
            reason = '缺少输入明细'
        else:
            labels = (('公共输入', '业务依赖', '用例标题或位置', '规格或回调') if label == 'E2E'
                      else ('公共输入', '测试文件', '引用依赖', '工具或文档'))
            changes = _store['changed_fields'](dict(zip(labels, previous[path])), dict(zip(labels, fingerprints[path])))
            reason = '、'.join(changes) or '凭据不一致'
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


def migration_keys(root, commit, tree, identity, graph):
    # 旧版将 Alembic 入口放进所有 Vitest 键。外部读盘仍需核对实际输入。
    path = _store['MIGRATION_ENV']
    for oid in _store['migration_versions'](root, tree, commit):
        prior = frontend_keys({**tree, path: oid}, graph, identity, legacy_env=True)[0]
        if oid != tree[path]:
            for reader in graph['externalTests']:
                prefixes = READER_INPUTS.get(reader)
                if prefixes is None or path.startswith(prefixes):
                    prior.pop(reader, None)
        yield prior


def scheduling_keys(root, commit, tree, identity, graph, expected, parts=None):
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
            return browser_keys(root, prior, identity, expected, parts=parts)
        keys, _ = frontend_keys(prior, graph, identity)
        return {p: k for p, k in keys.items() if p not in graph['externalTests']
                and p in graph.get('imports', {}) and not changed.intersection(graph['deps'][p])}
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return {}


def style_keys(root, commit, tree, identity, graph, *, legacy=False, change=None):
    """只替换有引用图的业务样式，使用当前候选其余输入核对原通过指纹。"""
    styles = graph.get('styles', [])
    return prior_asset_keys(root, commit, tree, identity, graph, styles, graph.get('styleDeps', {}),
                            legacy=legacy, change=change)


def scoped_keys(root, commit, tree, identity, graph):
    """迁移曾把入口与巡检脚本计入公共输入的记录。无引用证明的文件只核对原键。"""
    # 同一提交可同时改接口、样式和预取入口。按同一个祖先重建全部旧公共输入。
    groups = [('scoped', 'scopedDeps')]
    formats = [graph]
    if 'api' in graph:
        groups.extend([('api', 'apiDeps'), ('styles', 'styleDeps')])
        formats.append({k: v for k, v in graph.items() if k != 'api'})
    paths = sorted({p for group, _ in groups for p in graph.get(group, ())})
    if not paths:
        return
    formats.append({k: v for k, v in formats[-1].items() if k != 'scoped'})
    for data in formats[1:]:
        yield frontend_keys(tree, data, identity)[0]
    deps = {test: {p for group, field in groups
                   for p in graph.get(field, {}).get(test, graph.get(group, ()))}
            for test in graph['deps']}
    # 排队合并时，最近一轮的文件记录可能尚未落盘。按实际祖先整组回查，不拼接不同版本。
    try:
        changes = subprocess.check_output(
            ['git', 'log', '--first-parent', '-4', '--format=%H', commit, '--', *paths],
            cwd=root, text=True, stderr=subprocess.DEVNULL, timeout=10).splitlines()
    except (OSError, subprocess.SubprocessError):
        return
    for change in changes:
        for data in formats:
            yield prior_asset_keys(root, commit, tree, identity, data, paths, deps, change=change)


def layer_changes(root, old, tree):
    """仅允许 fastTests 中显式文件项增删。执行代码、匹配表达式及其他分层均须一致。"""
    def parts(snapshot):
        oid = snapshot[LAYERS].split()[-1]
        source = subprocess.check_output(['git', 'cat-file', 'blob', oid], cwd=root, timeout=10, text=True)
        head, start, rest = source.partition('export const fastTests = [\n')
        body, end, tail = rest.partition('\n];')
        if not start or not end:
            raise ValueError('无法核验测试分层')
        entries = set()
        keep = []
        for line in body.splitlines():
            match = re.fullmatch(r'  "(tests/frontend/[\w./-]+\.test\.tsx?)",', line)
            if match:
                entries.add(match[1])
            else:
                keep.append(line)
        return (head, keep, tail), entries
    before, a = parts(old)
    after, b = parts(tree)
    if before != after:
        raise ValueError('测试分层执行逻辑发生变化')
    return a ^ b


def boot_keys(root, commit, tree, identity, graph):
    """生产入口构建不参与 Vitest。读盘、直接引用及导入图缺失的文件仍需补测。"""
    paths = ('frontend/public/boot-recovery.js', 'frontend/scripts/bootAssetsPlugin.ts')
    external = set(graph['externalTests'])
    dependencies = {p: deps for p, deps in graph.get('imports', {}).items()
                    if p not in external and p in deps and not set(paths).intersection(deps)}
    return prior_asset_keys(root, commit, tree, identity, graph, paths, dependencies)


def prior_asset_keys(root, commit, tree, identity, graph, paths, dependencies, *, legacy=False, change=None):
    if not paths:
        return {}
    try:
        change = change or subprocess.check_output(
            ['git', 'log', '--first-parent', '-1', '--format=%H', commit, '--', *paths],
            cwd=root, stderr=subprocess.DEVNULL, text=True, timeout=10).strip()
        if not re.fullmatch('[a-f0-9]{40}', change):
            return {}
        rows = subprocess.check_output(['git', 'ls-tree', '-rz', change + '^', '--', *paths],
                                       cwd=root, stderr=subprocess.DEVNULL, timeout=10)
        old = {p: meta for row in rows.decode().split('\0') if row for meta, p in [row.split('\t', 1)]}
        touched = {p for p in paths if tree.get(p) != old.get(p)}
        if not touched or any(not snapshot.get(p, '').startswith('100644 blob ')
                              for p in touched for snapshot in (tree, old)):
            return {}
        moved = layer_changes(root, old, tree) if LAYERS in touched else set()
        prior, _ = frontend_keys({**tree, **old}, graph, identity, legacy=legacy)
        return {test: prior[test] for test, deps in dependencies.items()
                if test in prior and test not in moved and not touched.intersection(deps)}
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        return {}


# 按已检查的接口调用链界定函数变化。未登记的函数及模块级改动保留原范围。
def reviewed_browser_keys(root, commit, tree, identity, expected, parts=None):
    scope = runpy.run_path(str(root / 'scripts/ops/e2e_test_scope.py'))
    contracts = {
        # 核心规格读取板块配置，改名写入由后端表单回归覆盖。保留建单和导入链路。
        'backend/app/business/shared/form_config/section_labels.py':
            ({'rename_form_section'}, scope['IMPORT_SPECS']),
        # 核心规格使用客户读写及可用性校验，客户合并写入独立验证。
        'backend/app/customers/profiles/customer_merge.py': ({'merge_customers'}, ()),
        'backend/app/settings/users/members/deactivation.py':
            ({'process_deactivation'}, scope['AUTH_SPECS']),
        'backend/app/business/orders/editing/event_writes.py':
            ({'apply_event_edits', '_apply_event_form_extra', '_apply_rebate_edit'}, scope['ORDER_SPECS']),
    }
    proof = runpy.run_path(str(Path(__file__).with_name('backend_evidence.py')))['changed_functions']

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=15, stderr=subprocess.DEVNULL)

    try:
        revisions = git('rev-list', '--first-parent', '-5', commit).decode().splitlines()[1:]
        candidates = {}
        for rev in revisions:
            rows = git('ls-tree', '-rz', rev, '--', *contracts).decode().split('\0')
            snapshot = dict(row.split('\t', 1)[::-1] for row in rows if row)
            if not any(snapshot.get(path) != tree.get(path) for path in contracts):
                continue
            prior, excluded = {}, set()
            for path, (functions, specs) in contracts.items():
                before, after = snapshot.get(path, ''), tree.get(path, '')
                if before == after or not all(meta.startswith('100644 blob ') for meta in (before, after)):
                    continue
                pair = before, after
                if pair not in candidates:
                    old, new = (git('cat-file', 'blob', meta.split()[-1]) for meta in pair)
                    delta = proof(old, new)
                    candidates[pair] = bool(delta and delta[0] and delta[0] <= functions and not delta[1])
                if candidates[pair]:
                    prior[path] = before
                    excluded.update(specs)
            if prior:
                eligible = {key: row for key, row in expected.items() if 'tests/e2e/' + row[0][0] not in excluded}
                yield browser_keys(root, {**tree, **prior}, identity, eligible, parts=parts)
    except (OSError, ValueError, SyntaxError, RecursionError, subprocess.SubprocessError):
        return


def shared_browser_keys(root, commit, tree, identity, expected, parts=None):
    """只替换共享模块的旧对象。每条未受影响的规格仍须匹配其他全部输入和原始通过记录。"""
    try:
        scope = runpy.run_path(str(Path(__file__).parents[1] / 'e2e_test_scope.py'))
        installment, sale = scope['INSTALLMENT_SHARED'], scope['SALE_SHARED']
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=root, timeout=15, stderr=subprocess.DEVNULL,
                                           text=True).strip()
        change = git('log', '--first-parent', '-1', '--format=%H', commit, '--', installment, sale)
        if not re.fullmatch('[a-f0-9]{40}', change):
            return {}
        base = change + '^'
        prior = tree.copy()
        affected, cases = set(), {}
        queries = []
        for path in (installment, sale):
            old = git('ls-tree', base, '--', path).partition('\t')[0]
            if old == tree.get(path, ''):
                continue
            if not old.startswith('100644 blob ') or not tree.get(path, '').startswith('100644 blob '):
                return {}
            if path == installment:
                queries = git('diff', '--name-only', '--no-renames', base, commit, '--',
                              'backend/app/business/installments/queries/').splitlines()
                selected = scope['installment_scope'](root, base, commit, [path, *queries])
                if not selected:
                    return {}
                cases = selected.get('cases', {})
                callers, specs = selected['callers'], selected['specs']
            else:
                callers = scope['shared_callers'](root, base, commit, path)
                if not callers:
                    return {}
                if not set(callers) <= scope['SALE_REPORTS']:
                    return {}
                specs = scope['TRADE_SPECS']
                for spec in specs:
                    cases.pop(spec, None)
            print(f'E2E {Path(path).stem} 调用方 ' + '、'.join(callers), flush=True)
            affected.update(specs)
            prior[path] = old
        if not affected:
            return {}
        if cases:
            for query in queries:
                previous = git('ls-tree', base, '--', query).partition('\t')[0]
                if not previous.startswith('100644 blob ') or not tree[query].startswith('100644 blob '):
                    return {}
                prior[query] = previous
        old_keys = browser_keys(root, prior, identity, expected, parts=parts)
        hits = {}
        for key, (loc, _) in expected.items():
            spec = 'tests/e2e/' + loc[0]
            if spec not in affected or spec in cases and loc[1] not in cases[spec]:
                hits[digest(key)] = old_keys[digest(key)]
        return hits
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        return {}


def previous_notification_keys(root, commit, tree, identity, expected, parts, current):
    """Rebuild old browser keys only for cases unchanged under today's dependency mapping."""
    try:
        ancestors = subprocess.check_output(['git', 'rev-list', '--first-parent', '-5', commit],
                                            cwd=root, text=True, timeout=10).splitlines()[1:]
        for ancestor in ancestors:
            listing = subprocess.check_output(['git', 'ls-tree', '-rz', ancestor], cwd=root, timeout=15)
            prior = {p: meta for row in listing.decode().split('\0') if row
                     for meta, p in [row.split('\t', 1)]}
            if not prior.keys() <= tree.keys():
                continue
            if any(prior.get(path) != tree.get(path) for path in
                   ('tests/config/catalog.py', 'scripts/ops/e2e_test_scope.py',
                    'frontend/scripts/testing/e2e-case-impact.mjs')):
                continue
            stable = browser_keys(root, prior, identity, expected, parts=parts)
            old = browser_keys(root, prior, identity, expected, parts=parts,
                               legacy_common=True, legacy_selection=True)
            unchanged = {}
            for key, (location, _) in expected.items():
                index = digest(key)
                spec = 'tests/e2e/' + location[0]
                if (tree.get(spec) == prior.get(spec) and index in stable
                        and stable[index] == current.get(index)):
                    unchanged[index] = old[index]
            if unchanged:
                yield unchanged
    except (OSError, UnicodeError, KeyError, ValueError, subprocess.SubprocessError):
        return


def added_audit_labels(before, after):
    """只允许给审计字典增加字面量，已有项、其他导出和初始化顺序必须完全相同。"""
    start = 'export const AUDIT_ACTION_LABEL: Record<string, string> = {'
    prefix, found, rest = before.partition(start)
    block, end, suffix = rest.partition('\n};')
    if not found or not end or not after.startswith(prefix + start) or not after.endswith(end + suffix):
        return False
    changed = after[len(prefix + start):-len(end + suffix)]
    original = block.splitlines()
    seen = set()
    for line in changed.splitlines():
        if not line:
            continue
        match = re.fullmatch(r'  ([A-Z][A-Z_0-9]*): "[^"\\]+",', line)
        if not match or match[1] in seen:
            return False
        seen.add(match[1])
    return len(changed) > len(block) and [s for s in changed.splitlines() if s in original] == original


def ancillary_trees(root, commit, tree):
    """仅回查文档、独立性能入口和审计字典。测试执行脚本和业务依赖仍用当前树。"""
    package, labels = 'frontend/package.json', 'frontend/src/shared/lib/labels.ts'
    paths = ['AGENTS.md', '.agents/skills/erp-performance-audit/SKILL.md',
             PERFORMANCE_GATE, TYPE_ONLY_API, package, labels]

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, text=True, timeout=10,
                                       stderr=subprocess.DEVNULL)

    for rev in git('log', '--first-parent', '-4', '--format=%H', commit, '--', *paths).splitlines():
        rows = git('ls-tree', '-z', rev + '^', '--', *paths)
        old = {p: meta for row in rows.split('\0') if row for meta, p in [row.split('\t', 1)]}
        changed = {p for p in paths if tree.get(p) != old.get(p)}
        if not changed or not all(t.get(p, '').startswith('100644 blob ') for t in (tree, old) for p in changed):
            continue
        if package in changed:
            def manifest(ref):
                value = json.loads(git('show', ref + ':' + package))
                value['scripts'].pop('perf:install', None)
                return value
            if manifest(rev + '^') != manifest(commit):
                continue
        if labels in changed and not added_audit_labels(git('show', rev + '^:' + labels), git('show', commit + ':' + labels)):
            continue
        if TYPE_ONLY_API in changed and not all(type_only_api(root, snapshot)
                                                for snapshot in (tree, {**tree, **old})):
            continue
        yield {**tree, **old}, labels in changed


def legacy_frontend_scopes(root, commit, tree, graph, identity):
    """旧版把工具与夹具计入公共输入。只按真实祖先重算，保留每个实际调用方的变化。"""
    yield frontend_keys(tree, graph, identity, legacy_scope=True)[0]
    fixtures = set(graph.get('fixtures', ()))
    paths = fixtures | SCOPED_CHECKS.keys()
    if not paths.intersection(tree):
        return
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, text=True, timeout=10,
                                       stderr=subprocess.DEVNULL)
    try:
        revisions = git('log', '--first-parent', '--format=%H', '-4', commit, '--', *sorted(paths))
        for rev in revisions.splitlines():
            rows = git('ls-tree', '-rz', rev + '^', '--', *sorted(paths))
            old = {p: meta for row in rows.split('\0') if row for meta, p in [row.split('\t', 1)]}
            changed = {p for p in paths if tree.get(p) != old.get(p)}
            if not changed or any(p not in tree or not tree[p].startswith('100644 blob ') for p in changed):
                continue
            prior = {p: v for p, v in tree.items() if p not in changed}
            prior.update(old)
            blocked = {SCOPED_CHECKS[p] for p in changed if p in SCOPED_CHECKS}
            candidates = frontend_keys(prior, graph, identity, legacy_scope=True)[0]
            yield {p: v for p, v in candidates.items()
                   if p not in blocked and p not in graph['externalTests']
                   and p in graph.get('imports', {})
                   and changed.isdisjoint(graph.get('fixtureDeps', {}).get(p, fixtures))}
    except (OSError, ValueError, subprocess.SubprocessError):
        return


def previous_web_hits(cache, receipt, keys, tree, identity, graph, expected, parts, diagnostics=None):
    """用当前环境逐日重算旧键。旧凭据只读，当前轮已有记录时不覆盖失败或撤回结果。"""
    calendar = getattr(cache, 'backend_calendar', {})
    if not calendar.get('previous'):
        return {}
    if receipt.exists():
        # 当日撤回或尚未完成的文件只能诊断来源，不能用昨天的结果抵扣。
        if diagnostics is not None and expected is None:
            current = read_results(receipt)
            missing = keys.keys() - current['passed'].keys() if current else set()
            if missing:
                for env in calendar['previous']:
                    path = receipt.with_name(digest([*identity[:2], env, identity[3]]) + '.json')
                    if path.exists():
                        prior = read_results(path)
                        if prior:
                            for p in missing & prior['passed'].keys():
                                diagnostics[p] = '仅有跨日记录，当日未验证'
                        break
        return {}
    root, browser = cache.root, expected is not None
    hits = {}
    try:
        if browser:
            specs = sorted({'tests/e2e/' + loc[0] for loc, _ in expected.values()})
            dates = json.loads(subprocess.check_output(
                ['node', str(Path(__file__).resolve().parents[3] / GRAPH_TOOL), str(root), '--warm-case-calendar'],
                cwd=root, input=json.dumps(specs), text=True, timeout=30))
            eligible = set()
            for k, (loc, _) in expected.items():
                spec = 'tests/e2e/' + loc[0]
                if (spec in dates and loc[1] not in dates[spec]
                        and str(loc[1]) in parts.get(spec, {}).get('lines', {})):
                    eligible.add(digest(k))
        else:
            eligible = set(graph.get('calendarFree', ())) & graph.get('imports', {}).keys()
            eligible -= set(graph['externalTests']) - READER_INPUTS.keys()
        if not eligible and diagnostics is None:
            return {}
        for env in calendar['previous']:
            prior = [*identity[:2], env, identity[3]]
            path = receipt.with_name(digest(prior) + '.json')
            if not path.exists():
                continue
            saved = read_results(path)
            if not saved:
                return {}

            def match(candidate, allowed):
                checks = (browser_keys(root, candidate, prior, expected, parts=parts) if browser
                          else frontend_keys(candidate, graph, prior)[0])
                for p in allowed & keys.keys() & saved['passed'].keys():
                    if checks[p] == saved['passed'][p]:
                        hits[p] = keys[p]

            match(tree, eligible)
            if not browser and (eligible & saved['passed'].keys()) - hits.keys():
                for candidate in legacy_frontend_scopes(root, cache.context['commit'], tree, graph, prior):
                    for p in eligible & keys.keys() & candidate.keys():
                        if saved['passed'].get(p) == candidate[p]:
                            hits[p] = keys[p]
            if diagnostics is not None and not browser:
                for p in (keys.keys() & saved['passed'].keys()) - hits.keys():
                    diagnostics[p] = '跨日依赖未排除' if p not in eligible else '跨日输入变化'
            if (eligible & saved['passed'].keys()) - hits.keys():
                for candidate, audit in ancillary_trees(root, cache.context['commit'], tree):
                    allowed = eligible - hits.keys()
                    if browser and audit:
                        allowed -= {digest(k) for k, (loc, _) in expected.items()
                                    if re.search(r'audit|审计|操作日志|ui-matrix', ' '.join(map(str, loc)), re.I)}
                    if not browser and audit:
                        allowed -= set(graph.get('auditTests', eligible))
                    if allowed:
                        match(candidate, allowed)
            return hits
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(f'跨日记录部分输入无法核验：{error}', flush=True)
    return hits


def previous_tool_trees(root, commit, tree):
    """跨排队提交重建旧公共键。只取真实的工具组合，工具增删时不迁移。"""
    current = {p: meta for p, meta in tree.items() if p.startswith(OFFLINE_TOOLS)}
    if not current:
        return
    seen = {digest(current)}
    try:
        changes = subprocess.check_output(
            ['git', 'log', '--first-parent', '--format=%H', f'-{EvidenceHistory.limit}', commit,
             '--', *OFFLINE_TOOLS], cwd=root, text=True, stderr=subprocess.DEVNULL, timeout=10)
        for sha in changes.splitlines():
            rows = subprocess.check_output(['git', 'ls-tree', '-rz', sha + '^', '--', *OFFLINE_TOOLS],
                                           cwd=root, timeout=15, stderr=subprocess.DEVNULL)
            old = {p: meta for entry in rows.decode().split('\0') if entry
                   for meta, p in [entry.split('\t', 1)] if p.startswith(OFFLINE_TOOLS)}
            if old.keys() != current.keys():
                break
            key = digest(old)
            if key not in seen and all(v.startswith(('100644 blob ', '100755 blob ')) for v in old.values()):
                seen.add(key)
                yield {**tree, **old}
    except (OSError, ValueError, subprocess.SubprocessError):
        return


def run_web(cache, module, title, cwd, args, env, runner, check, *, preview=False, collected=None):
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
            expected = collected if preview else evidence['collect'](targets, directory / 'list.json', env)
            if not expected:
                raise ValueError('核心用例清单为空')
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
            graph = subprocess.check_output(['node', str(Path(__file__).resolve().parents[3] / GRAPH_TOOL),
                                             str(root), '--warm-dependencies'], cwd=root, env=env,
                                            input=json.dumps(sorted(files)), text=True, timeout=60)
            data = json.loads(graph)
            data['_root'] = str(root)
            if data['deps'].keys() != files:
                raise ValueError('依赖图缺少测试')
            catalog = Path(__file__).resolve().parents[3] / 'tests/config/catalog.py'
            if (root / 'tests/config/catalog.py').is_file():
                index = runpy.run_path(str(catalog))['AssociationIndex'](root)
                data['mirrors'] = index.mirror_dependencies(data['local'], files)
            case_keys = {}
            keys, fingerprints = frontend_keys(tree, data, identity, case_keys=case_keys)
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError) as exc:
        print(f'{title}凭据无法核对，执行原计划：{exc}', flush=True)
        return runner(cwd, args, env)
    receipt = module.shared_directory() / 'web-results' / (digest(identity) + '.json')
    paths = ({digest(k): 'tests/e2e/' + loc[0] for k, (loc, _) in expected.items()} if browser
             else {p: p for p in keys})

    def unaffected_keys():
        if not browser:
            yield from legacy_frontend_scopes(root, ctx['commit'], tree, data, identity)
        # 父树中工具增删可能改变导入闭包。只回查文件集合一致的旧格式。
        for prior in previous_tool_trees(root, ctx['commit'], tree):
            def recompute(legacy_tools, prior=prior):
                if browser:
                    return browser_keys(root, prior, identity, expected, parts=parts, prior_tools=legacy_tools)
                return frontend_keys(prior, data, identity, prior_tools=legacy_tools)[0]
            checked = recompute(False)
            yield {k: v for k, v in recompute(True).items() if checked.get(k) == keys.get(k)}
        # 升级时只接受按当前候选完整输入重新计算后仍匹配的旧记录。
        if browser:
            yield browser_keys(root, tree, identity, expected, parts=parts, prior_tools=True)
            yield browser_keys(root, tree, identity, expected, parts=parts, training=False)
            yield browser_keys(root, tree, identity, expected, parts=parts, legacy=True)
            for prior, audit in ancillary_trees(root, ctx['commit'], tree):
                yield browser_keys(root, prior, identity, expected, parts=parts,
                                   legacy_common=True, legacy_selection=True)
            # 旧版将 Vitest 引用图脚本计入 Playwright 公共键。仅回查该脚本上个对象。
            try:
                last = subprocess.check_output(['git', 'log', '--first-parent', '-1', '--format=%H',
                                                ctx['commit'], '--', GRAPH_TOOL], cwd=root, text=True, timeout=10).strip()
                if re.fullmatch('[a-f0-9]{40}', last):
                    old = subprocess.check_output(['git', 'ls-tree', last + '^', '--', GRAPH_TOOL], cwd=root,
                                                  text=True, stderr=subprocess.DEVNULL, timeout=10).partition('\t')[0]
                    if old.startswith('100644 blob ') and tree.get(GRAPH_TOOL, '').startswith('100644 blob '):
                        yield browser_keys(root, {**tree, GRAPH_TOOL: old}, identity, expected, parts=parts, legacy=True)
            except (OSError, subprocess.SubprocessError):
                pass
            yield from reviewed_browser_keys(root, ctx['commit'], tree, identity, expected, parts)
            yield shared_browser_keys(root, ctx['commit'], tree, identity, expected, parts)
            yield from previous_notification_keys(root, ctx['commit'], tree, identity,
                                                  expected, parts, keys)
        else:
            yield frontend_keys(tree, data, identity, prior_tools=True)[0]
            yield from migration_keys(root, ctx['commit'], tree, identity, data)
            yield from scoped_keys(root, ctx['commit'], tree, identity, data)
            yield boot_keys(root, ctx['commit'], tree, identity, data)
            yield frontend_keys(tree, data, identity, legacy=True)[0]
            for prior, audit in ancillary_trees(root, ctx['commit'], tree):
                yield frontend_keys(prior, data, identity, legacy_common=True)[0]
            # 分批选测后每个文件的最后一次通过可能来自不同提交。始终与当前树比较累计差异。
            styles = data.get('styles', [])
            if styles:
                try:
                    history = subprocess.check_output(
                        ['git', 'log', '--first-parent', '-4', '--format=%H', ctx['commit'], '--', *styles],
                        cwd=root, text=True, stderr=subprocess.DEVNULL, timeout=10).splitlines()
                except (OSError, subprocess.SubprocessError):
                    history = []
                for change in history:
                    for legacy in (False, True):
                        yield style_keys(root, ctx['commit'], tree, identity, data, legacy=legacy, change=change)
        yield scheduling_keys(root, ctx['commit'], tree, identity, data, expected, parts)

    diagnostics = {}
    previous = previous_web_hits(cache, receipt, keys, tree, identity, data, expected, parts, diagnostics)

    if preview:
        return _consume(receipt, keys, fingerprints, module, unaffected_keys, browser, paths,
                        preview=True, previous=previous, diagnostics=diagnostics)
    if previous:
        check()
        with locked(receipt):
            if not receipt.exists():
                module.atomic_json(receipt, {'passed': previous, 'digest': digest(previous),
                                             'inputs': {p: fingerprints[p] for p in previous}})
                print(f'{title}跨日核验复用 {len(previous)}', flush=True)
    hits = consume(receipt, keys, fingerprints, module=module, browser=browser, paths=paths,
                   unaffected=unaffected_keys, diagnostics=diagnostics)
    label = 'E2E 用例' if browser else title + '文件'
    print(f'{label}：复用 {len(hits)}，执行 {len(keys)-len(hits)}，共 {len(keys)}', flush=True)
    if hits.keys() == keys.keys():
        check()
        save(module, receipt, hits, fingerprints)
        return []
    if browser:
        return run_cases(module, receipt, keys, hits, expected, evidence, directory, cwd, args, env, runner, check, fingerprints)

    if env.get('HEIJIN_COMMIT_WARMUP') == '1' and case_keys:
        plan = directory / 'vitest-cases.json'
        folder = receipt.parent / 'vitest-cases'
        rows = {}
        for path in keys.keys() - hits.keys():
            if path not in case_keys:
                continue
            record = folder / (digest(path) + '.json')
            old = (read_results(record) or {}).get('passed', {})
            rows[path] = {'keys': case_keys[path], 'reuse': [name for name, key in case_keys[path].items()
                                                           if old.get(name) == key]}
        if rows:
            module.atomic_json(plan, rows)
            env = dict(env, HEIJIN_VITEST_CASES=str(plan))
    return run_frontend(cache, module, receipt, keys, hits, fingerprints, directory,
                        full, cwd, args, env, runner, check)


def execute(runner, check, cwd, args, env):
    """测试失败仍核对局部通过证据。进程异常或快照变化时停止写入。"""
    result = None
    failure = None
    try:
        result = runner(cwd, args, env)
    except subprocess.CalledProcessError as exc:
        if exc.returncode != 1:
            raise
        failure = exc
    check()
    return result, failure


def run_frontend(cache, module, receipt, keys, hits, fingerprints, directory, full, cwd, args, env, runner, check):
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
        args = [*args, '--reporter=default', f'--reporter={cache.root}/frontend/scripts/testing/warm-reporter.mjs']
    result, failure = execute(runner, check, cwd, args, env)
    passed = set()
    for name in ('fast', 'quick', 'react', 'react-deep', 'layers') if full else ('selected',):
        report = directory / (name + '.json')
        if report.exists():
            rows = json.loads(report.read_text())
            if not isinstance(rows, list) or not all(isinstance(p, str) for p in rows):
                raise ValueError('前端文件报告无效')
            reported = set(rows)
            if len(rows) != len(reported) or not reported <= keys.keys():
                raise ValueError('前端文件报告包含重复或计划外路径')
            if name == 'layers':
                # 整层摘要含缓存命中项，仅用于核对，不能替代逐文件报告。
                if not reported <= passed | hits.keys():
                    raise ValueError('前端分层摘要缺少文件证据')
                continue
            if reported & passed or reported & hits.keys():
                raise ValueError('前端文件重复执行')
            passed.update(rows)
    pending = _store['pending_targets'](keys, hits)
    if not failure and not marker.exists():
        try:
            _store['verify_execution'](pending, passed)
        except ValueError as error:
            raise subprocess.CalledProcessError(1, args) from error
    if env.get('HEIJIN_VITEST_CASES'):
        plans = json.loads(Path(env['HEIJIN_VITEST_CASES']).read_text())
        seen = set()
        for report in directory.glob('*.json.cases'):
            for path, names in json.loads(report.read_text()).items():
                if path in seen or path not in plans or not isinstance(names, list) or len(names) != len(set(names)):
                    raise ValueError('前端用例清单不符')
                seen.add(path)
                valid = {name: plans[path]['keys'][name] for name in names}
                module.atomic_json(receipt.parent / 'vitest-cases' / (digest(path) + '.json'),
                                   {'passed': valid, 'digest': digest(valid)})
    verified = {**hits, **{p: keys[p] for p in passed}}
    if marker.exists():
        failure = failure or subprocess.CalledProcessError(1, args)
        print(f'前端交接：已验证 {len(verified)}，待验证 {len(keys)-len(verified)}', flush=True)
    if not failure or verified.keys() < keys.keys():
        save(module, receipt, verified, fingerprints)
    if failure:
        raise failure
    return result


def browser_parts(root, tree):
    specs = {p for p in tree if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
    return json.loads(subprocess.check_output(
        ['node', 'frontend/scripts/testing/e2e-case-impact.mjs', '--warm-keys'], cwd=root,
        input=json.dumps(sorted(specs)), text=True, timeout=30))


@lru_cache(maxsize=4096)
def e2e_source_reads_performance_gate(root, path, meta):
    try:
        if re.fullmatch(r'100644 blob [a-f0-9]{40}', meta):
            source = subprocess.check_output(['git', 'cat-file', 'blob', meta.rsplit(' ', 1)[-1]],
                                             cwd=root, timeout=10, text=True)
        else:
            source = (Path(root) / path).read_text()
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return True
    return 'performance_gate' in source


def browser_reads_performance_gate(root, tree):
    sources = (p for p in tree if p.startswith('tests/e2e/') or p == 'frontend/playwright.config.ts')
    return any(e2e_source_reads_performance_gate(str(root), p, tree[p]) for p in sources
               if p.endswith(('.ts', '.tsx', '.js', '.jsx', '.mjs', '.py')))


def browser_tool_callers(root, tree):
    # 后端业务可能延迟导入维护工具。沿调用方选测，未能定位读取方时保留公共依赖。
    callers = {}
    for path in tree:
        if not path.endswith(('.py', '.ts', '.mjs', '.tsx', '.js')) or not path.startswith(
                ('backend/app/', 'tests/e2e/', 'frontend/playwright.config.', 'backend/scripts/e2e_db.')):
            continue
        try:
            source = (root / path).read_text()
            if path.endswith('.py') and any(x in source for x in ('alembic', 'maintenance', 'checks', 'performance', 'rollups')):
                parsed = ast.parse(source)
                if ast.get_docstring(parsed) is not None:
                    parsed.body.pop(0)
                source = ast.unparse(parsed)
        except (OSError, SyntaxError, UnicodeError):
            return None
        for prefix in OFFLINE_TOOLS:
            fragment = prefix.removeprefix('backend/').removeprefix('frontend/').rstrip('/')
            if fragment in source or fragment.replace('/', '.') in source:
                callers.setdefault(prefix, set()).add(path)
    return callers


def browser_keys(root, tree, identity, expected, *, fingerprints=None, parts=None,
                 legacy=False, training=True, legacy_common=False, legacy_selection=False, prior_tools=False, shared_inputs=None):
    specs = {p for p in tree if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
    scope = runpy.run_path(str(root / 'scripts/ops/e2e_test_scope.py'))
    select = scope['select']
    shared, scoped = {}, {p: {} for p in specs}
    tools = None if prior_tools or not any(p.startswith(OFFLINE_TOOLS) for p in tree) else browser_tool_callers(root, tree)
    uses_performance_gate = browser_reads_performance_gate(root, tree) if not legacy_common else True
    for path, oid in tree.items():
        if not legacy_common and ((path == PERFORMANCE_GATE and not uses_performance_gate) or
                                  path == TYPE_ONLY_API and type_only_api(root, tree)):
            continue
        # 按当前选择器重算业务映射。执行器、配置、规格正文和回调仍独立核验。
        if not legacy and path in {DAILY_BROWSER, GRAPH_TOOL}:
            continue
        if (path in specs or path in VITEST_TOOLS or path in AUXILIARY_DOCS or non_runtime(path)
                or path.startswith(('tests/frontend/', 'docs/testing/', 'tests/backend/unit/system/'))
                or path in BROWSER_TOOLS):
            continue
        if tools is not None and path.startswith(OFFLINE_TOOLS):
            callers = tools.get(next(prefix for prefix in OFFLINE_TOOLS if path.startswith(prefix)), set())
            if not callers:
                continue
            if all(p.startswith('backend/app/') for p in callers):
                mode, consumers = select(sorted(callers), False, legacy=legacy, training=training,
                                         legacy_notifications=legacy_selection)
                if mode == 'selected' and set(consumers) <= specs:
                    for spec_path in consumers:
                        scoped[spec_path][path] = oid
                    continue
        if path.startswith(('backend/app/', 'frontend/src/', 'frontend/H5/')):
            mode, consumers = select([path], False, legacy=legacy, training=training,
                                     legacy_notifications=legacy_selection)
            if mode == 'selected' and set(consumers) <= specs:
                for spec_path in consumers:
                    scoped[spec_path][path] = oid
                continue
        shared[path] = oid
    if shared_inputs is not None:
        shared_inputs.update(shared)
    common = digest([identity, None, shared])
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
    pending_ids = _store['pending_targets'](keys, hits)
    pending = {k: v for k, v in expected.items() if digest(k) in pending_ids}
    _store['verify_execution'](pending_ids, [digest(k) for k in pending])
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
    result, failure = execute(runner, check, cwd, args, env)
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
