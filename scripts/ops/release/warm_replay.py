"""用执行器只读核验候选树的真实通过凭据，不签发或撤回任何记录。"""
import argparse
from collections import Counter
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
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
    for name in ('node_modules', 'dependencies/python313-runtime', 'backend/.venv'):
        if (ROOT / name).exists():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).symlink_to((ROOT / name).resolve())
    subprocess.run(['git', 'init', '-q'], cwd=root, env=env, check=True)
    (root / '.git/objects/info/alternates').write_text(git('rev-parse', '--path-format=absolute', '--git-path', 'objects') + '\n')
    return tree


def collect(root, rules):
    # 独立收集配置没有 webServer，不启动任何服务或访问数据库。
    config = root / 'frontend/list-only.config.mjs'
    config.write_text(r'''export default {testDir:"../tests/e2e", projects:[{name:"chromium",grep:/@core\b/}]};''')
    report = subprocess.check_output([str(root / 'node_modules/.bin/playwright'), 'test', '--list', '-c', str(config),
                                      '--grep', '@core', '--reporter=json'], cwd=root / 'frontend',
                                     text=True, timeout=60)
    return runpy.run_path(str(rules / 'browser_evidence.py'))['cases'](json.loads(report))


def inspect_tree(root, commit, rules, env, changes):
    release = runpy.run_path(str(root / 'scripts/ops/local_release.py'))
    module = release['gate_cache_module']()
    work = root.parent / 'run'
    work.mkdir()
    version = (root / 'VERSION').read_text().strip()
    # 与隔离预热一致的真实依赖、解释器及环境文件，候选源码只用于收集，不向其挂载 .env。
    cache = module.GateCache(ROOT, commit, version, None, env, work)
    cache.root = root
    env = dict(env, HEIJIN_COMMIT_WARMUP='1')
    print('按当前通过凭据核验全量池，环境摘要', cache.context['environment'][:12], flush=True)
    backend = runpy.run_path(str(rules / 'file_evidence.py'))['run_selected']
    web = runpy.run_path(str(rules / 'web_evidence.py'))['run_web']

    def unavailable(*_):
        raise ValueError('无法核验候选清单，不能预报命中')

    commands = {title: (cwd, args) for title, cwd, args in release['gate_commands']()}
    results = {}
    for title, name in [('后端全量', '后端'), ('前端全量', '前端'), ('浏览器 E2E', 'E2E')]:
        cwd, args = commands[title]
        options = {'collected': collect(root, rules)} if name == 'E2E' else {}
        fn = backend if name == '后端' else web
        with redirect_stdout(io.StringIO()):
            keys, hits, misses = fn(cache, module, title, cwd, args, env, unavailable, unavailable,
                                    preview=True, **options)
        if not keys or set(misses) != keys.keys() - hits.keys():
            raise ValueError(f'{name} 预判清单不完整')
        alert = ' 大面积未命中' if len(misses) * 2 >= len(keys) else ''
        print(f'{name} 凭据命中 {len(hits)}/{len(keys)}，待核验 {len(misses)}{alert}，'
              f'原因 {dict(Counter(misses.values()))}', flush=True)
        if name == 'E2E':
            digest = runpy.run_path(str(rules / 'evidence_store.py'))['digest']
            names = {digest(k): f'{loc[0]}:{loc[1]} {loc[-1]}' for k, (loc, _) in options['collected'].items()}
        else:
            names = {path: path for path in keys}
            if changes & hits.keys():
                # 同内容的旧提交可真实命中，单列以供复核，不能当成新用例漏测。
                print('变更文件命中历史凭据', sorted(changes & hits.keys()))
        results[name] = dict(total=len(keys), hits=sorted(names[k] for k in hits),
                             pending={names[k]: misses[k] for k in sorted(misses)})
    return results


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
    sys.path.insert(0, str(ROOT / 'scripts/ops'))
    warm = runpy.run_path(str(ROOT / 'scripts/ops/release_warmup.py'))
    env = warm['hook_environment']()
    os.environ.clear()
    os.environ.update(env)
    release = warm['release']
    env = release.gate_environment(release.gate_cache_module())
    if base == target:
        return
    with tempfile.TemporaryDirectory() as folder:
        b = Path(folder).resolve() / 'after'
        old = {p: meta for row in git('ls-tree', '-rz', base).split('\0') if row
               for meta, p in [row.split('\t', 1)]}
        new = snapshot(b, target)
        if args.target:
            commit = git('rev-parse', '--verify', args.target + '^{commit}')
        else:
            # 只在临时仓库生成候选对象，使父提交和跨提交回查与提交后相同。
            commit = subprocess.check_output(
                ['git', '-c', 'user.name=preview', '-c', 'user.email=preview@localhost',
                 'commit-tree', target, '-p', git('rev-parse', args.base), '-m', 'preview'],
                cwd=b, text=True).strip()
        (b / '.git/HEAD').write_text(commit + '\n')
        changes = {p for p in old.keys() | new.keys() if old.get(p) != new.get(p)}
        if not args.target:
            checks = ['check_file_names']
            if any(p.startswith(('backend/app/', 'backend/scripts/checks/')) for p in changes):
                checks += ['check_shared_layer', 'check_no_cycles']
            for check in checks:
                subprocess.run([sys.executable, f'backend/scripts/checks/{check}.py'], cwd=b, check=True)
            associations(b, changes)
        # 本地钩子可能已更新，而暂存树的执行器尚未包含只读接口。
        staged_rules = b / 'scripts/ops/release'
        paired = all((staged_rules / path).is_file() and
                     (staged_rules / path).read_bytes() == (HERE / path).read_bytes()
                     for path in ('warm_replay.py', 'file_evidence.py', 'web_evidence.py'))
        rules = staged_rules if not args.target and paired else HERE
        results = inspect_tree(b, commit, rules, env, changes)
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
            report.parent.mkdir(parents=True, exist_ok=True)
            report.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')


if __name__ == '__main__':
    main()
