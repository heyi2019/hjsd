"""预热失败后按原运行器的完整文件结果续跑。正式门禁与强制检查不读取此缓存。"""
from collections import Counter, defaultdict
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import subprocess
import xml.etree.ElementTree as ET


# 预热展示按运行入口分板块，历史功能编号和跨模块关联仍由 catalog 管理。
AREAS = {'workbench': '工作台', 'business': '业务中心', 'customers': '客户中心', 'finance': '资金中心',
         'operations': '经营中心', 'settings': '系统设置'}
FLOW_AREAS = {'A': '工作台', 'B': '业务中心', 'C': '客户中心', 'D': '资金中心', 'E': '经营中心', 'F': '系统设置', 'SYS': '系统'}
SPECIAL = {
    'test-full-sharded-scheduling.test.ts': '预热调度', 'test-changed.test.ts': '增量选测',
    'versionHistory.test.ts': '版本记录', 'release-workflow.test.ts': '发布流程', 'playwright.config.test.ts': '浏览器配置',
    'vite.config.test.ts': '前端构建', 'pageLoadTiming.test.ts': '加载性能',
    'ui-guards.test.ts': '界面规范', 'fixtures.test.ts': '测试夹具',
    'manifest-parity.test.ts': '测试清单', 'mock-specifier.test.ts': '测试模拟',
    'test_ratelimit.py': '认证与限流', 'test_settings.py': '运行环境配置', 'test_money.py': '金额精度',
    'test_numbering.py': '编号生成', 'test_state_machine.py': '状态机',
    'customers-all.test.ts': '客户中心', 'catalog.orders.test.ts': '业务中心',
    'test_openai_network_transport.py': '共享网络', 'ServiceWorker.test.ts': '离线缓存',
    'h5-mobileNavigation.test.tsx': '手机导航', 'test_attachments_ocr.py': '附件识别',
    'auth-login.spec.ts': '登录认证', 'role-switch.spec.ts': '角色权限', 'smoke.spec.ts': '全站导航',
    'order-import.spec.ts': '跨板块·订单导入', 'business-write.spec.ts': '跨板块·业务写入',
    'finance-write-ui.spec.ts': '跨板块·资金写入', 'orders-lifecycle.spec.ts': '跨板块·订单生命周期',
    'transfer-and-installment.spec.ts': '跨板块·划转与分期',
}


@lru_cache(None)
def flow_files():
    return runpy.run_path(str(Path(__file__).resolve().parents[3] / 'tests/config/catalog.py'))['CROSS_MODULE_FILES']


@lru_cache(None)
def section(path):
    parts = Path(path).parts
    name = parts[-1] if parts else ''
    if name in SPECIAL and path.startswith(('tests/frontend/', 'tests/backend/', 'tests/e2e/')):
        return SPECIAL[name]
    if path.startswith('tests/backend/') and name in flow_files():
        return '跨板块·' + '与'.join(FLOW_AREAS[code] for code in sorted(flow_files()[name]))
    if len(parts) < 5 or parts[0] != 'tests' or parts[1] not in ('frontend', 'backend'):
        return '待归属'
    domain, group = parts[3:5]
    if domain == 'settings' and group in ('auth', 'users'):
        return '账号与权限'
    if domain in AREAS:
        return AREAS[domain]
    if domain == 'shared':
        return {'api': '共享接口', 'state': '共享状态', 'hooks': '共享交互', 'lib': '共享工具',
                'forms': '共享表单', 'ui': '共享界面'}.get(group, '待归属')
    if domain == 'system':
        if name.startswith(('AppShell.', 'AppProviders.', 'ConnectionNotice.')):
            return '应用框架'
        return {'migrations': '数据库迁移', 'contracts': '接口与文档契约', 'version_update': '版本更新',
                'release': '发布工具', 'testing': '测试基础设施'}.get(group, '待归属')
    return '待归属'


def report_sections(layer, paths, hits, reasons=None):
    groups = defaultdict(Counter)
    for key, path in paths.items():
        area = section(path.partition('::')[0])
        if area == '待归属':
            print(f'待归属测试 {layer} {path}', flush=True)
        groups[area]['复用' if key in hits else (reasons or {}).get(key, '待测')] += 1
    for area, counts in sorted(groups.items()):
        total = sum(counts.values())
        detail = '，'.join(f'{k} {v}' for k, v in sorted(counts.items()) if k not in ('复用', '待测'))
        print(f'板块 {layer} {area}：共 {total}，复用 {counts["复用"]}，补测 {total-counts["复用"]}'
              + ('，' + detail if detail else ''), flush=True)


def _subtests_match(report, offset, suite, cases):
    """pytest 子测试计入 tests，但没有独立 XML 节点。只接受当前子进程的唯一匹配摘要。"""
    if offset is None:
        return False
    with report.with_name('gate.log').open('rb') as log:
        log.seek(offset)
        summaries = re.findall(r'^([0-9][^\r\n]*\d+ subtests? passed[^\r\n]*?) in [\d.]+s\b',
                               log.read().decode(), re.MULTILINE)
    if len(summaries) != 1:
        return False
    counts = {}
    for part in summaries[0].split(', '):
        match = re.fullmatch(r'(\d+) (failed|passed|skipped|deselected|warnings?|subtests? passed)', part)
        if not match or match[2] in counts:
            return False
        counts[match[2]] = int(match[1])
    subtests = counts.get('subtests passed', counts.get('subtest passed', 0))
    failed = sum(case.find('failure') is not None for case in cases)
    skipped = sum(case.find('skipped') is not None for case in cases)
    return (subtests > 0 and int(suite.attrib['tests']) == len(cases) + subtests
            and int(suite.attrib['failures']) == failed == counts.get('failed', 0)
            and int(suite.attrib['skipped']) == skipped == counts.get('skipped', 0)
            and counts.get('passed', 0) == len(cases) - failed - skipped)


def passing_files(report, root, *, allow_skipped=False, log_offset=None):
    """不接受空文件、跳过、重复失败、截断或缺失报告。"""
    passed, rejected = set(), set()
    try:
        if report.suffix == '.xml':
            suites = ET.parse(report).getroot().findall('testsuite')
            for suite in suites:
                cases = suite.findall('testcase')
                if int(suite.get('errors', 0)):
                    return set()
                if int(suite.attrib['tests']) != len(cases) and (
                        len(suites) != 1 or not _subtests_match(report, log_offset, suite, cases)):
                    return set()
                for case in cases:
                    name = case.attrib['file']
                    if name.startswith('../tests/backend/'):
                        name = name[3:]
                    skipped = allow_skipped and len(case) == 1 and case[0].tag == 'skipped'
                    (rejected if len(case) and not skipped else passed).add(name)
        else:
            data = json.loads(report.read_text())
            if data.get('unhandledErrors'):
                return set()
            for suite in data['testResults']:
                name = Path(suite['name']).relative_to(root).as_posix()
                cases = suite['assertionResults']
                ok = suite['status'] == 'passed' and cases and all(c['status'] == 'passed' for c in cases)
                (passed if ok else rejected).add(name)
    except (OSError, TypeError, KeyError, ValueError, ET.ParseError):
        return set()
    return passed - rejected


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def file_keys(tree, files, environment):
    # 同组用例自身独立校验；源码、共享夹具、配置、依赖和未入选文件都属于公共输入。
    common = _digest([environment, sorted(files), {p: oid for p, oid in tree.items() if p not in files}])
    return {p: _digest([common, p, tree[p]]) for p in files}


def _targets(title, cwd, args, env, tree):
    if title in {'后端全量', '后端选测'} and 'run_regression.py' in args:
        lines = subprocess.check_output([*args, '--list'], cwd=cwd, env=env, timeout=45, text=True).splitlines()
        if not lines or '降级全量' in lines[0]:
            return set()
        if title == '后端全量' and lines[0] != '# ci':
            return set()
        targets = lines[1:]
    elif title == '后端选测' and args[:2] == ['bash', 'scripts/ops/test-local.sh']:
        targets = [a for a in args[2:] if a != '-q']
        if targets[-3:] == ['-n', '4', '--dist=loadfile']:
            targets = targets[:-3]
    elif title == '前端选测' and 'test:changed' in args:
        lines = subprocess.check_output([*args, '--', '--list'], cwd=cwd, env=env, timeout=60, text=True).splitlines()
        selected = [line.split('：', 1)[1] for line in lines if line.startswith('按变更选中测试：')]
        targets = selected[0].split() if len(selected) == 1 else []
    elif title == '前端选测' and 'test:unit' in args and '--' in args:
        targets = args[args.index('--') + 1:]
    else:
        return set()
    files = set()
    for target in targets:
        if title == '前端选测' and target.startswith('tests/frontend/') and target not in tree:
            matches = {p for p in tree if p.startswith(target.rstrip('/') + '/') and re.search(r'\.(test|spec)\.tsx?$', p)}
            if not matches:
                return set()
            files.update(matches)
        elif title == '后端选测' and target.startswith('tests/backend/') and not target.endswith('.py'):
            matches = {p for p in tree if p.startswith(target.rstrip('/') + '/') and Path(p).match('test_*.py')}
            if not matches:
                return set()
            files.update(matches)
        elif target in tree and re.fullmatch(r'tests/(backend/[\w./-]+/test_[\w]+\.py|frontend/[\w./-]+\.test\.tsx?)', target):
            files.add(target)
        else:
            return set()
    return files


def shared_tests(root, files):
    """被其他测试作为辅助模块引用的测试文件也纳入共同输入。"""
    by_name = {}
    for path in files:
        by_name.setdefault(Path(path).stem, set()).add(path)
    pattern = re.compile(r'(?<!\w)(?:' + '|'.join(re.escape(s) for s in by_name) + r')(?!\w)')
    shared = set()
    for path in files:
        text = (root / path).read_text(encoding='utf-8')
        for match in pattern.finditer(text):
            shared.update(by_name[match.group()] - {path})
    return shared


def run_selected(cache, module, title, cwd, args, env, runner, check, *, verified_ocr=None):
    root = cache.root
    context = cache.context
    backend = title in {'后端选测', '后端全量'}
    if backend and env.get('PYTEST_ADDOPTS'):
        return runner(cwd, args, env)
    try:
        listing = subprocess.check_output(['git', 'ls-tree', '-rz', context['commit']], cwd=root, timeout=20)
        tree = {p: meta for entry in listing.decode().split('\0') if entry
                for meta, p in [entry.split('\t', 1)]}
        files = _targets(title, cwd, args, env, tree)
    except (ValueError, OSError, subprocess.SubprocessError):
        files = set()
    if not files:
        return runner(cwd, args, env)
    report = cache.run_dir / ('backend-files.xml' if backend else 'frontend-files.json')
    independent = backend
    if independent:
        evidence = runpy.run_path(str(Path(__file__).with_name('backend_evidence.py')), run_name='warm_backend_evidence')
        options = [arg for arg in args if not arg.startswith('tests/backend/')]
        identity = [title, context['environment'], context['version'],
                    module.command_descriptor(root, cache.run_dir, cwd, options)]
        folder = module.shared_directory() / ('backend-full-v1' if title == '后端全量' else 'backend-selected-v1')
        try:
            calendar = getattr(cache, 'backend_calendar', {})
            neutral = calendar.get('neutral')
            day_reasons, migrations, calendar_cases = {}, {}, {}
            case_migrations = {} if env.get('HEIJIN_COMMIT_WARMUP') == '1' else None
            parent = None
            if neutral and folder.is_dir() and (root / '.git').exists():
                try:
                    prior = subprocess.check_output(['git', 'ls-tree', '-rz', context['commit'] + '^'],
                                                    cwd=root, timeout=20, stderr=subprocess.DEVNULL)
                    parent = {p: meta for row in prior.decode().split('\0') if row
                              for meta, p in [row.split('\t', 1)]}
                except (OSError, UnicodeError, subprocess.SubprocessError):
                    pass  # 首次提交和浅检出只核对当前树。
            history = (evidence['business_history'](root, context['commit'])
                       if parent and case_migrations is not None else ())
            keys = evidence['proofs'](root, tree, files, identity, neutral, day_reasons, history=history,
                                      parent=parent, migrations=migrations, case_migrations=case_migrations,
                                      calendar_cases=calendar_cases if case_migrations is not None else None)
            neutral_runtime = evidence['runtime_digest'](
                root, tree, [title, neutral, *identity[2:]]) if neutral else None
            runtime_aliases = evidence['agent_runtimes'](
                root, tree, context['commit'], identity, neutral, calendar.get('previous', ()))
            current_runtime = evidence['runtime_digest'](root, tree, identity)
            previous_days = [item for key, aliases in runtime_aliases.items()
                             if key not in {neutral_runtime, current_runtime}
                             for item in (key, *aliases)]
            legacy = getattr(cache, 'legacy_environment', None)
            legacy_runtimes = evidence['legacy_runtimes'](
                root, tree, context['commit'], identity, legacy) if folder.is_dir() else set()
            past = evidence['legacy_runtimes'](
                root, tree, context['commit'], identity, legacy, calendar['previous']
            ) - legacy_runtimes if neutral and folder.is_dir() else set()
        except (SyntaxError, ValueError, OSError, IndexError, RecursionError):
            print('后端补测原因 无法解析依赖，执行原清单', flush=True)
            return runner(cwd, args, env)
        misses = {}
        original_keys = keys

        def release_aliases():
            if title != '后端选测' or not hasattr(module, 'warm_receipt'):
                return {}
            return evidence['release_aliases'](root, tree, context['commit'], original_keys, identity, neutral,
                                               module.warm_receipt, release_sha=env.get('E2E_RELEASE_SHA'))

        from_full = set()
        recover = None
        if title == '后端选测' and case_migrations is not None and hasattr(module, 'warm_receipt'):
            keys = evidence['offline_keys'](root, tree, keys, identity, neutral, calendar.get('offline'))

            def recover_full(pending):
                from_full.update(evidence['full_contract_hits'](
                    root, tree, context['commit'], pending, identity, neutral, module))
                return from_full
            recover = recover_full

        hits = evidence['lookup'](folder, keys, legacy_runtimes, neutral_runtime=neutral_runtime,
                                  aliases=release_aliases, runtime_aliases=runtime_aliases, recover=recover,
                                  past=past, day_reasons=day_reasons, migrations=migrations, misses=misses)
        if from_full:
            check()
            evidence['save'](module, folder, keys, from_full)
        report_sections('后端文件', {p: p for p in files}, hits, misses)
        if (legacy_runtimes or past) and hits:
            # 已完整校验旧键，转存为稳定键，后续调用无需同一工具进程。
            migrated = {p for p in hits if hits[p] != keys[p]}
            if migrated:
                check()
                evidence['save'](module, folder, keys, migrated)
                hits.update({p: keys[p] for p in migrated})
                print(f'后端旧格式通过记录迁移 {len(migrated)}', flush=True)
    else:
        identity = [title, context['environment'], context['version'], cache.plan.get('base'),
                    module.command_descriptor(root, cache.run_dir, cwd, args)]
        try:
            identity.append({p: tree[p] for p in shared_tests(root, files)})
        except (OSError, UnicodeError):
            return runner(cwd, args, env)
        keys = file_keys(tree, files, identity)
        folder = module.shared_directory() / 'file-results'
        receipt = folder / (_digest([identity, sorted(files)]) + '.json')
        hits = {}
        try:
            previous = json.loads(receipt.read_text())
            for name, key in keys.items():
                if previous['passed'].get(name) == key:
                    hits[name] = key
            if previous['digest'] != _digest(previous['passed']):
                hits.clear()
        except (ValueError, TypeError, AttributeError, KeyError, OSError):
            hits.clear()
        # 每次执行前撤销旧批次，异常退出不能把这次未完成的运行当成成功。
        receipt.unlink(missing_ok=True)
    print(f'{title}文件：复用 {len(hits)}，执行 {len(files)-len(hits)}，共 {len(files)}', flush=True)
    if hits:
        print('复用文件证据 ' + json.dumps(hits, sort_keys=True), flush=True)
    if hits.keys() == files:
        if independent:
            check()
            return []
        # 进程失败但所有用例通过时，可能存在收尾或全局错误，不能跳过整批。
        return runner(cwd, args, env)
    report.unlink(missing_ok=True)
    case_plan = None
    if backend:
        flags = ['-o', 'junit_family=xunit1', f'--junitxml={report}']
        if verified_ocr and env.get('HEIJIN_COMMIT_WARMUP') == '1':
            flags.extend([f'--deselect={verified_ocr}', f'--deselect=../{verified_ocr}'])
        if title == '后端全量' and env.get('HEIJIN_WARM_QUEUE'):
            flags.extend(['-p', 'warm_scheduler'])
            env = dict(env, PYTHONPATH=os.pathsep.join(filter(None, (
                env.get('PYTHONPATH'), str(Path(__file__).resolve().parent)))))
        if env.get('HEIJIN_COMMIT_WARMUP') == '1':
            cases = runpy.run_path(str(Path(__file__).with_name('backend_cases.py')), run_name='warm_backend_cases')
            case_plan = cases['prepare'](root, folder.with_name(folder.name + '-cases-v1'),
                                         {p: keys[p] for p in files - hits.keys()}, cache.run_dir, case_migrations, runtime_aliases,
                                         calendar_cases=calendar_cases, previous_days=previous_days)
            calendar_cases.clear()  # 释放只在交接核验时需要的调用图。
            case_migrations.clear()
            env = dict(env, HEIJIN_CASE_PLAN=str(case_plan['work']),
                       PYTHONPATH=os.pathsep.join(filter(None, (
                           str(Path(__file__).resolve().parent), env.get('PYTHONPATH')))))
            flags.extend(['-p', 'backend_cases'])
        for path in sorted(hits):
            flags.extend([f'--deselect={path}::', f'--deselect=../{path}::'])
        env = dict(env, PYTEST_ADDOPTS=(env.get('PYTEST_ADDOPTS', '') + ' ' + shlex.join(flags)).strip())
    else:
        args = [*args, *(['--', '--'] if 'test:changed' in args else []),
                '--reporter=default', '--reporter=json', f'--outputFile.json={report}',
                *[f'--exclude={p}' for p in sorted(hits)]]
    log = cache.run_dir / 'gate.log'
    log_offset = log.stat().st_size if backend and log.is_file() else None
    try:
        result = runner(cwd, args, env)
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            check()
            passed = passing_files(report, root, log_offset=log_offset) & (files - hits.keys())
            if case_plan:
                try:
                    covered, reused_only = cases['finish'](module, case_plan, False)
                    passed = (passed & covered) | reused_only
                except (OSError, ValueError, KeyError, TypeError) as error:
                    print(f'后端用例证据不可用：{error}', flush=True)
                    passed = set()
            if (cache.run_dir / 'handoff.json').is_file():
                print(f'后端交接：本次通过 {len(passed)}，此前复用 {len(hits)}，待验证 {len(files)-len(passed)-len(hits)}', flush=True)
            verified = {**hits, **{p: keys[p] for p in passed}}
            if independent:
                if verified.keys() < files:
                    evidence['save'](module, folder, keys, passed)
            elif verified and verified.keys() < files:
                module.atomic_json(receipt, {'passed': verified, 'digest': _digest(verified)})
        raise
    if backend and (cache.run_dir / 'handoff.json').exists():
        raise RuntimeError('后端已交接，不接受部分通过结果')
    passed = passing_files(report, root, log_offset=log_offset) & (files - hits.keys())
    if independent:
        check()
        if case_plan:
            covered, reused_only = cases['finish'](module, case_plan, True)
            passed = (passed & covered) | reused_only
        evidence['save'](module, folder, keys, passed)
    # 正常退出允许 pytest 跳过用例，但该文件不写入通过缓存，下轮仍需执行。
    if (hits or case_plan) and files - hits.keys() - passed and not (files - hits.keys() - passed) <= passing_files(
            report, root, allow_skipped=backend, log_offset=log_offset):
        raise RuntimeError('文件续跑缺少完整通过报告')
    return result
