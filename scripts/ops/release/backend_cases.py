"""提交预热专用的 pytest 精确节点证据。文件覆盖和单条覆盖分别核验。"""
import ast
from collections import Counter, defaultdict
import hashlib
import json
import runpy
import os
from pathlib import Path
import sys
import tempfile


_store = runpy.run_path(str(Path(__file__).with_name('evidence_store.py')))
digest = _store['digest']
EvidenceHistory = _store['EvidenceHistory']
locked = _store['locked']


def normalize(node):
    return node[3:] if node.startswith('../tests/backend/') else node


LAYERS = ('Fast', 'Quick', 'Business', 'Deep')


def layer(path, inputs):
    """按文件派发，层级只影响优先级，不作为跳过用例的依据。"""
    name = Path(path).stem
    if (name.startswith('test_flow_') or '/cross/' in path
            or any(token in name for token in ('migration', 'concurren', 'backup', 'restore', 'locking'))):
        return 'Deep'
    if '/unit/system/' in path and name not in ('test_money', 'test_state_machine'):
        return 'Quick'
    if 'contract' in name or 'guard' in name:
        return 'Quick'
    if '/unit/' in path and not {'动态依赖范围', '服务端及数据库夹具', '夹具与专项依赖', '跨目录契约输入'} & inputs.keys():
        return 'Fast'
    return 'Business'


def order_pending(items, layers):
    # 同层维持 pytest 生成的顺序，尤其是文件内的参数化节点。
    items.sort(key=lambda item: LAYERS.index(layers[normalize(item.nodeid).partition('::')[0]]))


def layer_plan(keys, hits, misses):
    layers = {path: layer(path, inputs) for path, inputs in keys.items()}
    for label in LAYERS:
        paths = {p for p, group in layers.items() if group == label}
        pending = paths.difference(hits)
        reasons = Counter(misses.get(p, '待测') for p in pending)
        detail = '，'.join(f'{k} {n}' for k, n in sorted(reasons.items()))
        print(f'后端分层 {label}：文件 {len(paths)}，复用 {len(paths)-len(pending)}，补测 {len(pending)}'
              + ('，' + detail if detail else ''), flush=True)
    return layers


def signatures(source):
    """隔离测试方法体。模块、类、夹具、辅助代码和装饰器仍共同校验。"""
    parsed = ast.parse(source)
    bodies = {}
    referenced = {n.id for n in ast.walk(parsed) if isinstance(n, ast.Name)}
    referenced.update(n.attr for n in ast.walk(parsed) if isinstance(n, ast.Attribute))

    def visit(nodes, prefix):
        for node in nodes:
            if isinstance(node, ast.ClassDef):
                visit(node.body, prefix + node.name + '::')
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith('test'):
                if node.name in referenced or any(not ast.unparse(d).startswith('pytest.mark.')
                                                  for d in node.decorator_list):
                    continue
                name = prefix + node.name
                if name in bodies:
                    raise ValueError('同名用例')
                bodies[name] = digest(ast.dump(node))
                node.body = []
    visit(parsed.body, '')
    bodies[''] = hashlib.sha256(source).hexdigest()  # 互相调用或无法独立识别时核对整个文件。
    return digest(ast.dump(parsed)), bodies


def origins(folder, files):
    """来源只用于寻找候选树，不能替代逐项输入校验。"""
    result = set()
    for path in files:
        try:
            index = json.loads((folder / (digest(path) + '.json')).read_text())
            origin = index['origin']
            if isinstance(origin, str) and index['source'] == digest([path, index['digest'], origin]):
                result.add(origin)
        except (KeyError, ValueError, TypeError, OSError):
            continue
    return result


def child_path(record, node, key):
    return record.with_suffix('') / digest(node) / (key + '.json')


def resolve(record, node, row):
    if not isinstance(row, dict) or 'child' not in row:
        return row
    key = row['child']
    if not isinstance(key, str) or len(key) != 64 or any(c not in '0123456789abcdef' for c in key):
        return None
    try:
        value = json.loads(child_path(record, node, key).read_text())
        if digest([node, value]) == key:
            return value
    except (ValueError, OSError):
        pass
    return None


def prepare(root, folder, keys, run_dir, migrations=None, runtime_aliases=None, *, calendar_cases=None, previous_days=()):
    work = Path(tempfile.mkdtemp(prefix='backend-cases-', dir=run_dir))
    data, reuse, observed = {}, [], {}
    calendar_hits = history_hits = 0
    for path, key in keys.items():
        try:
            shared, bodies = signatures((root / path).read_bytes())
        except (SyntaxError, OSError, ValueError, RecursionError):
            continue
        inputs = {k: v for k, v in key.items() if k != '测试文件'}
        base = digest([path, shared, inputs])
        record = folder / (digest(path) + '.json')
        data[path] = (record, base, bodies)
        try:
            old = json.loads(record.read_text())
            passed = old['passed']
            if not isinstance(passed, dict):
                continue
            eligible, changed, crossed = None, set(), False
            historical = False
            history = EvidenceHistory('pytest-cases', old)
            if 'base' in old and old['digest'] != digest([old['base'], passed]):
                continue
            archived = history.get(path, digest([base, bodies]))
            if isinstance(archived, dict) and archived.get('digest') == digest([base, archived.get('passed')]):
                passed = archived['passed']
            elif old['digest'] != digest([base, passed]):
                # 旧凭据没有单独存 base。序列化一次，避免每个候选日期反复编码整份轨迹。
                signed_base = old.get('base')
                suffix = None if signed_base else (', ' + json.dumps(passed, sort_keys=True) + ']').encode()

                def matches(previous, variants):
                    for runtime in variants:
                        candidate = digest([path, shared, {**previous, '环境或运行配置': runtime}])
                        if signed_base:
                            if signed_base == candidate:
                                return True
                        elif hashlib.sha256(json.dumps([candidate])[:-1].encode() + suffix).hexdigest() == old['digest']:
                            return True
                    return False

                options = [(inputs, None, set()), *(migrations or {}).get(path, ())]
                for previous, allowed, changed in options:
                    runtime = previous.get('环境或运行配置')
                    if matches(previous, [runtime, *(runtime_aliases or {}).get(runtime, ())]):
                        historical = callable(allowed)
                        eligible = allowed() if historical else allowed
                        break
                else:
                    analyze = (calendar_cases or {}).get(path)
                    if not analyze:
                        continue
                    for previous, allowed, changed in options:
                        if matches(previous, previous_days):
                            symbols = {symbol for node, ref in passed.items()
                                       if isinstance(row := resolve(record, node, ref), dict)
                                       for symbol in row.get('observed', ()) if isinstance(symbol, str)}
                            historical = callable(allowed)
                            eligible, clocks = analyze(symbols, allowed)
                            changed = changed | clocks
                            crossed = True
                            break
                    else:
                        continue
            permission_changed = any(x.startswith('route::') for x in changed)
            modules = {x.split('::', 1)[1] for x in changed if x.startswith('module::')}
            tables = {x.split('::', 1)[1] for x in changed if x.startswith('table::')}
            for node, ref in passed.items():
                file, _, name = node.partition('::')
                owner = name.split('[', 1)[0]
                if eligible is not None and owner not in eligible:
                    continue
                # 旧记录只有签名。新记录额外保存实际进入的业务函数、接口处理函数和夹具。
                signature = resolve(record, node, ref)
                if not signature:
                    continue
                if (permission_changed or tables) and (
                        not isinstance(signature, dict) or not signature.get('observed')
                        or (permission_changed and '/integration/' not in path)):
                    continue
                if isinstance(signature, dict):
                    symbols = signature['observed']
                    if not isinstance(symbols, list) or changed.intersection(symbols):
                        continue
                    if tables and any(not isinstance(x, str) or x.partition('::')[0] in modules
                                      or (x.startswith('sql::') and x.split('::')[-1] in tables)
                                      for x in symbols):
                        continue
                    observed[node] = symbols
                    signature = signature['signature']
                if file == path and owner and signature == bodies.get(owner, bodies['']):
                    reuse.append(node)
                    calendar_hits += int(crossed)
                    history_hits += int(historical)
        except (ValueError, TypeError, KeyError, OSError):
            continue
    if history_hits:
        print(f'后端共享业务与夹具按调用核验复用 {history_hits} 条（可与跨日复用重叠）', flush=True)
    if calendar_hits:
        print(f'后端文件内跨日复用 {calendar_hits} 条', flush=True)
    reuse.sort()
    (work / 'reuse.json').write_text(json.dumps(reuse))
    return {'work': work, 'files': data, 'reuse': reuse, 'observed': observed}


def save(module, plan, passed, *, attempted=None):
    by_file = defaultdict(dict)
    for node in passed:
        path, _, name = node.partition('::')
        if path in plan['files']:
            bodies = plan['files'][path][2]
            signature = bodies.get(name.split('[', 1)[0], bodies[''])
            if signature:
                symbols = plan['observed'].get(node)
                by_file[path][node] = (signature if symbols is None else
                                       {'signature': signature, 'observed': symbols})
    for path, (record, base, _) in plan['files'].items():
        if attempted is not None and path not in attempted and path not in by_file:
            continue  # 交接前尚未启动的文件保留原索引及来源。
        rows = by_file[path]
        with locked(record):
            try:
                old = json.loads(record.read_text())
                if old['digest'] != digest([old['base'], old['passed']]):
                    old = {}
            except (KeyError, TypeError, ValueError, OSError):
                old = {}
            history = EvidenceHistory('pytest-cases', old)
            # 先落不可变子记录，最后原子切换索引。旧索引仍指向完整的旧版本。
            refs = {}
            for node, value in rows.items():
                key = digest([node, value])
                ref = {'child': key}
                if resolve(record, node, ref) != value:
                    module.atomic_json(child_path(record, node, key), value)
                refs[node] = ref
            current = {'passed': refs, 'digest': digest([base, refs])}
            if origin := plan.get('origin'):
                current.update(origin=origin, source=digest([path, current['digest'], origin]))
            version = digest([base, plan['files'][path][2]])
            if old.get('version') and old['version'] != version:
                history.put(path, old['version'], {'passed': old['passed'], 'digest': old['digest']})
            history.remove(path, version)
            module.atomic_json(record, history.attach({**current, 'base': base, 'version': version}))


def finish(module, plan, success):
    work = plan['work']
    manifests = [json.loads(p.read_text()) for p in work.glob('selection-*.json')]
    if not manifests or any(m != manifests[0] for m in manifests):
        raise ValueError('pytest 节点清单缺失或并行进程收集不一致')
    reused, scheduled = map(set, manifests[0])
    if len(reused) + len(scheduled) != sum(map(len, manifests[0])):
        raise ValueError('pytest 节点重复')
    if not reused <= set(plan['reuse']) or reused & scheduled:
        raise ValueError('pytest 复用节点不匹配')
    reports = json.loads((work / 'reports.json').read_text())
    completed = {node for node, phases in reports.items() if phases == ['setup', 'call', 'teardown']}
    try:
        _store['verify_execution'](scheduled, reports, complete=success)
    except ValueError as error:
        raise ValueError('pytest 节点执行报告不完整') from error
    if not success and completed == scheduled:
        raise ValueError('进程异常退出，无法定位失败节点')
    for record in work.glob('observed-*.json'):
        for node, symbols in json.loads(record.read_text()).items():
            if node in completed:
                plan['observed'][node] = symbols
    if (work / 'layers.json').exists():
        layers = json.loads((work / 'layers.json').read_text())
        durations = json.loads((work / 'durations.json').read_text()) if (work / 'durations.json').exists() else {}
        for label in LAYERS:
            def count(nodes):
                return sum(layers[n.partition('::')[0]] == label for n in nodes)
            print(f'后端 {label} 用例：文件内复用 {count(reused)}，计划 {count(scheduled)}，'
                  f'通过 {count(completed)}，未通过或未完成 {count(scheduled-completed)}，'
                  f'累计 worker 耗时 {durations.get(label, 0):.1f}s', flush=True)
    save(module, plan, reused | completed, attempted={n.partition('::')[0] for n in reports})
    incomplete = {n.partition('::')[0] for n in scheduled - completed}
    covered = {n.partition('::')[0] for n in reused | scheduled} - incomplete
    print(f'后端文件内用例：复用 {len(reused)}，选中 {len(scheduled)}，本轮通过 {len(completed)}', flush=True)
    return covered, {n.partition('::')[0] for n in reused} - {n.partition('::')[0] for n in scheduled}


# 只由预热命令显式 -p 加载，避免普通 pytest 和正式发布读取缓存。
if __name__ == 'backend_cases' and os.environ.get('HEIJIN_CASE_PLAN') and not os.environ.get('PYTEST_CURRENT_TEST'):
    import pytest

    _work = Path(os.environ['HEIJIN_CASE_PLAN'])
    _reports = defaultdict(list)
    _plan = _work / 'layers.json'
    _layers = json.loads(_plan.read_text()) if _plan.exists() else {}
    _durations = Counter()
    _counts = Counter()
    _started = set()
    _totals = Counter()

    def pytest_configure(config):
        if _layers:
            # loadfile 默认按用例数倒排，会覆盖收集阶段的层级顺序。
            config.option.loadscopereorder = False

    def _group(node):
        return _layers[normalize(node).partition('::')[0]]

    def pytest_runtest_logstart(nodeid, location):
        if not _layers:
            return
        group = _group(nodeid)
        if group not in _started:
            if not _started:
                manifest = next(_work.glob('selection-*.json'))
                _totals.update(_group(n) for n in json.loads(manifest.read_text())[1])
            _started.add(group)
            print(f'\n后端 {group} 开始执行 {_totals[group]} 条', flush=True)

    _observed = {}
    _active = None
    _monitor = getattr(sys, 'monitoring', None)
    _tool = None

    def _enter(code, offset):
        filename = code.co_filename.replace('\\', '/')
        if code is os._Environ.__getitem__.__code__:
            if _active is not None:
                name = sys._getframe(1).f_locals.get('key')
                if isinstance(name, str) and name.isidentifier() and name.isupper():
                    _active.add('env::' + name)
            return
        if code.co_name == 'handle' and filename.endswith('/starlette/routing.py'):
            if _active is not None:
                route = sys._getframe(1).f_locals.get('self')
                path = getattr(route, 'path', None)
                if isinstance(path, str):
                    _active.add('route::' + path)
            return
        if '/backend/app/' not in filename:
            return _monitor.DISABLE
        if _active is not None:
            _active.add('backend/app/' + filename.rsplit('/backend/app/', 1)[1] + '::' + code.co_name)

    def _sql(conn, cursor, statement, parameters, context, executemany):
        if _active is None:
            return
        compiled = context.compiled
        query = getattr(compiled, 'statement', None)
        table = getattr(query, 'table', None)
        sources = list(getattr(getattr(compiled, 'compile_state', None), 'froms', None) or ())
        if table is not None:
            sources.append(table)
        while sources:
            source = sources.pop()
            if isinstance(source, Join):
                sources.extend((source.left, source.right))
            elif isinstance(source, Table):
                _active.add('sql::' + query.__visit_name__ + '::' + source.name)

    from sqlalchemy import Table, event
    from sqlalchemy.engine import Engine
    from sqlalchemy.sql.selectable import Join

    def pytest_sessionstart(session):
        event.listen(Engine, 'before_cursor_execute', _sql)

    def pytest_unconfigure(config):
        if event.contains(Engine, 'before_cursor_execute', _sql):
            event.remove(Engine, 'before_cursor_execute', _sql)

    @pytest.hookimpl(wrapper=True, tryfirst=True)
    def pytest_runtest_protocol(item, nextitem):
        # 每个 worker 只观察自己的测试。运行轨迹仅可否决复用，绝不据此跳过静态依赖。
        global _active, _tool
        if _monitor is not None and _tool is None:
            for slot in (3, 4):
                if _monitor.get_tool(slot) is None:
                    _monitor.use_tool_id(slot, 'warm-backend')
                    _tool = slot
                    _monitor.register_callback(slot, _monitor.events.PY_START, _enter)
                    _monitor.set_events(slot, _monitor.events.PY_START)
                    break
        symbols = set()
        _active = symbols
        try:
            return (yield)
        finally:
            _active = None
            symbols.update('fixture::' + name for name in getattr(item, 'fixturenames', ()))
            _observed[normalize(item.nodeid)] = sorted(symbols)


    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(config, items):
        allowed = set(json.loads((_work / 'reuse.json').read_text()))
        selected, skipped = [], []
        for item in items:
            (skipped if normalize(item.nodeid) in allowed else selected).append(item)
        if skipped:
            config.hook.pytest_deselected(items=skipped)
            items[:] = selected
        if _layers:
            order_pending(selected, _layers)
            items[:] = selected
        worker = getattr(config, 'workerinput', {}).get('workerid', 'local')
        manifest = [[normalize(i.nodeid) for i in group] for group in (skipped, selected)]
        (_work / f'selection-{worker}.json').write_text(json.dumps(manifest))

    def pytest_runtest_logreport(report):
        if hasattr(report, 'context') and report.passed:
            return  # 成功的 subtest 归入父用例，失败或跳过仍阻止复用。
        if _layers:
            group = _group(report.nodeid)
            _durations[group] += report.duration
            if report.when == 'teardown':
                _counts[group] += 1
                if _counts[group] % 100 == 0 or _counts[group] == _totals[group]:
                    print(f'\n后端 {group} 已执行 {_counts[group]}/{_totals[group]} 条', flush=True)
        passed = report.passed and not hasattr(report, 'wasxfail')
        _reports[normalize(report.nodeid)].append(report.when if passed else 'rejected')

    @pytest.hookimpl(trylast=True)
    def pytest_sessionfinish(session, exitstatus):
        if _tool is not None:
            _monitor.set_events(_tool, 0)
            _monitor.register_callback(_tool, _monitor.events.PY_START, None)
            _monitor.free_tool_id(_tool)
        worker = getattr(session.config, 'workerinput', {}).get('workerid', 'local')
        (_work / f'observed-{worker}.json').write_text(json.dumps(_observed))
        if hasattr(session.config, 'workerinput'):
            return
        if _layers:
            (_work / 'durations.json').write_text(json.dumps(_durations))
        (_work / 'reports.json').write_text(json.dumps(_reports))
        if exitstatus == pytest.ExitCode.NO_TESTS_COLLECTED and not _reports:
            selections = [json.loads(p.read_text()) for p in _work.glob('selection-*.json')]
            if selections and all(m == selections[0] and m[0] and not m[1] for m in selections):
                session.exitstatus = 0
