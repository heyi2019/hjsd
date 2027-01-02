"""只读比较两个 Git 树在相同环境下的测试指纹，不读写通过凭据。"""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def snapshot(root, revision):
    tree = {p: meta for row in git('ls-tree', '-rz', revision).split('\0') if row
            for meta, p in [row.split('\t', 1)]}
    # 临时索引只指向本次快照，部分暂存时不读取工作区版本。
    root.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
    env['GIT_INDEX_FILE'] = str(root.parent / (root.name + '.index'))
    for args in (['read-tree', revision], ['checkout-index', '--all', '--prefix=' + str(root) + '/']):
        subprocess.run(['git', *args], cwd=ROOT, env=env, check=True)
    (root / 'node_modules').symlink_to(ROOT / 'node_modules')
    subprocess.run(['git', 'init', '-q'], cwd=root, env=env, check=True)
    (root / '.git/objects/info/alternates').write_text(git('rev-parse', '--path-format=absolute', '--git-path', 'objects') + '\n')
    return tree


def inspect_tree(root, tree, rules):
    backend = runpy.run_path(str(rules / 'backend_evidence.py'))
    web = runpy.run_path(str(rules / 'web_evidence.py'))
    identity = ['后端全量', 'same', 'same', {}]
    files = {p for p in tree if p.startswith('tests/backend/') and Path(p).match('test_*.py')}
    keys = backend['proofs'](root, tree, files, identity, 'neutral', migrations={}, case_migrations={})
    backend['isolate_migrations'](root, tree, identity, 'neutral', keys, {})
    yield '后端', keys, backend['runtime_inputs'](root, tree, identity)
    files = {p for p in tree if re.fullmatch(r'tests/frontend/.*\.(test|spec)\.tsx?', p)}
    graph = json.loads(subprocess.check_output(
        ['node', 'frontend/scripts/testing/shared-ui-impact.mjs', str(root), '--warm-dependencies'],
        cwd=root, input=json.dumps(sorted(files)), text=True, timeout=60))
    if graph['deps'].keys() != files:
        raise ValueError('前端依赖图不完整')
    catalog = runpy.run_path(str(root / 'tests/config/catalog.py'))['AssociationIndex'](root)
    graph.update(_root=str(root), mirrors=catalog.mirror_dependencies(graph['local'], files))
    shared = {}
    _, inputs = web['frontend_keys'](tree, graph, 'same', shared_inputs=shared)
    yield '前端', {p: dict(zip(('公共输入', '测试文件', '引用依赖', '外部读取'), v)) for p, v in inputs.items()}, shared
    # 独立收集配置没有 webServer，不启动任何服务或访问数据库。
    config = root / 'frontend/list-only.config.mjs'
    config.write_text(r'''export default {testDir:"../tests/e2e", projects:[{name:"chromium",grep:/@core\b/}]};''')
    report = subprocess.check_output([str(root / 'node_modules/.bin/playwright'), 'test', '--list', '-c', str(config),
                                      '--grep', '@core', '--reporter=json'], cwd=root / 'frontend',
                                     text=True, timeout=60)
    cases = runpy.run_path(str(rules / 'browser_evidence.py'))['cases'](json.loads(report))
    shared, parts = {}, {}
    web['browser_keys'](root, tree, 'same', cases, fingerprints=parts, shared_inputs=shared)
    yield 'E2E', {json.dumps(k, ensure_ascii=False): dict(zip(('公共输入', '业务依赖', '位置', '正文'),
                  parts[web['digest'](k)])) for k in cases}, shared


def compare(previous, current, changes):
    label, old, before = previous
    name, keys, after = current
    if label != name or not keys:
        raise ValueError('无法核对测试清单')
    common = sorted(p for p in before.keys() | after.keys() if before.get(p) != after.get(p))
    missing = {p: sorted(k for k in v.keys() | old[p].keys() if v.get(k) != old[p].get(k))
               if p in old else ['新增'] for p, v in keys.items() if v != old.get(p)}
    if name != 'E2E':
        omitted = sorted((changes & keys.keys()) - missing.keys())
        if omitted:
            raise ValueError(f'修改的测试未纳入补测 {omitted}')
    reasons = Counter(k for values in missing.values() for k in values)
    alert = ' 大面积失效' if len(missing) * 2 >= len(keys) else ''
    print(f'{name} 可复用上限 {len(keys)-len(missing)}/{len(keys)}，需核验 {len(missing)}{alert}，'
          f'差异 {dict(reasons)}，公共输入变化 {common}', flush=True)
    return missing


def project(root, tree, algorithm, rules):
    # 只缓存诊断数据，不能给预热或发布签发通过记录。
    cache = ROOT / 'outputs/local-release/replay'
    key = hashlib.sha256(json.dumps([algorithm, tree], sort_keys=True).encode()).hexdigest()
    path = cache / (key + '.json')
    if path.is_file():
        try:
            rows = json.loads(path.read_text())
            if [row[0] for row in rows] == ['后端', '前端', 'E2E']:
                return rows
        except (ValueError, OSError, TypeError, IndexError, KeyError):
            pass
    rows = list(inspect_tree(root, tree, rules))
    cache.mkdir(exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(dir=cache, mode='w', delete=False) as stream:
        json.dump(rows, stream, ensure_ascii=False)
    Path(stream.name).replace(path)
    return rows


def associations(root, changes):
    catalog = runpy.run_path(str(root / 'tests/config/catalog.py'))['AssociationIndex'](root)
    codes = catalog.features_for(changes)
    for layer in ('backend', 'frontend', 'e2e'):
        linked = catalog.linked(layer, codes)
        if layer == 'frontend':
            linked.update(catalog.mirrors(changes))
        print(f'{layer} 元数据关联 {len(linked)} 个文件')
    for path in sorted(changes):
        if path.startswith(('backend/app/', 'frontend/src/', 'frontend/H5/')) and not (
                catalog.features_for([path]) or catalog.mirrors([path])):
            print('需核对测试关联', path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base', nargs='?', default='HEAD')
    parser.add_argument('target', nargs='?')
    parser.add_argument('--report', type=Path)
    args = parser.parse_args()
    base = git('rev-parse', '--verify', args.base + '^{tree}')
    target = git('rev-parse', '--verify', args.target + '^{tree}') if args.target else git('write-tree')
    for key in list(os.environ):
        if key.startswith('GIT_'):
            os.environ.pop(key)
    if base == target:
        return
    with tempfile.TemporaryDirectory() as folder:
        a, b = Path(folder).resolve() / 'before', Path(folder).resolve() / 'after'
        old, new = snapshot(a, base), snapshot(b, target)
        changes = {p for p in old.keys() | new.keys() if old.get(p) != new.get(p)}
        if not args.target:
            checks = ['check_file_names']
            if any(p.startswith(('backend/app/', 'backend/scripts/checks/')) for p in changes):
                checks += ['check_shared_layer', 'check_no_cycles']
            for check in checks:
                subprocess.run([sys.executable, f'backend/scripts/checks/{check}.py'], cwd=b, check=True)
            associations(b, changes)
        print('预热预判按同环境、基准全通过计算，实际命中以预热凭据为准')
        results = {}
        # 本地钩子已安装、暂存树还没有回放入口时，使用与入口配套的规则。
        rules = HERE if args.target or 'scripts/ops/release/warm_replay.py' not in new else b / 'scripts/ops/release'
        algorithm = hashlib.sha256(b''.join(p.read_bytes() for p in sorted(rules.glob('*.py')))).hexdigest()
        with ProcessPoolExecutor(max_workers=2) as pool:
            prior = pool.submit(project, a, old, algorithm, rules)
            latest = pool.submit(project, b, new, algorithm, rules)
            for previous, current in zip(prior.result(), latest.result(), strict=True):
                results[current[0]] = compare(previous, current, changes)
        if not args.target and any(p.startswith(('scripts/ops/release/', 'tests/config/', 'backend/run_regression.py',
                                                 'scripts/ops/ci_test_scope.py', 'frontend/scripts/testing/e2e-case-impact',
                                                 'frontend/scripts/testing/shared-ui-impact',
                                                 'scripts/ops/e2e_test_scope')) for p in changes):
            if subprocess.run(['git', 'rev-parse', '--verify', '-q', 'HEAD^'], stdout=subprocess.DEVNULL).returncode == 0:
                print('选测规则变化，回放最近一次提交', flush=True)
                subprocess.run([sys.executable, __file__, 'HEAD^', 'HEAD'], check=True)
        report = args.report
        if not args.target and not report:
            report = ROOT / 'outputs/local-release/replay' / (target + '-changes.json')
            print(f'暂存变更核验清单 {report}')
        if report:
            report.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')


if __name__ == '__main__':
    main()
