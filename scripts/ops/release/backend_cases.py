"""提交预热专用的 pytest 精确节点证据。文件覆盖和单条覆盖分别核验。"""
import ast
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import tempfile


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def normalize(node):
    return node[3:] if node.startswith('../tests/backend/') else node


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


def prepare(root, folder, keys, run_dir, migrations=None):
    work = Path(tempfile.mkdtemp(prefix='backend-cases-', dir=run_dir))
    data, reuse = {}, []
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
            eligible = None
            if old['digest'] != digest([base, passed]):
                for previous, allowed in (migrations or {}).get(path, ()):
                    if old['digest'] == digest([digest([path, shared, previous]), passed]):
                        eligible = allowed
                        break
                else:
                    continue
            for node, signature in passed.items():
                file, _, name = node.partition('::')
                owner = name.split('[', 1)[0]
                if eligible is not None and owner not in eligible:
                    continue
                if file == path and owner and signature == bodies.get(owner, bodies['']):
                    reuse.append(node)
        except (ValueError, TypeError, KeyError, OSError):
            continue
    reuse.sort()
    (work / 'reuse.json').write_text(json.dumps(reuse))
    return {'work': work, 'files': data, 'reuse': reuse}


def save(module, plan, passed):
    by_file = defaultdict(dict)
    for node in passed:
        path, _, name = node.partition('::')
        if path in plan['files']:
            bodies = plan['files'][path][2]
            signature = bodies.get(name.split('[', 1)[0], bodies[''])
            if signature:
                by_file[path][node] = signature
    for path, (record, base, _) in plan['files'].items():
        rows = by_file[path]
        module.atomic_json(record, {'passed': rows, 'digest': digest([base, rows])})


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
    if not set(reports) <= scheduled or (success and set(reports) != scheduled):
        raise ValueError('pytest 节点执行报告不完整')
    if not success and completed == scheduled:
        raise ValueError('进程异常退出，无法定位失败节点')
    save(module, plan, reused | completed)
    incomplete = {n.partition('::')[0] for n in scheduled - completed}
    covered = {n.partition('::')[0] for n in reused | scheduled} - incomplete
    print(f'后端文件内用例：复用 {len(reused)}，选中 {len(scheduled)}，本轮通过 {len(completed)}', flush=True)
    return covered, {n.partition('::')[0] for n in reused} - {n.partition('::')[0] for n in scheduled}


# 只由预热命令显式 -p 加载，避免普通 pytest 和正式发布读取缓存。
if __name__ == 'backend_cases' and os.environ.get('HEIJIN_CASE_PLAN') and not os.environ.get('PYTEST_CURRENT_TEST'):
    import pytest

    _work = Path(os.environ['HEIJIN_CASE_PLAN'])
    _reports = defaultdict(list)

    @pytest.hookimpl(trylast=True)
    def pytest_collection_modifyitems(config, items):
        allowed = set(json.loads((_work / 'reuse.json').read_text()))
        selected, skipped = [], []
        for item in items:
            (skipped if normalize(item.nodeid) in allowed else selected).append(item)
        if skipped:
            config.hook.pytest_deselected(items=skipped)
            items[:] = selected
        worker = getattr(config, 'workerinput', {}).get('workerid', 'local')
        manifest = [[normalize(i.nodeid) for i in group] for group in (skipped, selected)]
        (_work / f'selection-{worker}.json').write_text(json.dumps(manifest))

    def pytest_runtest_logreport(report):
        if hasattr(report, 'context') and report.passed:
            return  # 成功的 subtest 归入父用例，失败或跳过仍阻止复用。
        passed = report.passed and not hasattr(report, 'wasxfail')
        _reports[normalize(report.nodeid)].append(report.when if passed else 'rejected')

    @pytest.hookimpl(trylast=True)
    def pytest_sessionfinish(session, exitstatus):
        if hasattr(session.config, 'workerinput'):
            return
        (_work / 'reports.json').write_text(json.dumps(_reports))
        if exitstatus == pytest.ExitCode.NO_TESTS_COLLECTED and not _reports:
            selections = [json.loads(p.read_text()) for p in _work.glob('selection-*.json')]
            if selections and all(m == selections[0] and m[0] and not m[1] for m in selections):
                session.exitstatus = 0
