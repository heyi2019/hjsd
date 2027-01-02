"""DEPLOY-01 同一候选的逐阶段证据复用和失效规则。"""
import importlib.util
import json

import _repo
import pytest


@pytest.fixture(autouse=True)
def isolated_shared_cache(monkeypatch, tmp_path):
    monkeypatch.setenv('HEIJIN_RELEASE_GATE_CACHE_DIR', str(tmp_path / 'shared-evidence'))


def cache_module():
    spec = importlib.util.spec_from_file_location('release_gate_cache', _repo.REPO_ROOT / 'scripts/ops/release/gate_cache.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def evidence(root, cache, title='后端选测', status='通过', *, batch='first'):
    run = root / 'outputs/local-release/reports' / batch
    run.mkdir(parents=True, exist_ok=True)
    report, log = run / 'release-test-report.md', run / 'gate.log'
    report.write_text(f'| ERP 版本 | `1.2.3` |\n| 候选提交 | `{cache.context["commit"]}` |\n'
                      f'| 阶段缓存计划 SHA256 | `{cache.context["plan"]}` |\n| {title} | {status} |\n')
    log.write_text(f'候选版本: 1.2.3；提交: {cache.context["commit"]}\n==> {title}\n全量测试报告：{report}\n')
    return report, log


def test_gate_cache_reuses_only_bound_passed_evidence_and_rechecks_files(tmp_path):
    module = cache_module()
    plan = {'mode': 'selected', 'severity': 'P2', 'base': 'b'*40, 'paths': ['tests/backend/unit/customers/test_a.py']}
    cache = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, {'CI': 'true'}, tmp_path/'run-one')
    report, log = evidence(tmp_path, cache)
    command = ['python', 'tests.py', '--changed-paths-file', str(tmp_path/'run-one/backend-paths.json')]
    proof = cache.record('后端选测', tmp_path, command, report, log)
    assert proof and 'CI' not in json.dumps(proof)
    second = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, {'CI': 'true'}, tmp_path/'run-two')
    next_command = [*command[:-1], str(tmp_path/'run-two/backend-paths.json')]
    assert second.lookup('后端选测', tmp_path, next_command) == proof
    assert second.lookup('前端选测', tmp_path, next_command) is None
    raw = dict(proof, report=str(report), log=str(log))
    for field in ('source_report', 'source_log', 'origin_root', 'generation'):
        raw.pop(field, None)
    with pytest.raises(ValueError):
        module.validate_evidence(raw, tmp_path, 'a'*40, '1.2.3', plan)
    log.write_text(log.read_text()+'changed\n')
    assert second.lookup('后端选测', tmp_path, next_command) is None
    with pytest.raises(ValueError):
        module.validate_evidence(proof, tmp_path, 'a'*40, '1.2.3', plan)


@pytest.mark.parametrize('changed', ['candidate', 'scope', 'environment', 'dependencies', 'version', 'command', 'day'])
def test_gate_cache_invalidates_changed_inputs(tmp_path, monkeypatch, changed):
    module = cache_module()
    plan = {'mode': 'full', 'base': 'b'*40, 'paths': ['backend/app/a.py']}
    cache = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, {}, tmp_path/'one')
    report, log = evidence(tmp_path, cache)
    cache.record('后端选测', tmp_path, ['python','tests.py'], report, log)
    candidate, env, next_plan = 'a'*40, {}, dict(plan)
    if changed == 'candidate': candidate = 'c'*40
    if changed == 'scope': next_plan['paths'] = ['backend/app/b.py']
    if changed == 'environment': env['TZ'] = 'Asia/Shanghai'
    if changed == 'dependencies': (tmp_path/'.env').write_text('TEST_SETTING=changed')
    if changed == 'day':
        from datetime import timedelta
        original = module.datetime
        class Tomorrow:
            @staticmethod
            def now(): return original.now() + timedelta(days=1)
        monkeypatch.setattr(module, 'datetime', Tomorrow)
    second = module.GateCache(tmp_path, candidate, '1.2.4' if changed == 'version' else '1.2.3', next_plan, env, tmp_path/'two')
    assert second.lookup('后端选测', tmp_path, ['python','other.py' if changed == 'command' else 'tests.py']) is None
    expected = {'candidate': '候选提交变化', 'scope': '选测范围或线上基准变化', 'version': '版本变化',
                'command': '阶段命令变化'}
    assert expected.get(changed, '依赖、环境或日期变化') in second.last_miss
    detail = {'environment': '进程环境变化', 'dependencies': '依赖文件变化', 'day': '日期变化'}
    if changed in detail:
        assert detail[changed] in second.last_miss


@pytest.mark.parametrize('stage,status', [('后端选测','失败'), ('后端选测','中断'), ('前端生产构建','通过'), ('线上结构恢复演练','通过')])
def test_gate_cache_never_reuses_failed_interrupted_or_live_stages(tmp_path, stage, status):
    module = cache_module()
    cache = module.GateCache(tmp_path, 'a'*40, '1.2.3', {}, {}, tmp_path/'one')
    report, log = evidence(tmp_path, cache, stage, status)
    assert cache.record(stage, tmp_path, ['test'], report, log) is None
    assert cache.lookup(stage, tmp_path, ['test']) is None


def test_gate_cache_reuses_same_candidate_across_isolated_directories(tmp_path):
    import shutil
    module = cache_module()
    first, second = tmp_path / 'checkout-one', tmp_path / 'checkout-two'
    first.mkdir(); second.mkdir()
    for root in (first, second):
        metadata = root / 'dependencies/python313-runtime/example.dist-info/METADATA'
        metadata.parent.mkdir(parents=True)
        metadata.write_text('Name: example\nVersion: 1\n')
    plan = {'mode': 'selected', 'base': 'b' * 40, 'paths': ['backend/app/example.py']}
    one = module.GateCache(first, 'a' * 40, '1.2.3', plan, {'PATH': str(first / 'bin')}, first / 'run')
    report, log = evidence(first, one)
    assert one.record('后端选测', first, ['python', 'tests.py'], report, log)
    two = module.GateCache(second, 'a' * 40, '1.2.3', plan, {'PATH': str(second / 'bin')}, second / 'run')
    proof = two.lookup('后端选测', second, ['python', 'tests.py'])
    assert proof is not None
    assert proof['context'] == one.context == two.context
    assert two.last_miss is None
    shutil.rmtree(first)
    module.validate_evidence(proof, second, 'a' * 40, '1.2.3', plan)
    assert two.lookup('后端选测', second, ['python', 'tests.py']) == proof
    (second / 'dependencies/python313-runtime/example.dist-info/METADATA').write_text('Version: 2\n')
    changed = module.GateCache(second, 'a' * 40, '1.2.3', plan, {'PATH': str(second / 'bin')}, second / 'run')
    assert changed.lookup('后端选测', second, ['python', 'tests.py']) is None
    assert changed.last_miss


def test_gate_cache_shared_failure_invalidation_and_snapshot_tamper(tmp_path):
    module = cache_module()
    first, second = tmp_path / 'first', tmp_path / 'second'
    first.mkdir(); second.mkdir()
    one = module.GateCache(first, 'a' * 40, '1.2.3', {}, {}, first / 'run')
    report, log = evidence(first, one)
    one.record('后端选测', first, ['test'], report, log)
    two = module.GateCache(second, 'a' * 40, '1.2.3', {}, {}, second / 'run')
    proof = two.lookup('后端选测', second, ['test'])
    assert proof
    two.invalidate('后端选测', second, ['test'])
    # 新的失败尝试必须使另一目录的更早成功也失效。
    assert one.lookup('后端选测', first, ['test']) is None
    assert one.record('后端选测', first, ['test'], report, log) is None  # 旧的在途成功不得覆盖更新的检查。
    one.invalidate('后端选测', first, ['test'])
    one.record('后端选测', first, ['test'], report, log)
    proof = two.lookup('后端选测', second, ['test'])
    assert proof
    from pathlib import Path
    Path(proof['log']).write_text('tampered')
    assert two.lookup('后端选测', second, ['test']) is None
    one.invalidate('后端选测', first, ['test'])
    assert one.record('后端选测', first, ['test'], report, log)
    proof = two.lookup('后端选测', second, ['test'])
    assert proof
    state = module.shared_directory() / 'generations' / f"{proof['key']}.json"
    state.write_text('[]')
    assert two.lookup('后端选测', second, ['test']) is None


def test_gate_cache_cannot_silently_keep_old_success_if_invalidation_fails(tmp_path, monkeypatch):
    module = cache_module()
    cache = module.GateCache(tmp_path, 'a' * 40, '1.2.3', {}, {}, tmp_path / 'run')
    report, log = evidence(tmp_path, cache)
    assert cache.record('后端选测', tmp_path, ['test'], report, log)
    def unwritable(*_args):
        raise OSError('read only cache')
    monkeypatch.setattr(module, 'atomic_json', unwritable)
    with pytest.raises(RuntimeError, match='无法持久化检查失效状态'):
        cache.invalidate('后端选测', tmp_path, ['test'])


def test_gate_cache_ignores_invocation_labels_but_keeps_execution_constraints(tmp_path):
    module = cache_module()
    plan = {'mode': 'full'}
    original = {'CODEX_TOOL_CALL_ID': 'one', 'CODEX_THREAD_ID': 'thread-one',
                'CODEX_SESSION_ID': 'session-one', 'TZ': 'Asia/Shanghai',
                'CODEX_SANDBOX_NETWORK_DISABLED': '1', 'CODEX_PERMISSION_PROFILE': 'restricted',
                'CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY': 'preserved'}
    channels = ('CODEX_MCP_PARENT_PID', 'CODEX_MCP_PARENT_BINDING', 'CODEX_APP_TOOLS_PIPE_PATH',
                'BROWSER_USE_ACCESS_EXECUTOR_ID', 'BROWSER_USE_ACCESS_PIPE_PATH')
    original.update(dict.fromkeys(channels, 'first'))
    execution = module.execution_environment(original)
    assert all(key not in execution for key in module.INVOCATION_LABELS)
    assert not execution.keys() & set(channels)
    stable, old = module.environment_digests(tmp_path, original)
    assert old and old != stable
    assert module.environment_digests(tmp_path, dict(original, CODEX_MCP_PARENT_PID='second'))[1] != old
    assert execution == {key: value for key, value in original.items() if key not in module.INVOCATION_LABELS}
    one = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, execution, tmp_path / 'one')
    report, log = evidence(tmp_path, one)
    assert one.record('后端选测', tmp_path, ['test'], report, log)
    changed = dict(original, CODEX_TOOL_CALL_ID='two', CODEX_THREAD_ID='thread-two', CODEX_SESSION_ID='session-two')
    changed.update(dict.fromkeys(channels, 'second'))
    two = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, module.execution_environment(changed), tmp_path / 'two')
    assert two.lookup('后端选测', tmp_path, ['test'])
    for key in ['TZ', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_PERMISSION_PROFILE', 'CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY',
                'BROWSER_USE_ACCESS_VERIFYING_IDENTITY', 'UNKNOWN_SETTING']:
        constrained = dict(changed, **{key: 'changed'})
        three = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, module.execution_environment(constrained), tmp_path / 'three')
        assert three.lookup('后端选测', tmp_path, ['test']) is None



@pytest.mark.parametrize('cached', [('后端全量',), ('前端全量',), ('后端全量', '前端全量')])
def test_browser_resume_rechecks_original_cached_full_stages(tmp_path, monkeypatch, cached):
    """模拟先缓存一端或两端，再发生浏览器失败，按失败声明行续跑。"""
    spec = importlib.util.spec_from_file_location('resume_release', _repo.REPO_ROOT / 'scripts/ops/local_release.py')
    release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(release)
    commit, version = 'a' * 40, '1.2.3'
    production = {'version': '1.2.2', 'commit': 'b' * 40, 'backend_image': 'first'}
    plan = {'mode': 'full', 'severity': 'P0', 'base': production['commit'], 'paths': ['scripts/example.py']}
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', lambda op, *_: commit if op == 'rev-parse' else '')
    monkeypatch.setattr(release, 'release_test_plan', lambda *_: plan.copy())
    monkeypatch.setattr(release, 'check_locks', lambda *_: None)
    monkeypatch.setattr(release, 'check_production_schema', lambda *_: pytest.fail('测试失败不执行生产恢复演练'))
    failed = 'tests/e2e/system/smoke.spec.ts'
    (tmp_path / failed).parent.mkdir(parents=True)
    (tmp_path / failed).touch()
    commands = {name: (cwd, args) for name, cwd, args in release.gate_commands(plan)}
    results = {'后端全量': '10 passed in 3.0s', '前端全量': 'Tests  2 passed (2)\n' * 4}
    module = cache_module()
    cache = module.GateCache(tmp_path, commit, version, plan, release.gate_environment(module), tmp_path / 'initial')
    for title in cached:
        report, log = evidence(tmp_path, cache, title, batch=title)
        log.write_text(f'续跑环境 SHA256: {release.resume_context(production)}\n'
                       f'线上版本: 1.2.2；候选版本: {version}；提交: {commit}\n==> {title}\n'
                       f'{results[title]}\n全量测试报告：{report}\n')
        assert cache.record(title, *commands[title], report, log)

    def run(_cwd, args, _env):
        name = next(k for k, (_, command) in commands.items() if args == command)
        assert name not in cached
        if name == '浏览器 E2E':
            print(f'Running 3 tests using 2 workers\n  1 failed\n    [chromium] › ../{failed}:31:5 › case\n  2 passed')
            raise release.subprocess.CalledProcessError(1, args)
        print(results.get(name, 'ok'))
        return []

    monkeypatch.setattr(release, 'run_serial_gate', run)
    with pytest.raises(release.subprocess.CalledProcessError):
        release.run_gates(commit, version, plan.copy(), production_version='1.2.2', production=production)
    resume = release.find_resume_evidence(commit, version, production)
    assert resume and resume['e2e_paths'] == [failed + ':31']
    release.validate_resume_evidence({**plan, 'resume': resume}, commit, version, production)
    report = next((tmp_path / 'outputs/local-release/reports').glob('1.2.3-*/release-test-report.md'))
    original = report.read_text()
    report.write_text(original.replace(f'| {cached[0]} | {cached[0]} |', f'| {cached[0]} | other |'))
    assert release.find_resume_evidence(commit, version, production) is None
    report.write_text(original)
    with monkeypatch.context() as changed:
        changed.setenv('ERP_E2E_MAC_GUI', 'changed')
        assert release.find_resume_evidence(commit, version, production) is None
    assert release.find_resume_evidence(commit, version, production) == resume
    cache.invalidate(cached[0], *commands[cached[0]])
    assert release.find_resume_evidence(commit, version, production) is None


def test_daily_tree_and_commit_share_only_equivalent_stage_inputs(tmp_path, monkeypatch):
    import subprocess
    import runpy
    ops = _repo.REPO_ROOT / 'scripts/ops'
    monkeypatch.syspath_prepend(str(ops))
    daily = runpy.run_path(str(ops / 'daily_checks.py'))
    root = tmp_path / 'project'
    root.mkdir()

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=root, text=True).strip()

    def commit(path):
        git('add', '--', path)
        git('commit', '-qm', 'fixture', '--', path)
        return git('rev-parse', 'HEAD')

    git('init', '-q')
    (root / '.gitignore').write_text('/outputs/\n')
    base = commit('.gitignore')
    module = cache_module()
    path = 'tests/backend/unit/system/release/test_example.py'
    source = root / path
    source.parent.mkdir(parents=True)
    source.write_text('one')
    plan = dict(mode='selected', severity='P2', tooling_only=True, base=base, paths=[path], backend_paths=[path])
    commands = {'后端选测': ['pytest', path], '前端类型检查': ['npm', 'run', 'check'],
                '浏览器 E2E': ['browser'], '前端选测': ['vitest']}
    with daily['isolated_index'](root) as snapshot:
        tree = snapshot()
        assert tree != git('rev-parse', 'HEAD^{tree}')
        before = module.GateCache(root, tree, '1.2.3', plan, {}, root/'daily')
        for title, args in commands.items():
            report, log = evidence(root, before, title, batch=title)
            assert before.record(title, root, args, report, log)
        assert snapshot() == tree
    assert not git('diff', '--cached', '--name-only')
    first = commit(path)
    assert git('rev-parse', 'HEAD^{tree}') == tree

    def hits(rev, scope=plan, env=None):
        cache = module.GateCache(root, rev, '1.2.3', scope, env or {}, root/'formal')
        return {name for name, args in commands.items() if cache.lookup(name, root, args)}

    assert hits(first) == set(commands)
    assert not hits(first, dict(plan, base='f'*40))
    assert not hits(first, dict(plan, severity='P0'))
    assert not hits(first, env={'CI': 'true'})
    assert hits(first, dict(plan, e2e_cases={'spec': [2]})) == set(commands) - {'浏览器 E2E'}
    source.write_text('two')
    second = commit(path)
    assert hits(second) == set(commands) - {'后端选测'}
    current = module.GateCache(root, second, '1.2.3', plan, {}, root/'later')
    current.invalidate('前端类型检查', root, commands['前端类型检查'])
    assert '前端类型检查' not in hits(first)
    log.write_text('tampered')
    assert '前端选测' not in hits(second)
    (root/'package-lock.json').write_text('{}')
    assert not hits(commit('package-lock.json'))


def test_full_stage_reuse_tracks_ui_contracts_scripts_and_base(tmp_path):
    """P0 跨候选复用只适用于已核实的独立输入，保留原报告并能撤销。"""
    import subprocess

    module = cache_module()

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    git('init', '-q')
    panel = 'frontend/src/business/columns.tsx'
    view = 'frontend/src/business/modal.tsx'
    runner = 'frontend/scripts/testing/test-full-sharded.mjs'
    api = 'frontend/src/shared/api/orders.ts'
    backend = 'backend/app/business/orders.py'
    server_tests = 'tests/backend/unit/business/test_orders.py'
    loading = ('frontend/src/shared/ui/PageLoading.css', 'frontend/src/shared/ui/modals/ModalLoading.tsx')
    for path in (panel, view, runner, api, backend, server_tests, module._PANEL_TEST, *loading):
        target = tmp_path / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text('PANEL_SOURCES = {"ORDER": "business/columns.tsx"}' if path == module._PANEL_TEST else 'initial')
        git('add', '--', path)
    git('commit', '-qm', 'base')
    base = git('rev-parse', 'HEAD')

    def candidate(path, value):
        (tmp_path / path).write_text(value)
        git('commit', '-qm', 'change', '--', path)
        plan = dict(mode='full', severity='P0', base=base, paths=[path])
        return module.GateCache(tmp_path, git('rev-parse', 'HEAD'), '1.2.3', plan, {}, tmp_path / 'run')

    first = candidate(view, 'a')
    commands = {'后端全量': ['pytest'], '前端全量': ['vitest'], '浏览器 E2E': ['playwright'], '前端类型检查': ['tsc']}
    for title, args in commands.items():
        assert first.record(title, tmp_path, args, *evidence(tmp_path, first, title, batch=title))

    def hits(cache):
        return {title for title, args in commands.items() if cache.lookup(title, tmp_path, args)}

    def common(cache):
        return module.full_inputs(tmp_path, cache.context['commit'], file_tests=(server_tests,))['后端全量']

    second = candidate(view, 'b')
    assert common(first) == common(second)
    assert hits(second) == {'后端全量'}
    for source in loading:
        assert hits(candidate(source, 'changed')) == {'后端全量'}
        candidate(source, 'initial')
    assert hits(candidate(panel, 'changed')) == set()
    candidate(panel, 'initial')
    changed_api = candidate(api, 'changed')
    assert hits(changed_api) == set() and common(changed_api) != common(first)
    candidate(api, 'initial')
    changed_backend = candidate(backend, 'changed')
    assert hits(changed_backend) == set() and common(changed_backend) != common(first)
    candidate(backend, 'initial')
    candidate(view, 'a')
    changed_test = candidate(server_tests, 'changed')
    assert common(changed_test) == common(first)
    assert hits(changed_test) == {'前端全量', '前端类型检查', '浏览器 E2E'}
    candidate(server_tests, 'initial')
    third = candidate(runner, 'changed')
    assert hits(third) == {'后端全量', '浏览器 E2E', '前端类型检查'}
    assert third.lookup('后端全量', tmp_path, ['pytest'])['context'] == first.context
    changed_base = module.GateCache(tmp_path, third.context['commit'], '1.2.3',
                                    dict(third.plan, base=first.context['commit']), {}, tmp_path / 'run')
    assert not hits(changed_base)
    third.invalidate('后端全量', tmp_path, ['pytest'])
    assert '后端全量' not in hits(first)


def test_frontend_resume_only_completed_layers(tmp_path, monkeypatch):
    """前端中断后只复用通过层，强制重测时不传旧记录。"""
    spec = importlib.util.spec_from_file_location('resume_release', _repo.REPO_ROOT / 'scripts/ops/local_release.py')
    release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(release)
    commit, version = 'a' * 40, '1.2.3'
    production = {'version': '1.2.2', 'commit': 'b' * 40, 'backend_image': 'first'}
    plan = {'mode': 'full', 'severity': 'P0', 'base': production['commit'], 'paths': ['scripts/example.py']}
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', lambda op, *_: commit if op == 'rev-parse' else '')
    monkeypatch.setattr(release, 'release_test_plan', lambda *_: plan.copy())
    monkeypatch.setattr(release, 'check_locks', lambda *_: None)
    monkeypatch.setattr(release, 'check_production_schema', lambda *_: pytest.fail('测试失败不执行生产恢复演练'))


    command = next(args for title, _, args in release.gate_commands(plan, selection_dir=tmp_path) if title == '前端全量')
    attempts = []

    def run(_cwd, args, _env):
        if args[:len(command)] == command:
            attempts.append(args)
            if len(attempts) == 2:
                assert args[-1].startswith('--layer-evidence=')
                evidence = json.loads(release.Path(args[-1].split('=', 1)[1]).read_text())
                assert list(evidence) == ['fast']
            else:
                assert args == command
                print('==> 前端分层 fast files=38 tests=261')
            raise release.subprocess.CalledProcessError(1, args)
        return []

    monkeypatch.setattr(release, 'run_serial_gate', run)
    for fresh in (False, False, True):
        with pytest.raises(release.subprocess.CalledProcessError):
            release.run_gates(commit, version, dict(plan, fresh_checks=fresh), production_version='1.2.2', production=production)
    assert len(attempts) == 3


def test_commit_warmup_reuses_checks_without_production_or_release_pass(tmp_path, monkeypatch):
    """提交后验证与发布共用阶段证据，预检单独不能授权发布。"""
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    release = warm.release
    commit = 'a' * 40
    plan = dict(mode='static', severity='P3', base='b' * 40, paths=['docs/example.md'])
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '1')
    monkeypatch.delenv('HEIJIN_COMMIT_WARMUP', raising=False)
    monkeypatch.setattr(release, 'start_parallel_gate', lambda *_: pytest.fail('预检不能叠加并发阶段'))
    monkeypatch.setattr(release, 'git', lambda op, *_: commit if op == 'rev-parse' else '')
    monkeypatch.setattr(release, 'check_locks', lambda *_: pytest.fail('提交预检不联网重算依赖锁'))
    monkeypatch.setattr(release, 'check_production_schema', lambda *_: pytest.fail('提交预检不得接触生产'))
    calls = []
    warming = True

    def run(cwd, args, env):
        assert (env.get('HEIJIN_COMMIT_WARMUP') == '1') == warming
        if warming:
            assert env['GOMAXPROCS'] == env['RAYON_NUM_THREADS'] == '4'
        calls.append(args)
        if args[-1] == 'build':
            assert env['VITE_API_BASE'] == '/api'
        return []

    monkeypatch.setattr(release, 'run_serial_gate', run)
    passed, schema = release.run_gates(commit, '1.2.3', plan.copy(), production_version='1.2.2', warm=True)
    assert schema == '' and '线上结构恢复演练' not in passed
    report = next((tmp_path / 'outputs/local-release/reports').glob('*/release-test-report.md'))
    assert '| 结果 | 预检通过 |' in report.read_text()
    monkeypatch.setenv('HEIJIN_RELEASE_USE_TUN', '1')
    monkeypatch.setattr(release, 'check_locks', lambda *_: None)
    monkeypatch.setattr(release, 'check_production_schema', lambda *_: 'd' * 64)
    warming = False
    calls.clear()
    _, schema = release.run_gates(commit, '1.2.3', plan, production_version='1.2.2')
    assert schema == 'd' * 64
    assert set(plan['stage_cache']) == set(passed) - {'测试依赖', '前端生产构建'}
    assert len(calls) == 2


def test_commit_static_artifact_rejects_drift_and_unknown_scope(tmp_path, monkeypatch):
    """静态增量必须有同一提交、环境、阶段代次与文件内容的证明。"""
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    monkeypatch.setattr(warm, 'STATE', tmp_path)
    commit = 'a' * 40
    plan = dict(mode='selected', severity='P1', paths=['frontend/src/customers/CustomersPage.css'],
                e2e_paths=['tests/e2e/system/smoke.spec.ts'], base='b' * 40)
    assert warm.static_scope(plan)
    for path in ['frontend/nginx.conf', 'backend/app/main.py', 'VERSION', 'frontend/public/index.html']:
        assert not warm.static_scope(dict(plan, paths=plan['paths'] + [path]))
    assert not warm.static_scope(dict(plan, severity='P0'))
    assert not warm.static_scope(dict(plan, e2e_paths=[]))
    batch = tmp_path / (commit[:12] + '-one')
    dist = batch / 'dist'
    (dist / 'assets').mkdir(parents=True)
    (dist / 'index.html').write_text('<script src="/assets/app.js"></script>')
    asset = dist / 'assets/app.js'
    asset.write_text('one')
    evidence = dict(context={'commit': commit}, proofs={'前端选测': 'first'})
    monkeypatch.setattr(warm, 'static_evidence', lambda *_: evidence)
    saved = dict(evidence, files=warm.asset_hashes(dist))
    write = warm.CACHE.atomic_json
    write(batch / 'static.json', saved)
    write(batch / 'passed.json', evidence['context'])
    write(warm.static_receipt(commit), warm.CACHE.digest(saved))
    write(tmp_path / (commit + '.json'), dict(base=plan['base'], batch=batch.name))
    assert warm.checked_batch(commit, '1.2.3', plan)[0] == batch
    asset.write_text('two')
    with pytest.raises(ValueError):
        warm.checked_batch(commit, '1.2.3', plan)
    asset.write_text('one')
    evidence['proofs']['前端选测'] = 'second'
    with pytest.raises(ValueError):
        warm.checked_batch(commit, '1.2.3', plan)


def test_commit_hook_preserves_existing_hook_and_isolates_git_variables(tmp_path, monkeypatch):
    """不接管其他钩子，不将临时索引或 Git 启动器路径带进测试。"""
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    path = tmp_path / 'post-commit'
    path.write_text('echo existing')
    monkeypatch.setattr(warm, 'hook_path', lambda: path)
    with pytest.raises(ValueError, match='其他提交钩子'):
        warm.install('a'*40)
    assert path.read_text() == 'echo existing'
    monkeypatch.setattr(warm.release, 'git', lambda *_: 'GIT_INDEX_FILE\nGIT_CONFIG_COUNT')
    monkeypatch.setattr(warm.sys, 'platform', 'darwin')
    monkeypatch.setenv('GIT_INDEX_FILE', 'other')
    monkeypatch.setenv('GIT_CONFIG_COUNT', '1')
    monkeypatch.setenv('GIT_EXEC_PATH', '/test/usr/libexec/git-core')
    monkeypatch.setenv('PATH', '/test/usr/libexec/git-core:/bin')
    monkeypatch.setenv('CPATH', '/opt/private/custom')
    monkeypatch.setenv('LIBRARY_PATH', '/usr/local/lib')
    env = warm.hook_environment()
    assert 'GIT_INDEX_FILE' not in env and 'GIT_EXEC_PATH' not in env
    assert env['PATH'] == '/bin' and 'LIBRARY_PATH' not in env
    assert env['CPATH'] == '/opt/private/custom' and env['GIT_CONFIG_COUNT'] == '1'


def test_finder_delta_limits_reuse_to_verified_private_finder_changes():
    """找号补测需覆盖正式候选与完整验证之间的每笔增量，禁止遗漏及夹带跨域改动。"""
    import runpy

    delta = runpy.run_path(str(_repo.REPO_ROOT / "scripts/ops/release/finder_delta.py"))
    source, one, two = "a" * 40, "b" * 40, "c" * 40
    first = "backend/app/workbench/ai_finder/requirements.py"
    last = "backend/app/workbench/ai_finder/detail_review.py"
    paths = [first, last, "docs/testing/测试用例库.csv"]
    receipts = [source, one, two]
    diff = {(source, one): [first], (one, two): [last]}
    check = delta["verified_changes"]
    assert check(source, paths, receipts, lambda a, b: diff[a, b]) == [one, two]
    for extra in ("backend/app/workbench/ai_finder/router.py", "backend/app/core/settings.py",
                  "frontend/src/app/App.tsx", "backend/alembic/versions/0024.py", "tests/e2e/smoke.spec.ts"):
        with pytest.raises(ValueError):
            check(source, [*paths, extra], receipts, lambda a, b: diff[a, b])
    for incomplete in ([], [source], [source, one]):
        with pytest.raises(ValueError):
            check(source, paths, incomplete, lambda a, b: diff[a, b])
    with pytest.raises(ValueError):
        check(source, paths, receipts, lambda a, b: None)


def test_finder_delta_rechecks_all_full_suite_evidence(tmp_path):
    """完整证据必须来自同一份成功报告，不能接受缺层、失败、错误候选或已失效缓存。"""
    import runpy

    verify = runpy.run_path(str(_repo.REPO_ROOT / "scripts/ops/release/finder_delta.py"))["full_proof"]
    module = cache_module()
    source = "a" * 40
    plan = {"mode": "full", "severity": "P0", "base": "b" * 40, "paths": ["frontend/src/app/App.tsx"]}
    cache = module.GateCache(tmp_path, source, "1.2.3", plan, {}, tmp_path/"run")
    titles = ("后端全量", "前端全量", "浏览器 E2E")
    commands = [(t, tmp_path, [t]) for t in titles]
    report, log = evidence(tmp_path, cache, title=titles[0])
    report.write_text(report.read_text() + "| 结果 | 预检通过 |\n" + "".join(f"| {t} | 通过 |\n" for t in titles[1:]))
    log.write_text(log.read_text() + "==> 前端全量\n==> 浏览器 E2E\n50 passed in 2.3s\n"
                   + "".join(f"==> {label} files=1 tests=5\n" for label in module.WEB_LAYERS)
                   + "全量核对：计划 16，全部通过\n")
    for title, cwd, args in commands:
        assert cache.record(title, cwd, args, report, log)
    assert verify(module, cache, commands)["commit"] == source
    original = log.read_text()
    log.write_text(original.replace("全部通过", "未通过"))
    with pytest.raises(ValueError):
        verify(module, cache, commands)
    log.write_text(original)
    cache.invalidate(*commands[1])
    with pytest.raises(ValueError):
        verify(module, cache, commands)


def test_finder_delta_rejects_unverified_tail_and_preserves_build_and_drill(monkeypatch):
    """缺失完整提交号或删减选测清单时阻断，补测仍须构建、恢复演练和镜像检查。"""
    spec = importlib.util.spec_from_file_location('finder_release', _repo.REPO_ROOT / 'scripts/ops/local_release.py')
    release = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(release)
    source, verified, pending = 'a' * 40, 'b' * 40, 'c' * 40
    logic = 'backend/app/workbench/ai_finder/matching.py'
    production = {'increments': {'commits': [source, verified]}}
    full = {'base': 'd' * 40, 'mode': 'full', 'severity': 'P0', 'paths': [logic]}
    monkeypatch.setattr(release, 'release_test_plan', lambda *_: full)
    with pytest.raises(ValueError, match='完整'):
        release.finder_test_plan(source[:9], pending, '1.2.3', production)
    tests = ['tests/backend/integration/workbench/ai_finder/test_ai_finder_training.py']
    selected = dict(full, mode='selected', backend_paths=tests, frontend_paths=tests,
                    e2e_mode='none', finder_delta={'commit': source})
    monkeypatch.setattr(release, 'finder_test_plan', lambda *_: selected)
    release.validate_test_plan(selected, verified, production, '1.2.3')
    for key, value in [('backend_paths', []), ('finder_delta', {'commit': source, 'stages': {}})]:
        with pytest.raises(ValueError):
            release.validate_test_plan({**selected, key: value}, verified, production, '1.2.3')
    gates = set(release.required_gates(selected))
    assert {'后端选测', '前端生产构建', '线上结构恢复演练', '迁移基线', '镜像架构和内容'} <= gates
    assert not gates.intersection({'后端全量', '前端全量', '浏览器 E2E'})


def test_finder_delta_replay_checks_content_when_generated_counts_differ(tmp_path):
    """独立重放不带入并行页面，统计重生成后仍逐一核对找号代码、测试和新增用例。"""
    import runpy
    import subprocess

    release = _repo.REPO_ROOT / 'scripts/ops/release'
    merge = runpy.run_path(str(release / 'merge_increments.py'))['reconcile']
    delta = runpy.run_path(str(release / 'finder_delta.py'))

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=tmp_path, text=True).strip()

    def write(name, content):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content + '\n')

    def commit(message):
        git('add', '--', 'backend', 'tests', 'docs')
        git('commit', '-qm', message)
        return git('rev-parse', 'HEAD')

    git('init', '-q', '-b', 'dev')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@example.invalid')
    logic, test = delta['FINDER'] + 'requirements.py', delta['TESTS'] + 'test_ai_finder_training.py'
    md, csv = 'docs/testing/测试用例库.md', 'docs/testing/测试用例库.csv'
    write(logic, 'old')
    write(test, 'old test')
    write(md, '> 生成时间：旧')
    write(csv, 'header')
    base = commit('full')
    git('switch', '-qc', 'other')
    write('docs/other.md', 'parallel')
    write(md, '> 生成时间：并行')
    commit('other')
    write(logic, 'new')
    write(test, 'new test')
    write(md, '> 生成时间：来源\n| IT-A01-2010 | 测试 |')
    write(csv, 'header\nIT-A01-2010,' + test)
    source = commit('finder')
    git('switch', '-q', 'dev')
    git('restore', '--source', source, '--', logic, test, csv)
    write(md, '> 生成时间：重建\n| IT-A01-2010 | 测试 |')
    candidate = commit('replay')
    assert not (tmp_path / 'docs/other.md').exists()
    state = {'commits': [source]}
    assert merge(tmp_path, state)['included'] == [source]
    assert delta['receipt_chain'](tmp_path, base, candidate, [base, source]) == [source]
    write(md, '> 生成时间：重建\n| IT-A01-2010 | 改动 |')
    commit('incorrect row')
    with pytest.raises(ValueError, match='冲突'):
        merge(tmp_path, state)
    write(logic, 'unverified')
    changed = commit('unverified')
    with pytest.raises(ValueError):
        delta['receipt_chain'](tmp_path, base, changed, [base, source])


@pytest.mark.parametrize('mode', ['full', 'selected'])
def test_version_only_release_uses_completed_warmup_and_rechecks_source(tmp_path, mode):
    """升版只复用已完成预热的同范围测试；改源码、基准、命令、环境或作废证据均须重跑。"""
    import subprocess

    module = cache_module()

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    def commit(files):
        for name, value in files.items():
            path = tmp_path / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(value)
        git('add', '--', *files)
        git('commit', '-qm', 'fixture')
        return git('rev-parse', 'HEAD')

    git('init', '-q')
    base = commit({'VERSION': '1.2.3', 'frontend/VERSION': '1.2.3', 'frontend/H5/VERSION': '1.0.0',
                   'docs/版本管理.md': '## 版本发布记录\n\n### V1.2.3\n'})
    source = commit({'frontend/src/orders.ts': 'export const count = 1'})
    plan = dict(mode=mode, severity='P0' if mode == 'full' else 'P1', base=base, paths=['frontend/src/orders.ts'])
    stage = '前端全量' if mode == 'full' else '前端选测'
    command = [stage, tmp_path, ['npm', 'run', 'test']]
    old = module.GateCache(tmp_path, source, '1.2.3', plan, {}, tmp_path)
    report, log = evidence(tmp_path, old, stage)
    assert old.record(*command, report, log)
    metadata = {'VERSION': '1.2.4', 'frontend/VERSION': '1.2.4', 'frontend/H5/VERSION': '1.0.1',
                'docs/版本管理.md': '## 版本发布记录\n\n### V1.2.4\n更新说明\n\n### V1.2.3\n'}
    target = commit(metadata)
    current = dict(plan, paths=sorted([*metadata, *plan['paths']]))

    def candidate(sha=target, env=None, **changes):
        return module.GateCache(tmp_path, sha, '1.2.4', dict(current, **changes), env or {}, tmp_path)

    assert candidate().lookup(*command) is None
    old.publish_warmup([command])
    proof = candidate().lookup(*command)
    assert proof and proof['context']['commit'] == source
    module.validate_evidence(proof, tmp_path, target, '1.2.4', current)
    assert candidate().lookup('前端生产构建', tmp_path, ['npm', 'run', 'build']) is None
    assert candidate().lookup(stage, tmp_path, ['npm', 'run', 'other']) is None
    assert candidate(base='f' * 40).lookup(*command) is None
    assert candidate(env={'CI': 'true'}).lookup(*command) is None
    assert candidate(e2e_mode='none').lookup(*command) is None
    assert candidate(fresh_checks=True).lookup(*command) is None
    receipt = module.warm_receipt(source)
    content = receipt.read_bytes()
    receipt.write_text('{}')
    assert candidate().lookup(*command) is None
    with pytest.raises(ValueError):
        module.validate_evidence(proof, tmp_path, target, '1.2.4', current)
    receipt.write_bytes(content)
    git('checkout', '--detach', '-q', source)
    edited = commit({**metadata, 'docs/版本管理.md': metadata['docs/版本管理.md'].replace('V1.2.3', 'V0.0.0')})
    assert candidate(edited).lookup(*command) is None
    git('checkout', '--detach', '-q', source)
    changed = commit({**metadata, 'frontend/src/orders.ts': 'export const count = 2'})
    assert candidate(changed).lookup(*command) is None
    with pytest.raises(ValueError):
        module.validate_evidence(proof, tmp_path, changed, '1.2.4', current)
    candidate().invalidate(*command)
    assert candidate().lookup(*command) is None
    with pytest.raises(ValueError):
        module.validate_evidence(proof, tmp_path, target, '1.2.4', current)
    old.invalidate(*command)
    assert candidate().lookup(*command) is None
    with pytest.raises(ValueError):
        module.validate_evidence(proof, tmp_path, target, '1.2.4', current)


def test_release_metadata_does_not_start_click_performance_gate():
    """仅发布元数据不触发点击巡检，业务开发仍按板块检查。"""
    import runpy
    affected = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/performance_gate.py'))['affected']
    metadata = ['VERSION', 'frontend/VERSION', 'frontend/H5/VERSION', 'docs/版本管理.md']
    assert affected(metadata) == []
    assert affected([*metadata, 'frontend/src/business/OrdersPage.tsx']) == ['business']


def test_release_after_warmup_rebuilds_and_drills_without_repeating_suites(tmp_path, monkeypatch):
    """真实 Git 升版前后使用同一预热记录，构建、依赖锁和生产演练仍实跑。"""
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    release = warm.release

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    git('init', '-q')
    (tmp_path / '.gitignore').write_text('outputs/\nshared-evidence/\n')
    (tmp_path / 'VERSION').write_text('1.2.3\n')
    git('add', '--', '.gitignore', 'VERSION')
    git('commit', '-qm', 'base')
    base = git('rev-parse', 'HEAD')
    (tmp_path / 'code.py').write_text('x = 1\n')
    git('add', '--', 'code.py')
    git('commit', '-qm', 'source')
    source = git('rev-parse', 'HEAD')
    monkeypatch.setattr(warm, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', git)
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    monkeypatch.delenv('ERP_RELEASE_GATE', raising=False)
    calls = []

    def run(_cwd, args, env):
        if args[-1] == 'check':
            assert env['ERP_RELEASE_GATE'] == '1'
        calls.append(args[-1])
        return []

    monkeypatch.setattr(release, 'run_serial_gate', run)
    monkeypatch.setattr(release, 'check_locks', lambda env: calls.append('locks'))
    monkeypatch.setattr(release, 'check_production_schema', lambda env: calls.append('drill') or 'c' * 64)
    warm.snapshot(base, source, tmp_path / 'outputs/warm')
    assert 'build' in calls and 'drill' not in calls
    preview = release.gate_preview(dict(source_commit=source, production_in_source='ancestor',
                                        suggested_patch_version='1.2.4'), dict(commit=base, version='1.2.3'))
    assert {'前端全量', '后端全量', '浏览器 E2E'} <= set(preview['reusable'])
    assert preview['candidate_version'] == '1.2.4'
    (tmp_path / 'VERSION').write_text('1.2.4\n')
    git('commit', '-qm', 'release', '--', 'VERSION')
    target = git('rev-parse', 'HEAD')
    plan = release.release_test_plan(target, {'commit': base})
    calls.clear()
    passed, schema = release.run_gates(target, '1.2.4', plan, production_version='1.2.3')
    assert schema == 'c' * 64 and calls == ['locks', '--check', 'build', 'drill']
    assert set(plan['stage_cache']) == set(passed) - {'依赖锁文件一致性', '测试依赖', '前端生产构建', '线上结构恢复演练'}
    release.validate_test_plan(plan, target, {'commit': base}, '1.2.4')

    # 阶段无命中时正式并行发包也必须核对三路逐项记录。
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '1')
    dispatched = set()
    original = release.runpy.run_path
    def verify(cache, module, title, cwd, args, env, runner, check, **kwargs):
        assert env['HEIJIN_COMMIT_WARMUP'] == '1'
        check()
        dispatched.add(title)
        return []
    def load(path, *args, **kwargs):
        if str(path).endswith(('web_evidence.py', 'file_evidence.py')):
            return {'run_web': verify, 'run_selected': verify}
        return original(path, *args, **kwargs)
    pending = release.warm_test_plan(target, {'commit': base})
    assert pending['mode'] == 'incremental'
    monkeypatch.setattr(release.runpy, 'run_path', load)
    release.run_gates(target, '1.2.4', pending, production_version='1.2.3')
    assert dispatched == {'后端全量', '前端全量', '浏览器 E2E'}


def test_daily_performance_gate_reuses_only_verified_candidate(tmp_path, monkeypatch, capsys):
    """双端日常检查仅一轮，提交复用通过证据，后端变化只复用前端产物。"""
    import runpy
    gate = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/performance_gate.py'))
    monkeypatch.setattr(gate['os'], 'getloadavg', lambda: (0, 0, 0))
    daily = gate['daily']
    env = daily.__globals__
    folder = tmp_path / 'after'
    folder.mkdir()
    (folder / 'backend').mkdir()
    app = folder / 'backend/app.py'
    app.write_text('one')
    out = tmp_path / 'reports'
    out.mkdir()
    calls = []

    def sample(folder, targets, rounds, report, *, pages, dist, build):
        calls.append((rounds, bool(dist)))
        if not dist:
            build.mkdir()
            (build / 'index.html').write_text('built')
        rows = [dict(device=d, center='资金', label='资金', phase='进入', round=1, data=750,
                     shell=10, errors=[], requests=[]) for d in ('PC', 'H5')]
        report.mkdir()
        (report / 'audit.json').write_text(json.dumps(dict(rows=rows)))
        (report / 'report.md').write_text('done')
        return rows

    monkeypatch.setitem(env, 'sample', sample)
    args = (folder, out, 'base', ['funds'], {})
    daily(*args, False)
    daily(*args, False)
    assert calls == [(1, False)]
    assert capsys.readouterr().err.count('日常耗时警告') == 4
    evidence = json.loads(next(out.glob('gate-*/gate.json')).read_text())
    assert not evidence['blocking'] and len(evidence['warnings']) == 2
    app.write_text('two')
    daily(*args, False)
    assert calls[-1] == (1, True)
    cached = json.loads((out / f"daily-cache-{gate['scope_id'](['funds'], {})}.json").read_text())
    (out / cached['folder'] / 'after/audit.json').write_text('{}')
    daily(*args, False)
    assert calls == [(1, False), (1, True), (1, True)]
    valid = json.loads((out / cached['folder'] / 'gate.json').read_text())
    assert valid['issues']['PC/资金/资金/进入']['after'] == 750
    assert not valid['blocking']
    # 既有超标保留，已达标后再次超过不及格线时，不能被缓存洗成历史问题。
    history = gate['history']
    policy = gate['POLICY']
    request = dict(path='/api/example', serverMs=320, sql=21, slowestMs=80)
    row = dict(device='PC', center='资金', label='资金', phase='进入', data=751, requests=[request])
    values = history.metrics([row], policy)
    changes, blocking = history.compare([row], policy, {name: limit for name, (_, limit) in values.items()})
    assert len(blocking) == 3 and len(changes) == 4
    assert not history.compare([row], policy, {})[1]
    assert not history.compare([row], policy, {k: v for k, (v, _) in values.items()})[1]
    previous = dict(profile=['same'], metrics={k: cap for k, (_, cap) in values.items()})
    state = tmp_path / 'history.json'
    history.update_history(state, out, ['same'], [dict(row, data=501, requests=[])], policy, previous)
    assert history.history(state, ['different']) == {}
    assert len(history.compare([row], policy, history.history(state, ['same'])['metrics'])[1]) == 3
    rows = [
        dict(device=d, center='资金', label='资金', phase='进入', round=1, data=30,
             shell=10, errors=[], requests=[]) for d in ('PC', 'H5')]
    for bad in (rows[:1], [dict(rows[0], errors=['目标未激活']), rows[1]],
                [dict(rows[0], data=None), rows[1]],
                [dict(rows[0], requests=[{'status': 503}]), rows[1]]):
        monkeypatch.setitem(env, 'sample', lambda *a, **kw: bad)
        with pytest.raises(ValueError, match='缺少双端入口|失败或缺测'):
            daily(*args, True)
        assert not (out / f"daily-cache-{gate['scope_id'](['funds'], {})}.json").exists()


def test_performance_report_grades_coverage_and_merge():
    """性能单轮逐项分级、覆盖缺口、数据库预算与附件分区保护。"""
    import subprocess
    subprocess.run(['node', '--input-type=module', '-e', """
        import assert from 'node:assert/strict';
        import { readFileSync } from 'node:fs';
        import { evaluate, policy, sqlWarnings, stats } from './metrics.mjs';
        import { report, analyze } from './report.mjs';
        import { gaps, centers } from './coverage.mjs';
        import { mergeReport, updateWarnings } from './publish.mjs';
        const change = {before:50,after:320,limit:200,state:'新增严重退化'};
        const warn = updateWarnings('\\n## 待优化\\n', {observed:['a','b'],changes:{a:change,b:change}},'time','path');
        const fixed = updateWarnings(warn,{observed:['a'],changes:{}},'later','path');
        assert.ok(!fixed.includes('- a ｜') && fixed.includes('- b ｜') && fixed.includes('* later ｜ a'));
        const docs = readFileSync('../../../../docs/性能场景清单.md','utf8');
        for (const [center,path,labels] of Object.values(centers))
          assert.ok(docs.includes([center,'#/'+path,labels.join('、')].join(' | ')));
        assert.deepEqual([70,100,150,151,null].map(x=>evaluate('dialog','PC',x).grade),
          ['优秀','建议','及格','不及格','缺测']);
        assert.equal(evaluate('firstRow','PC',301).excess,1);
        assert.equal(evaluate('firstRow','H5',301).excess,0);
        assert.equal(stats(Array(10).fill(1)).p95,null);
        assert.equal(stats(Array.from({length:30},(_,i)=>i+1)).p95,29);
        assert.equal(stats([...Array(99).fill(1),null]).p99,null);
        assert.equal(stats(Array(100).fill(1)).p99,1);
        assert.deepEqual(sqlWarnings(policy.sql),[]);
        assert.equal(sqlWarnings({sql:21,dbMs:101,slowestMs:51}).length,4);
        const cfg = {targets:['business'],pages:{business:['订单台账']},rounds:1,lag:0,version:3};
        const rows = ['PC','H5'].flatMap(device=>['进入','首访','回访'].map(phase=>({
          device,center:'业务',label:phase==='进入'?'业务':'订单台账',phase,round:1,
          errors:[],requests:[],shell:3,data:12
        })));
        assert.deepEqual(gaps(rows,cfg),[]);
        assert.equal(gaps(rows.filter((_,i)=>i!==1),cfg).length,1);
        const request = {...policy.sql,path:'/api/a',serverMs:201,status:200};
        rows[0].requests = [request,{...request,serverMs:20}];
        const text = report(rows,null,cfg);
        assert.doesNotMatch(text,/P50|P95|P99/);
        assert.ok(text.includes('50.00%') && text.includes('/api/a #2'));
        assert.equal(analyze(rows).requests[0].excess,1);
        Object.assign(request, {checkoutMs:79,openMs:0,pingMs:53});
        assert.ok(report(rows,null,cfg).includes('同次获取连接中建连 0 ms、探活 53 ms、其他 26.00 ms'));
        rows[0].data = null;
        assert.equal(analyze(rows).pages[0].grade,'缺测');
        const full = mergeReport('标题\\n## 待优化\\n人工记录','全站',true);
        const partial = mergeReport(full,'局部',false);
        assert.equal(mergeReport(partial,'局部',false),partial);
        assert.ok(partial.includes('全站') && partial.endsWith('人工记录'));
        assert.throws(()=>mergeReport('无边界','新的',true));
    """], cwd=_repo.REPO_ROOT / 'frontend/scripts/testing/performance', check=True)


def test_performance_gate_task_files_and_type_only_changes(monkeypatch, tmp_path, capsys):
    """并行改动仅按任务文件选测，纯声明不扩大范围，丢失运行时代码仍做全站检查。"""
    import runpy
    import sys

    gate = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/performance_gate.py'))
    env = gate['main'].__globals__
    detail = 'frontend/src/business/shared/order_detail/OrderDetailAllocationSection.tsx'
    ledger = 'frontend/H5/business/orders/ledger/H5OrderLedgerDetail.tsx'
    types = 'frontend/src/shared/api/types/profitAllocation.ts'
    concurrent = 'frontend/scripts/testing/performance/audit.mjs'
    changes = {detail, ledger, types, concurrent, 'package-lock.json'}
    monkeypatch.setitem(env, 'changed_paths', lambda: changes)
    monkeypatch.setitem(env, 'git', lambda *args: 'export interface Previous {}')
    monkeypatch.setenv('ERP_PERF_FILES', ledger + '\n' + types)
    monkeypatch.setattr(sys, 'argv', ['performance_gate.py', '--list'])
    gate['main']()
    preview = capsys.readouterr().out
    assert '纯类型声明' in preview
    assert '选测页面 {"business": ["订单台账"]}' in preview
    assert '性能巡检范围 business\n' in preview
    assert set(gate['affected'](changes)) == set(gate['CENTERS'])
    assert gate['affected']([detail]) == ['business', 'customers', 'funds', 'operations', 'workbench']
    pages = gate['selected_pages']([detail], gate['affected']([detail]))
    assert '人员业绩' in pages['operations'] and '资金明细' in pages['funds']
    scenes = json.loads((gate['PERFORMANCE'] / 'scenes.json').read_text())
    assert all(set(labels) <= set(scenes[center][2]) for center, labels in pages.items())
    for invalid in ([], [''], [ledger, 'missing.ts']):
        with pytest.raises(ValueError):
            gate['task_paths'](changes, invalid)
    monkeypatch.setattr(sys, 'argv', ['performance_gate.py', '--formal'])
    with pytest.raises(ValueError, match='正式对照'):
        gate['main']()
    monkeypatch.setitem(env, 'git', lambda *args: 'export const runtime = 1;')
    assert gate['runtime_paths']({types}) == {types}
    # 实际日常入口与预览一致，不启动浏览器或写入共享报告。
    monkeypatch.setattr(sys, 'argv', ['performance_gate.py', '--files', ledger])
    monkeypatch.setitem(env, 'ROOT', tmp_path)
    monkeypatch.setitem(env, 'snapshot', lambda *args: None)

    def record(folder, parent, base, targets, pages, fresh):
        assert targets == ['business'] and pages == {'business': ['订单台账']}
        (parent / 'gate.json').write_text('{}')
        return parent

    monkeypatch.setitem(env, 'daily', record)
    monkeypatch.setattr(env['subprocess'], 'run', lambda *args, **kwargs: None)
    gate['main']()
    gate_file = tmp_path / 'outputs/performance/gate.json'
    assert gate_file.exists()

    def blocked(*args):
        gate_file.write_text(json.dumps({'blocking': ['PC/订单台账']}))
        return gate_file.parent

    monkeypatch.setitem(env, 'daily', blocked)
    with pytest.raises(ValueError, match='新增严重退化'):
        gate['main']()


def test_performance_gate_page_selection_and_formal_coverage(tmp_path, monkeypatch):
    """按页签选测，公共层扩大覆盖，正式对照独立运行两版十轮。"""
    import runpy
    import sys
    gate = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/performance_gate.py'))
    rules = {"backend/app/shared/notification_rules.py"}
    assert gate["selected_pages"](rules, gate["affected"](rules))["settings"] == ["配置中心"]
    assert "customers" not in gate["affected"](rules)
    assert gate["ORDER_DETAIL_PAGES"]["operations"] == ["经营总览", "业务分析", "人员业绩"]
    paths = {'frontend/H5/finance/reconciliation/H5Reconciliation.tsx'}
    assert gate['selected_pages'](paths, ['funds']) == {'funds': ['对账', '新增对账']}
    assert gate['selected_pages'](paths | {'frontend/src/finance/FinancePage.tsx'}, ['funds']) == {}
    assert gate['selected_pages'](paths | {'frontend/src/shared/ui/PageLoading.css'}, ['funds']) == {}
    main = gate['main']
    env = main.__globals__
    monkeypatch.setitem(env, 'ROOT', tmp_path)
    monkeypatch.setitem(env, 'git', lambda *a: pytest.fail('提交阶段不应读取仓库或执行巡检'))
    monkeypatch.setattr(sys, 'argv', ['performance_gate.py', '--staged'])
    main()
    assert 'install' not in gate
    import json
    scripts = json.loads((_repo.REPO_ROOT / 'frontend/package.json').read_text())['scripts']
    assert 'perf:install' not in scripts
    assert 'performance_gate.py --postcheck' in scripts['postcheck']
    monkeypatch.setitem(env, 'changed_paths', lambda: paths)
    monkeypatch.setitem(env, 'git', lambda *a: 'base')
    monkeypatch.setitem(env, 'snapshot', lambda *a: None)
    from types import SimpleNamespace
    monkeypatch.setitem(env, 'shutil', SimpleNamespace(copytree=lambda *a, **kw: None, copy2=lambda *a: None))
    monkeypatch.setitem(env, 'measurements', lambda *a: {})
    calls = []

    def sample(folder, targets, rounds, out, baseline=None):
        calls.append((folder.name, rounds, bool(baseline)))
        out.mkdir(parents=True)
        return []

    monkeypatch.setitem(env, 'sample', sample)
    monkeypatch.setattr(sys, 'argv', ['performance_gate.py', '--formal'])
    main()
    assert calls == [('before', 10, False), ('after', 10, True)]
    monkeypatch.setitem(env, 'measurements', lambda *a: {('PC', '资金', '资金', '进入'): [750] * 10})
    with pytest.raises(ValueError, match='正式性能验收未通过'):
        main()


def _document_report(args, skipped=0):
    from pathlib import Path
    report = Path(next(arg.split('=', 1)[1] for arg in args if arg.startswith('--junitxml=')))
    report.write_text(f'<testsuites><testsuite tests="1" failures="0" errors="0" skipped="{skipped}">'
                      '<testcase name="test_doc"/></testsuite></testsuites>')
    return report


def test_document_warmup_reuses_only_complete_passes(tmp_path, monkeypatch):
    """文档预热必须拦截失败和跳过，环境变化或报告损坏时重新执行，不签发发布凭据。"""
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm

    base, commit = 'b' * 40, 'c' * 40
    output = tmp_path / 'batch'
    plan = dict(base=base, paths=['.github/pull_request_template.md'], mode='full', severity='P0')
    monkeypatch.setattr(warm.release, 'git', lambda *args: commit if args[0] == 'rev-parse'
                        else base if args[0] == 'merge-base' else '' if args[0] == 'status' else '1.2.3')
    monkeypatch.setattr(warm.release, 'warm_test_plan', lambda *args, **kwargs: plan)
    monkeypatch.setattr(warm.release, 'run_gates', lambda *a, **kw: pytest.fail('文档专项不应进入发布门禁'))
    reports = []

    def run(cwd, args, env):
        reports.append(_document_report(args, skipped=int(len(reports) == 1)))
        if len(reports) == 1:
            raise subprocess.CalledProcessError(1, args)

    monkeypatch.setattr(warm.release, 'run_serial_gate', run)
    with pytest.raises(ValueError, match='文档契约检查失败'):
        warm.snapshot(base, commit, output)
    with pytest.raises(ValueError, match='文档契约'):
        warm.snapshot(base, commit, output)
    warm.snapshot(base, commit, output)
    warm.snapshot(base, commit, output)
    assert len(reports) == 3
    reports[-1].write_text('<truncated>')
    warm.snapshot(base, commit, output)
    assert len(reports) == 4
    monkeypatch.setenv('DOC_TEST_INPUT', 'changed')
    warm.snapshot(base, commit, output)
    assert len(reports) == 5
    assert not (output / 'passed.json').exists()
    assert not warm.CACHE.warm_receipt(commit).exists()
    for path in ('.github/workflows/backend-gate.yml', 'docs/版本管理.md', 'backend/app/main.py'):
        assert not warm.documents_only([*plan['paths'], path])


def test_mixed_document_warmup_keeps_pc_h5_gates_and_invalidates_cache(tmp_path, monkeypatch):
    """PC、H5 混改应保留原门禁，失败不得签发凭据，同一候选可复用，换提交须重测。"""
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm

    base, commit = 'b' * 40, 'c' * 40
    doc = 'docs/数据字典.md'
    plan = dict(base=base, mode='selected', severity='P1', e2e_mode='none')
    monkeypatch.setattr(warm.release, 'git', lambda *args: commit if args[0] == 'rev-parse'
                        else base if args[0] == 'merge-base' else '' if args[0] == 'status' else '1.2.3')
    monkeypatch.setattr(warm.release, 'warm_test_plan', lambda *args, **kwargs: plan)
    reports, gates, published = [], [], []

    def document_gate(cwd, args, env):
        reports.append(_document_report(args))
        if len(reports) == 1:
            raise subprocess.CalledProcessError(1, args)

    def original_gates(sha, version, selected, **kwargs):
        gates.append(warm.release.required_gates(selected))
        return gates[-1], None

    monkeypatch.setattr(warm.release, 'run_serial_gate', document_gate)
    monkeypatch.setattr(warm.release, 'run_gates', original_gates)
    monkeypatch.setattr(warm.CACHE.GateCache, 'publish_warmup', lambda self, commands: published.append(commit))
    pc = 'frontend/src/workbench/WorkbenchPage.tsx'
    h5 = 'frontend/H5/workbench/notifications/H5LatestMessages.tsx'
    for commit, page in [('c' * 40, pc), ('d' * 40, h5)]:
        plan.update(paths=[doc, page], backend_paths=[page], frontend_paths=[page])
        expected = warm.release.required_gates(plan)
        if not reports:
            with pytest.raises(ValueError, match='文档契约'):
                warm.snapshot(base, commit, tmp_path)
            assert not published and not (tmp_path / 'passed.json').exists()
            assert gates == [expected]
        before = len(reports)
        warm.snapshot(base, commit, tmp_path)
        warm.snapshot(base, commit, tmp_path)
        assert len(reports) == before + 1
        assert gates[-2:] == [expected, expected] and published[-2:] == [commit, commit]
    commit = 'e' * 40
    warm.snapshot(base, commit, tmp_path)
    assert len(reports) == 4
    plan.update(warm_paths=[h5], warm_previous={'commit': commit})
    commit = 'f' * 40
    warm.snapshot(base, commit, tmp_path)
    assert len(reports) == 4 and published[-1] == commit


def test_mixed_document_warmup_checks_actual_backend_selection(monkeypatch):
    """只有实际覆盖文档契约的全量、单元、冒烟、目录或文件选测才能免除补测。"""
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm

    doc = 'docs/接口与权限契约.md'
    contract = 'tests/backend/unit/system/contracts/test_document_contract.py'
    other = 'tests/backend/unit/system/contracts/test_api_contract.py'
    plan = dict(mode='selected', paths=[doc, other], e2e_mode='none')
    for mode in ('full', 'unit'):
        assert warm.backend_covers_documents(dict(plan, mode=mode))
    assert not warm.backend_covers_documents(dict(plan, mode='full', frontend_only=True))
    for target, covered in [(contract, True), ('tests/backend/unit/system/contracts', True), (other, False)]:
        assert warm.backend_covers_documents(dict(plan, backend_special=True, backend_paths=[target])) == covered
    assert warm.backend_covers_documents(dict(plan, backend_paths=['backend/app/customers/shared/list_filters.py']))
    assert not warm.backend_covers_documents(dict(plan, backend_paths=[other]))
    assert warm.backend_covers_documents(dict(plan, backend_paths=[doc, other]))
    monkeypatch.setattr(warm.release, 'PY313', '/missing/python')
    assert not warm.backend_covers_documents(dict(plan, backend_paths=[doc, other]))


def test_incremental_warmup_covers_skipped_commits_and_replays_release_chain(tmp_path, monkeypatch):
    """增量预热按最近有效祖先补测，保留完整发布差异；中途失败、升版及证据失效不可漏测。"""
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    release = warm.release

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    def change(name, text):
        file = tmp_path / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        git('add', '--', name)
        git('commit', '-qm', name)
        return git('rev-parse', 'HEAD')

    git('init', '-q')
    change('.gitignore', 'outputs/\nshared-evidence/\n')
    style = 'frontend/src/shared/ui/Example.css'
    change(style, '.example { color: red; }')
    change(warm.CACHE._PANEL_TEST, 'PANEL_SOURCES = {}')
    template = '.github/pull_request_template.md'
    change(template, '原清单')
    base = change('VERSION', '1.2.3')
    state = {'commit': base, 'version': '1.2.3'}
    monkeypatch.setattr(warm, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', git)
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    calls = []

    outer = tmp_path / 'outputs' / 'parent'
    outer.mkdir(parents=True)
    monkeypatch.setenv('HEIJIN_CASE_PLAN', str(outer))
    monkeypatch.setenv('PYTEST_ADDOPTS', f'--junitxml={outer}/parent.xml -p backend_cases -n 1')
    with monkeypatch.context() as custom:
        custom.setenv('PYTEST_ADDOPTS', '-m db')
        assert release.gate_environment(warm.CACHE)['PYTEST_ADDOPTS'] == '-m db'

    def simulated_gate(cwd, args, env):
        calls.append(args)
        if 'HEIJIN_CASE_PLAN' in env:
            from pathlib import Path
            work = Path(env['HEIJIN_CASE_PLAN'])
            assert work != outer and str(outer) not in env['PYTEST_ADDOPTS']
            paths = [path for path in args if path.startswith('tests/backend/')]
            nodes = [path + '::' + Path(path).stem for path in paths]
            (work / 'selection-local.json').write_text(json.dumps([[], nodes]))
            (work / 'reports.json').write_text(json.dumps(dict.fromkeys(nodes, ['setup', 'call', 'teardown'])))
            cases = ''.join(f'<testcase file="{path}"/>' for path in paths)
            (work.parent / 'backend-files.xml').write_text(
                f'<testsuites><testsuite tests="{len(paths)}">{cases}</testsuite></testsuites>')
        return []

    monkeypatch.setattr(release, 'run_serial_gate', simulated_gate)
    monkeypatch.setattr(release, 'check_locks', lambda env: None)
    monkeypatch.setattr(release, 'check_production_schema', lambda env: 'd' * 64)

    def snapshot(sha):
        calls.clear()
        warm.snapshot(base, sha, tmp_path / 'outputs' / sha)
        return json.loads(warm.CACHE.warm_receipt(sha).read_text())

    critical = 'backend/app/core/identity.py'
    anchor = change(critical, 'a = 1')
    anchor_plan = snapshot(anchor)['plan']
    assert anchor_plan['mode'] == 'incremental'
    release.validate_test_plan(anchor_plan, anchor, state, '1.2.3')
    with pytest.raises(ValueError):
        release.validate_test_plan(dict(anchor_plan, fresh_checks=True), anchor, state, '1.2.3')
    a = 'tests/backend/unit/customers/test_first.py'
    b = 'tests/backend/unit/customers/test_second.py'
    change(a, 'def test_first(): pass')
    step = change(b, 'def test_second(): pass')
    plan = snapshot(step)['plan']
    assert not list(outer.iterdir())
    assert plan['mode'] == 'selected' and plan['backend_tests'] == [a, b]
    assert plan['base'] == base and plan['paths'] == sorted([critical, a, b])
    assert plan['warm_previous']['commit'] == anchor
    assert any(a in args and b in args for args in calls)

    def document_gate(cwd, args, env):
        calls.append(args)
        _document_report(args)

    with monkeypatch.context() as patch:
        patch.setattr(release, 'run_serial_gate', document_gate)
        for path in (template, 'docs/说明.md'):
            doc = change(path, '文字修正')
            calls.clear()
            warm.snapshot(base, doc, tmp_path / 'outputs' / doc)
            assert len(calls) == 1
            assert 'tests/backend/unit/system/contracts/test_document_contract.py' in calls[0]
            assert 'not db' in calls[0]
            assert not warm.CACHE.warm_receipt(doc).exists()
            assert release.warm_test_plan(doc, state)['mode'] == 'incremental'
        change(template, '原清单')
    later = change(b, 'def test_second(): assert True')
    with monkeypatch.context() as patch:
        original = release.run_serial_gate

        def mixed_gate(cwd, args, env):
            if 'not db' in args:
                return document_gate(cwd, args, env)
            return original(cwd, args, env)

        patch.setattr(release, 'run_serial_gate', mixed_gate)
        plan = snapshot(later)['plan']
        assert sum('not db' in args for args in calls) == 1
        assert any(b in args for args in calls)
    assert plan['warm_previous']['commit'] == step and plan['backend_tests'] == [b]
    assert plan['warm_paths'] == ['docs/说明.md', b]
    target = change('VERSION', '1.2.4')
    final = release.warm_test_plan(target, state)
    assert final['warm_previous'] == plan['warm_previous']
    calls.clear()
    release.run_gates(target, '1.2.4', final, production_version='1.2.3')
    assert [args[-1] for args in calls] == ['--check', 'build']
    release.validate_test_plan(final, target, state, '1.2.4')
    assert release.release_test_plan(target, state)['mode'] == 'full'
    with pytest.raises(ValueError):
        release.validate_test_plan(dict(final, warm_paths=[b]), target, state, '1.2.4')
    git('checkout', '--detach', '-q', later)
    with monkeypatch.context() as altered:
        altered.setenv('WARMUP_CHANGED_ENV', '1')
        assert release.warm_test_plan(later, state)['mode'] == 'incremental'
    ui = change(style, '.example { color: blue; }')
    bounded = release.warm_test_plan(ui, state)
    assert bounded.get('frontend_only') and bounded['warm_previous']['commit'] == later
    gates = release.required_gates(bounded)
    assert '后端全量' not in gates and {'前端全量', '浏览器 E2E', '迁移基线'} <= set(gates)
    release.validate_test_plan(bounded, ui, state, '1.2.3')
    git('checkout', '--detach', '-q', later)
    import runpy
    scope = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/e2e_test_scope.py'))
    for spec in (*scope['TRADE_SPECS'], scope['SMOKE_SPEC']):
        (tmp_path / spec).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / spec).touch()
    monkeypatch.setattr(release, 'backend_selection_understood', lambda paths: True)
    search = 'frontend/src/customers/shared/list/CustomerListSearch.tsx'
    module = release.warm_test_plan(change(search, 'export const search = true'), state)
    assert module.get('frontend_paths') == [search], module
    assert not module['e2e_core'] and module['warm_previous']['commit'] == later
    assert set(module['e2e_paths']) == {*scope['TRADE_SPECS'], scope['SMOKE_SPEC']}
    assert set(module['e2e_reused']) == {*scope['AUTH_SPECS'], scope['ORDER_IMPORT']}
    release.validate_test_plan(module, git('rev-parse', 'HEAD'), state)
    with pytest.raises(ValueError):
        release.validate_test_plan(dict(module, e2e_paths=[scope['SMOKE_SPEC']]), git('rev-parse', 'HEAD'), state)
    risk = change(critical, 'a = 2')
    assert release.warm_test_plan(risk, state)['mode'] == 'incremental'
    warm.CACHE.warm_receipt(step).unlink()
    with pytest.raises(ValueError):
        release.validate_test_plan(final, target, state, '1.2.4')
    assert release.warm_test_plan(later, state)['backend_tests'] == [a, b]
    warm.CACHE.warm_receipt(anchor).unlink()
    assert release.warm_test_plan(later, state)['mode'] == 'incremental'


def test_backend_business_reuse_checks_stage_without_frontend_success(tmp_path, monkeypatch):
    """后端通过后独立复用，发布专项与前端失败补测不能省略，业务变更和作废记录阻止复用。"""
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    release = warm.release

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    def change(path, content):
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content)
        git('add', '--', path)
        git('commit', '-qm', path)
        return git('rev-parse', 'HEAD')

    git('init', '-q')
    change('.gitignore', 'outputs/\nshared-evidence/\n')
    base = change('VERSION', '1.2.3')
    state = {'commit': base}
    monkeypatch.setattr(warm, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', git)
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    config_path = 'frontend/vitest.config.ts'
    old = change(config_path, '    maxWorkers: warmup ? 1 : 4,')
    new = change(config_path, '    maxWorkers: warmup ? 2 : 4,')
    special = release.release_test_plan(new, {'commit': old})
    assert special['tooling_only'] and special['e2e_mode'] == 'none'
    assert 'tests/frontend/unit/system/test-full-sharded-scheduling.test.ts' in special['frontend_paths']
    import runpy
    web = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/web_evidence.py'))
    source = 'frontend/src/business/example.ts'
    case = 'tests/frontend/example.test.ts'
    graph = dict(local=[case, source], externalTests=[], imports={case: [source]}, deps={case: [source]})
    def inputs(rev):
        return {case: 'test', source: 'business', config_path: git('ls-tree', rev, '--', config_path).split('\t')[0]}
    prior = web['frontend_keys'](inputs(old), graph, 'env')[0]
    recovered = web['scheduling_keys'](tmp_path, new, inputs(new), 'env', graph, None)
    assert prior == recovered
    mixed = {**inputs(new), source: 'changed'}
    assert web['scheduling_keys'](tmp_path, new, mixed, 'env', graph, None) != prior
    unsafe = change(config_path, '    maxWorkers: warmup ? 2 : 4,\n    exclude: ["**/*"],')
    assert not web['scheduling_keys'](tmp_path, unsafe, inputs(unsafe), 'env', graph, None)
    assert not release.release_test_plan(unsafe, {'commit': new}).get('tooling_only')
    anchor = change('backend/app/core/security.py', 'active = True')
    module = release.gate_cache_module()
    original = release.release_test_plan(anchor, state)
    cache = module.GateCache(tmp_path, anchor, '1.2.3', original, release.gate_environment(module), tmp_path / 'run')
    commands = release.gate_commands(original)
    title, cwd, args = next(c for c in commands if c[0] == '后端全量')
    assert cache.record(title, cwd, args, *evidence(tmp_path, cache, title))
    # 三个阶段分别来自不同的提交，且浏览器可独立于前端通过。
    def stage(rev, name):
        config = dict(original, backend_special=True, backend_paths=['tests/backend/unit/system/testing']) if name == '前端全量' else original
        saved = module.GateCache(tmp_path, rev, '1.2.3', config, release.gate_environment(module), tmp_path / 'run')
        entry = next(c for c in commands if c[0] == name)
        assert saved.record(*entry, *evidence(tmp_path, saved, name, batch=rev + name))
        return saved, entry

    browser_cache, browser_entry = stage(anchor, '浏览器 E2E')
    web_rev = change('scripts/ops/release/file_evidence.py', 'a = True')
    front_cache, front_entry = stage(web_rev, '前端全量')
    server_rev = change('scripts/ops/release/backend_evidence.py', 'b = True')
    server_cache, server_entry = stage(server_rev, '后端全量')
    tools_rev = change('scripts/ops/release/warm_scheduler.py', 'c = True')
    tools = release.warm_test_plan(tools_rev, state)
    assert tools['warm_previous']['commit'] == server_rev
    assert tools['warm_previous']['frontend_commit'] == web_rev
    assert tools['warm_previous']['browser_commit'] == anchor
    assert '前端选测' in release.required_gates(tools) and '浏览器 E2E' not in release.required_gates(tools)
    assert 'tests/frontend/unit/system/test-full-sharded-scheduling.test.ts' in tools['frontend_paths']
    release.validate_test_plan(tools, tools_rev, state)
    server_cache.invalidate(*server_entry)
    cache.invalidate(title, cwd, args)
    independent = release.warm_test_plan(tools_rev, state)
    assert independent['warm_previous']['web_only']
    assert {'后端全量', '前端选测'} <= set(release.required_gates(independent))
    assert '浏览器 E2E' not in release.required_gates(independent)
    release.validate_test_plan(independent, tools_rev, state)
    assert cache.record(title, cwd, args, *evidence(tmp_path, cache, title))
    server_cache, server_entry = stage(server_rev, '后端全量')
    front_cache.invalidate(*front_entry)
    with pytest.raises(ValueError):
        release.validate_test_plan(tools, tools_rev, state)
    browser_only = release.warm_test_plan(tools_rev, state)
    assert '前端全量' in release.required_gates(browser_only)
    assert '浏览器 E2E' not in release.required_gates(browser_only)
    browser_cache.invalidate(*browser_entry)
    assert '浏览器 E2E' in release.required_gates(release.warm_test_plan(tools_rev, state))
    server_cache.invalidate(*server_entry)
    change('frontend/src/settings/users/members/useUserOptions.ts', 'export const users = [];')
    change('docs/testing/测试元数据台账.csv', 'metadata')
    candidate = change('scripts/ops/release_warmup.py', 'enabled = True')
    plan = release.warm_test_plan(candidate, state)
    gates = release.required_gates(plan)
    assert '后端全量' not in gates and {'后端选测', '前端全量', '浏览器 E2E'} <= set(gates)
    assert 'tests/backend/unit/system/release' in plan['backend_paths']
    assert 'tests/backend/unit/settings/lists/test_list_scope_ui_parity.py' in plan['backend_paths']
    release.validate_test_plan(plan, candidate, state)
    front, web_cwd, web_args = next(c for c in commands if c[0] == '前端全量')
    assert cache.record(front, web_cwd, web_args, *evidence(tmp_path, cache, front, batch='web'))
    with monkeypatch.context() as graph:
        impact = release.release_impact_module()
        graph.setattr(release, 'release_impact_module', lambda: impact)
        graph.setattr(impact, 'frontend_suites', lambda *args: ['tests/frontend/module/settings/SettingsPage.test.tsx'])
        selected = release.warm_test_plan(candidate, state)
        assert selected['mode'] == 'selected' and selected['warm_previous']['frontend_digest']
        assert {'前端选测', '后端选测', '浏览器 E2E'} <= set(release.required_gates(selected))
        assert selected['e2e_core'] and '前端全量' not in release.required_gates(selected)
        release.validate_test_plan(selected, candidate, state)
        browser, browser_cwd, browser_args = next(c for c in commands if c[0] == '浏览器 E2E')
        assert cache.record(browser, browser_cwd, browser_args, *evidence(tmp_path, cache, browser, batch='e2e'))
        scoped = release.warm_test_plan(candidate, state)
        assert scoped['warm_previous']['browser_digest']
        assert scoped['e2e_mode'] == 'selected' and not scoped['e2e_core']
        assert '@core' not in scoped['e2e_grep']
        release.validate_test_plan(scoped, candidate, state)
        cache.invalidate(browser, browser_cwd, browser_args)
        with pytest.raises(ValueError):
            release.validate_test_plan(scoped, candidate, state)
        assert release.warm_test_plan(candidate, state)['e2e_mode'] == 'all'
        cache.invalidate(front, web_cwd, web_args)
        with pytest.raises(ValueError):
            release.validate_test_plan(selected, candidate, state)
        assert '前端全量' in release.required_gates(release.warm_test_plan(candidate, state))
    with monkeypatch.context() as changed:
        changed.setenv('BUSINESS_TEST_ENV', 'changed')
        assert '后端全量' in release.required_gates(release.warm_test_plan(candidate, state))
    calls = []
    monkeypatch.setattr(release, 'run_serial_gate', lambda cwd, args, env: calls.append(args) or [])
    warm.snapshot(base, candidate, tmp_path / 'outputs' / candidate)
    assert any('tests/backend/unit/system/release' in args for args in calls)
    assert not any('--backend-only' in args for args in calls)
    scripts = change('scripts/ops/release/gate_cache.py', 'cache = True')
    initial = release.release_test_plan(scripts, {'commit': candidate})
    assert initial['tooling_only'] and 'tests/backend/unit/system/release' in initial['backend_paths']
    special = release.warm_test_plan(scripts, state)
    assert special['tooling_only'] and special['warm_previous']['commit'] == candidate
    assert not {'后端全量', '前端全量', '浏览器 E2E'}.intersection(release.required_gates(special))
    release.validate_test_plan(special, scripts, state)
    business = change('backend/app/core/security.py', 'active = False')
    assert '后端全量' in release.required_gates(release.warm_test_plan(business, state))
    cache.invalidate(title, cwd, args)
    for commit, saved in ((candidate, plan), (scripts, special)):
        with pytest.raises(ValueError):
            release.validate_test_plan(saved, commit, state)


def test_python_move_checks_import_targets_and_selects_consumers(tmp_path, monkeypatch):
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import local_release as release
    monkeypatch.setattr(release, 'ROOT', tmp_path)

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    def write(path, text):
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        git('add', '--', path)

    git('init', '-q')
    old = 'backend/app/finance/cashflow/filters.py'
    new = 'backend/app/finance/shared/filters.py'
    router = 'backend/app/finance/cashflow/list_router.py'
    test = 'tests/backend/integration/finance/cashflow/test_list.py'
    write(old, 'value = 1\n')
    write(router, 'from .filters import value as limit\n')
    write(test, 'from app.finance.cashflow.filters import value\n')
    git('commit', '-qm', 'base')
    base = git('rev-parse', 'HEAD')
    git('rm', '-q', '--', old)
    write(new, 'value = 1\n')
    updated = 'from app.finance.shared.filters import value as limit\n'
    write(router, updated)

    def plan():
        git('commit', '-qm', 'move')
        commit = git('rev-parse', 'HEAD')
        return release.release_test_plan(commit, {'commit': base})

    assert plan()['mode'] == 'full'  # 测试仍引用旧文件
    write(test, 'from app.finance.shared.filters import value\n')
    selected = plan()
    assert selected['mode'] == 'selected' and selected['backend_special']
    assert test in selected['backend_paths'] and len(selected['e2e_paths']) == 2
    titles = [title for title, _, _ in release.gate_commands(selected)]
    assert '后端选测' in titles and '前端选测' not in titles and '全局无环' in titles
    release.validate_test_plan(selected, git('rev-parse', 'HEAD'), {'commit': base})
    # 以线上提交为直接基准时没有 warm_previous，也必须能进入门禁。
    import release_warmup as warm
    with monkeypatch.context() as snapshot:
        snapshot.setattr(warm.release, 'git', lambda *args: 'candidate' if args[0] == 'rev-parse'
                         else base if args[0] == 'merge-base' else '' if args[0] == 'status' else '1.0.0')
        snapshot.setattr(warm.release, 'warm_test_plan', lambda *_, **kwargs: selected)
        snapshot.setattr(warm.CACHE, 'warm_receipt', lambda *_: tmp_path / 'receipt')
        snapshot.setattr(warm, 'cache_for', lambda *_: type('Cache', (), {'context': {}}))
        snapshot.setattr(warm.release, 'run_gates', lambda *args, **kwargs: ([], None))
        with pytest.raises(ValueError, match='构建未通过'):
            warm.snapshot(base, 'candidate', tmp_path)
    assert release.select_incremental_browser(selected, selected['scoped_remaining'])
    assert len(selected['e2e_reused']) == 6
    write('scripts/ops/release/impact_scope.py', '# release tool\n')
    combined = plan()
    assert test in combined['backend_paths'] and 'tests/backend/unit/system/release' in combined['backend_paths']
    assert '前端选测' in release.required_gates(combined)
    write(router, updated.replace('as limit', 'as other'))
    assert plan()['mode'] == 'full'
    write(router, updated + 'limit += 1\n')
    assert plan()['mode'] == 'full'
    write(router, updated)
    write(new, 'value = 2\n')
    assert plan()['mode'] == 'full'


def test_ui_inspection_does_not_expand_release_or_hide_unknown_changes(monkeypatch):
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import local_release as release

    scope = release.release_impact_module()
    audit = 'tests/ui/system/smoke.spec.ts'
    page = 'frontend/src/shared/ui/toolbar/ListFilterBar.tsx'
    tools = ['scripts/ops/local_release.py', 'tests/frontend/unit/system/test-changed.test.ts']
    assert scope.backend_specialties([page, audit, *tools]) == scope.backend_specialties([page, *tools])
    assert scope.backend_specialties([audit, 'backend/app/core/security.py']) is None
    assert scope.backend_specialties([audit, 'tests/ui/setup.ts']) is None
    plan = release.classify_test_paths('base', None, [audit], browser_only=False)
    assert plan['paths'] == [audit] and plan['e2e_mode'] == 'none'
    assert not {'后端全量', '前端全量', '浏览器 E2E'}.intersection(release.required_gates(plan))
    critical = release.classify_test_paths('base', None, [audit, 'backend/alembic/upgrade.py'], browser_only=False)
    assert critical['mode'] == 'full'


def test_warm_file_evidence_requires_complete_results_and_identical_inputs(tmp_path, capsys):
    import runpy
    scope = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/file_evidence.py'))
    section = scope['section']
    assert section('tests/backend/integration/business/test_flow_sale.py') == '跨板块·业务中心与资金中心'
    assert section('tests/frontend/unit/shared/api/customers-all.test.ts') == '客户中心'
    assert section('tests/frontend/unit/system/test-full-sharded-scheduling.test.ts') == '预热调度'
    assert section('tests/backend/unit/system/testing/test_db_channel.py') == '测试基础设施'
    assert section('tests/e2e/settings/auth/role-switch.spec.ts') == '角色权限'
    unknown = 'tests/backend/unit/new_domain/test_unassigned.py'
    scope['report_sections']('后端文件', {'a': unknown, 'b': 'tests/backend/unit/finance/test_amount.py'},
                             {'b'}, {'a': '无通过记录'})
    output = capsys.readouterr().out
    assert unknown in output and '资金中心：共 1，复用 1，补测 0' in output
    assert '待归属：共 1，复用 0，补测 1，无通过记录 1' in output
    backend = tmp_path / 'backend.xml'
    backend.write_text('<testsuites><testsuite tests="4"><testcase file="a.py"/>'
                       '<testcase file="b.py"/><testcase file="b.py"><failure/></testcase>'
                       '<testcase file="c.py"><skipped/></testcase></testsuite></testsuites>')
    assert scope['passing_files'](backend) == {'a.py'}
    assert scope['passing_files'](backend, allow_skipped=True) == {'a.py', 'c.py'}
    backend.write_text('<testsuites><testsuite tests="49" failures="1" skipped="1"><testcase file="a.py"/>'
                       '<testcase file="b.py"/><testcase file="b.py"><failure/></testcase>'
                       '<testcase file="c.py"><skipped/></testcase></testsuite></testsuites>')
    log = tmp_path / 'gate.log'
    log.write_text('1 failed, 2 passed, 1 skipped, 45 subtests passed in 10.00s\n')
    assert scope['passing_files'](backend, log_offset=0) == {'a.py'}
    assert not scope['passing_files'](backend, log_offset=log.stat().st_size)
    log.write_text('1 failed, 3 passed, 1 skipped, 45 subtests passed in 10.00s\n')
    assert not scope['passing_files'](backend, log_offset=0)
    assert not scope['passing_files'](tmp_path / 'missing.xml')
    backend.write_text('<testsuites><testsuite tests="2"><testcase file="a.py"/></testsuite></testsuites>')
    assert not scope['passing_files'](backend)
    store = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/evidence_store.py'))
    scheduled = store['pending_targets']({'a', 'b'}, {'b'})
    assert scheduled == {'a'}
    store['verify_execution'](scheduled, ['a'])
    store['verify_execution'](scheduled, [], complete=False)
    for actual in ([], ['b'], ['a', 'a'], ['a', 'b']):
        with pytest.raises(ValueError):
            store['verify_execution'](scheduled, actual)
    with pytest.raises(ValueError):
        store['pending_targets']({'a'}, {'b'})


@pytest.mark.parametrize('full', [False, True])
def test_failed_selection_retries_only_unproven_files(tmp_path, monkeypatch, full, capsys):
    import runpy
    import subprocess
    from types import SimpleNamespace

    scope = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/file_evidence.py'))
    first, second = ['tests/backend/unit/test_' + name + '.py' for name in ('one', 'two')]
    files = [first, second]
    for file in files:
        (tmp_path / file).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / file).touch()
    listing = ''.join('100644 blob abc\t' + path + '\0' for path in files)
    def output(cmd, **kwargs):
        if cmd[-1] == '--list':
            return '# ci\n' + '\n'.join(files)
        return listing.encode()

    monkeypatch.setattr(subprocess, 'check_output', output)
    cache = SimpleNamespace(root=tmp_path, run_dir=tmp_path, plan={'base': 'base'},
                            context={'commit': 'candidate', 'version': '1', 'environment': 'env'})
    args = (['python', 'run_regression.py', 'ci', '--backend-only', '--parallel'] if full
            else ['bash', 'scripts/ops/test-local.sh', *files, '-q'])
    calls = []

    def runner(cwd, command, env):
        calls.append(env['PYTEST_ADDOPTS'])
        failed = len(calls) == 1
        xml = (f'<testcase file="{first}"/><testcase file="{second}"><failure/></testcase>' if failed
               else f'<testcase file="{second}"/>')
        if full:
            xml = xml.replace('file="tests/', 'file="../tests/')
        (tmp_path / 'backend-files.xml').write_text(
            f'<testsuites><testsuite tests="{2 if failed else 1}">{xml}</testsuite></testsuites>')
        if failed:
            raise subprocess.CalledProcessError(1, command)
        return []

    def execute():
        return scope['run_selected'](cache, cache_module(), '后端全量' if full else '后端选测',
                                     tmp_path, args, {}, runner, lambda: None)

    with pytest.raises(subprocess.CalledProcessError):
        execute()
    cache.legacy_environment = cache.context['environment']
    cache.context['environment'] = 'stable'
    assert execute() == []
    cache.legacy_environment = None
    assert '后端旧格式通过记录迁移 1' in capsys.readouterr().out
    assert f'--deselect={first}::' in calls[1] and f'--deselect={second}' not in calls[1]
    execute()
    assert len(calls) == 2
    files.remove(second)
    if not full:
        args.remove(second)
    execute()
    files.append(second)
    if not full:
        args.insert(3, second)
    execute()
    assert len(calls) == 2
    listing = listing.replace('abc\t' + second, 'def\t' + second)
    execute()
    assert f'--deselect={first}::' in calls[2] and second not in calls[2]
    assert '测试文件变化 1' in capsys.readouterr().out
    folder = cache_module().shared_directory() / ('backend-full-v1' if full else 'backend-selected-v1')
    for record in folder.glob('*.json'):
        data = json.loads(record.read_text())
        if 'def' in data['inputs']['测试文件']:
            record.write_text('{}')
    execute()
    assert '记录损坏 1' in capsys.readouterr().out
    assert f'--deselect={first}::' in calls[3] and second not in calls[3]

    evidence = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/backend_evidence.py'))
    isolated = tmp_path / 'runtime-switch'
    def key(runtime, content):
        return {first: {'环境或运行配置': runtime, '测试文件': content}}
    for runtime in ['a', 'b']:
        current = key(runtime, 'v1')
        assert not evidence['lookup'](isolated, current)
        evidence['save'](cache_module(), isolated, current, [first])
    assert evidence['lookup'](isolated, key('a', 'v1')) == key('a', 'v1')
    assert not evidence['lookup'](isolated, key('a', 'v2'))
    assert not evidence['lookup'](isolated, key('c', 'v1'))

    # 同文件失败后只复用完整通过的节点；参数、同名前缀、夹具和源码分别校验。
    cases = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/backend_cases.py'))
    file = tmp_path / first
    source = ('def test_a(x): assert x\n'
              'def test_ab(): assert False\n')
    file.write_text(source)
    ids = [first + '::test_a[1]', first + '::test_a[10]', first + '::test_ab']
    case_dir = tmp_path / 'case-cache'
    keys = {first: {'测试文件': 'old', '引用依赖': 'same'}}
    plan = cases['prepare'](tmp_path, case_dir, keys, tmp_path)
    (plan['work'] / 'selection-local.json').write_text(json.dumps([[], ids]))
    (plan['work'] / 'reports.json').write_text(json.dumps({
        ids[0]: ['setup', 'call', 'teardown'], ids[1]: ['setup', 'rejected', 'teardown'],
        ids[2]: ['setup', 'call']}))
    conflicting = plan['work'] / 'selection-gw0.json'
    conflicting.write_text('[[], []]')
    with pytest.raises(ValueError, match='收集不一致'):
        cases['finish'](cache_module(), plan, False)
    assert not case_dir.exists()
    conflicting.unlink()
    assert cases['finish'](cache_module(), plan, False) == (set(), set())
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == [ids[0]]
    cases['save'](cache_module(), plan, [], attempted=set())
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == [ids[0]]
    keys[first]['测试文件'] = 'next'
    file.write_text(source.replace('False', 'True'))
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == [ids[0]]
    file.write_text(source.replace('assert x', 'assert not x'))
    assert not cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse']
    file.write_text('LIMIT = 1\n' + source)
    assert not cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse']
    file.write_text(source)
    keys[first]['引用依赖'] = 'changed'
    assert not cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse']

    # 同文件的两个参数实例独立落盘。任一轨迹损坏时，另一条及来源索引仍可用。
    keys[first]['引用依赖'] = 'same'
    plan = cases['prepare'](tmp_path, case_dir, keys, tmp_path)
    plan['origin'] = 'a' * 40
    plan['observed'] = {ids[0]: ['route::/api/one'], ids[1]: ['route::/api/two']}
    cases['save'](cache_module(), plan, ids[:2])
    assert cases['origins'](case_dir, [first]) == {plan['origin']}
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == sorted(ids[:2])
    record = plan['files'][first][0]
    refs = json.loads(record.read_text())['passed']
    child = cases['child_path'](record, ids[0], refs[ids[0]]['child'])
    child.write_text('{}')
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == [ids[1]]
    cases['save'](cache_module(), plan, ids[:2])
    child.unlink()
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == [ids[1]]
    cases['save'](cache_module(), plan, [ids[1]])
    assert cases['prepare'](tmp_path, case_dir, keys, tmp_path)['reuse'] == [ids[1]]

    # 旧版本拒绝访问时也记录路由。即使静态分析允许，真实请求仍否决复用。
    target = 'tests/backend/integration/test_routes.py'
    (tmp_path / target).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / target).write_text(source)
    nodes = [node.replace(first, target) for node in ids]
    before = {target: {'环境或运行配置': 'runtime', '引用依赖': 'old'}}
    after = {target: {'环境或运行配置': 'runtime', '引用依赖': 'new'}}
    plan = cases['prepare'](tmp_path, case_dir, before, tmp_path)
    plan['observed'] = {nodes[0]: ['route::/api/one'], nodes[1]: ['route::/api/two']}
    cases['save'](cache_module(), plan, nodes)
    changes = {target: [(before[target], {'test_a', 'test_ab'}, {'route::/api/one'})]}
    assert cases['prepare'](tmp_path, case_dir, after, tmp_path, changes)['reuse'] == [nodes[1]]


def _api_test_source(url=None):
    """为 AST 选测构造源码，不创建客户端或发请求。"""
    if url is None:
        return 'def test_api(seeded_client, path): seeded_client.get(path)'
    return f'def test_api(seeded_client): seeded_client.get(f"{url}")'


def _mixed_request_source():
    """生成临时 AST 样本，不向真实接口发送请求。"""
    return """
import pytest
from app.shared.choices import changed
@pytest.fixture()
def via_query(): return changed()
def invoke(client): return client.get("/api/affected")
class TestRoutes:
    def test_hit(self, client): invoke(client)
    def test_safe(self, client): client.get("/api/fixed")
    def test_fixture(self, via_query): pass
    def test_unknown(self, client, url): client.get("/api/fixed"); client.get(url)
"""


def test_backend_dependency_proofs_follow_imports_and_fixtures(tmp_path):
    import runpy

    evidence = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/backend_evidence.py'))
    proofs = evidence['proofs']
    import ast
    def symbols(source):
        return evidence['calendar_calls'](ast.parse(source), 'backend/app/foo.py')['']
    assert '@true' not in symbols('import sqlalchemy as sa\nvalue = sa.true()')
    assert '@true' in symbols('import sqlalchemy as sa\nsa = other\nvalue = sa.true()')
    route = (b'from fastapi import APIRouter\nfrom app.settings.auth.session import require_permissions\n'
             b'router = APIRouter(prefix="/orders")\n@router.post("/{id}/read")\n'
             b'def read(user=require_permissions("read", "write")): return True')
    updated = route.replace(b', "write"', b'')
    assert evidence['permission_delta'](route, updated) == ({'read', 'route::/api/orders/{id}/read'}, set())
    for modified in (updated.replace(b'True', b'False'), updated.replace(b'/read', b'/save'),
                     updated.replace(b'"read"', b'grant'), updated.replace(b'post', b'get')):
        assert evidence['permission_delta'](route, modified) is None
    assert '@true' in symbols('import app.finance.payroll.reading as sa\nvalue = sa.true()')
    route = ('from fastapi import APIRouter, Depends\nrouter = APIRouter()\n'
             '@router.get("/items", response_model=Item)\n'
             'def items(user=Depends(require_user)): return old(user)')
    updated_route = route.replace('old(user)', 'new(user)')
    compare = evidence['changed_functions']
    assert compare(route, updated_route) is None
    assert compare(route, updated_route, routes=True) == ({'items'}, set())
    for old, new in (('/items', '/other'), ('require_user', 'admin'), ('Item', 'Other'),
                     ('@router.get', '@router.post'), ('user=', 'account=')):
        assert compare(route, updated_route.replace(old, new), routes=True) is None
    for unsafe in ('@custom.get', '@router.post'):
        assert compare(route.replace('@router.get', unsafe),
                       updated_route.replace('@router.get', unsafe), routes=True) is None
    one, two = 'tests/backend/unit/test_one.py', 'tests/backend/unit/test_two.py'
    helper, source = 'tests/backend/unit/helper.py', 'backend/app/source.py'
    fixture = 'tests/backend/conftest.py'
    tree = {one: 'import helper', two: '', helper: 'from app import source', source: '', fixture: ''}
    for name, content in tree.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(content)
    def keys(changed):
        return proofs(tmp_path, {**tree, **changed}, {one, two}, 'env')
    original = keys({})
    updated = keys({source: 'changed'})
    assert updated[one] != original[one] and updated[two] == original[two]
    assert all(keys({fixture: 'changed'})[p] != original[p] for p in (one, two))

    # 性能报告正文不影响已审查的脚本与目录扫描；文档契约、增删和其他规范仍须重验。
    report = evidence['PERFORMANCE_REPORT']
    contract = 'tests/backend/unit/system/contracts/test_document_contract.py'
    reviewed = evidence['REPORT_INDEPENDENT']
    checks = reviewed | {contract}
    for name in checks:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text('def test_a(): pass')
    def report_keys(changes):
        inputs = {**dict.fromkeys(checks, 'test'), **changes}
        return proofs(tmp_path, inputs, checks, 'env')
    # 预热调度不改变设置与公开部署契约，真实部署配置和版本脚本仍逐项核验。
    settings = 'tests/backend/unit/system/test_settings.py'
    public = 'tests/backend/unit/system/release/test_public_release_security.py'
    empty = report_keys({})
    scheduling = report_keys({'scripts/ops/release/backend_cases.py': 'changed'})
    assert all(empty[path] == scheduling[path] for path in (settings, public))
    assert empty[settings] != report_keys({'scripts/ops/bump_version.sh': 'changed'})[settings]
    assert empty[public] != report_keys({'frontend/nginx.conf': 'changed'})[public]
    assert empty[contract] != scheduling[contract]
    before = report_keys({report: '100644 blob old'})
    after = report_keys({report: '100644 blob new'})
    assert {p for p in checks if before[p] != after[p]} == {contract}
    for changes in ({}, {report: '120000 blob link'},
                    {report: '100644 blob new', 'docs/版本管理.md': 'updated'}):
        changed = report_keys(changes)
        assert all(changed[p] != before[p] for p in checks - {public, settings})
        assert changed[public] == before[public]
        assert (changed[settings] != before[settings]) == ('docs/版本管理.md' in changes)

    # 开发巡检入口不随数据库夹具加载，显式读盘和未知执行脚本仍须失效。
    tool = evidence['PERFORMANCE_SERVER']
    (tmp_path / tool).parent.mkdir(exist_ok=True, parents=True)
    (tmp_path / tool).write_text('def serve(): pass')
    (tmp_path / one).write_text('def test_db(db): pass')
    (tmp_path / two).write_text(f'def test_reader(root): (root / "{tool}").read_text()')
    runtime = ['后端全量', 'env']
    def perf_keys(version, **kwargs):
        return proofs(tmp_path, {**tree, tool: version}, {one, two}, runtime, 'neutral', **kwargs)
    old_perf, new_perf = perf_keys('old'), perf_keys('new')
    assert old_perf[one] == new_perf[one] and old_perf[two] != new_perf[two]
    assert keys({'backend/scripts/unknown.py': 'changed'})[one] != keys({})[one]
    migration = evidence['MIGRATION_ENV']
    (tmp_path / two).write_text('from alembic import command\ndef test_reader(): pass')
    paths = {**tree, one: 'db', two: 'reader'}
    def migration_keys(version):
        return proofs(tmp_path, {**paths, migration: version}, {one, two}, runtime, 'neutral')
    assert migration_keys('old')[one] == migration_keys('new')[one]
    assert migration_keys('old')[two] != migration_keys('new')[two]
    (tmp_path / two).write_text(f'def test_reader(root): (root / "{tool}").read_text()')

    versions = ['old', 'new']
    migrated = {}
    perf_keys('new', migrations=migrated, performance=versions)
    old_group = evidence['digest']({tool: 'old'})
    assert any(row.get('夹具与专项依赖') == old_group for row in migrated[one])
    # 已登记的动态资源与服务端指纹分开验证。仅移除旧巡检入口，不能丢掉资源变化。
    dynamic = 'tests/backend/integration/customers/wechat/test_wechat_followups.py'
    (tmp_path / dynamic).parent.mkdir(parents=True)
    (tmp_path / dynamic).write_text('def test_db(client, path): open(path); client.get(path)')
    def dynamic_options(blob):
        candidates = {}
        inputs = {**tree, dynamic: 'case', tool: 'new', 'desktop/customers/data.txt': blob}
        proofs(tmp_path, inputs, {dynamic}, runtime, 'neutral', migrations={}, performance=versions,
               case_migrations=candidates)
        return [row for row, _, _ in candidates[dynamic]]
    before, after = dynamic_options('old'), dynamic_options('changed')
    assert before[0]['服务端及数据库夹具'] == after[0]['服务端及数据库夹具']
    assert before[0]['动态依赖范围'] != after[0]['动态依赖范围']
    (tmp_path / one).write_text(tree[one])
    (tmp_path / two).write_text(tree[two])

    # 已登记的离线契约不读取发布工具。API 契约还会直接读取前端 session 和标签。
    contracts = 'tests/backend/unit/system/contracts/'
    schema, api, unknown = [contracts + name for name in (
        'test_request_schema_contract.py', 'test_api_contract.py', 'test_unknown.py')]
    for name in (schema, api, unknown):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text('def test_contract(): pass')
    def contract_keys(**extras):
        return proofs(tmp_path, {**tree, schema: 's', api: 'a', unknown: 'u', **extras},
                      {schema, api, unknown}, 'env')
    before = contract_keys()
    tools = contract_keys(**{'scripts/ops/release/web_evidence.py': 'v2'})
    assert all(before[p] == tools[p] for p in (schema, api))
    assert before[unknown] != tools[unknown]
    for source_file in ('shared/state/session.tsx', 'shared/lib/labels.ts', 'settings/shared/permissionGroups.ts',
                        'settings/users/roles/rolePagePermissions.ts', 'settings/users/shared/permissionDependencies.ts'):
        assert before[api] != contract_keys(**{'frontend/src/' + source_file: 'v2'})[api]
    assert before[schema] != contract_keys(**{source: 'v2'})[schema]
    assert before[schema] != contract_keys(**{fixture: 'v2'})[schema]

    # 协作规范只影响真实读者，旧格式运行指纹迁移仍要求环境和入口相同。
    guide = 'AGENTS.md'
    (tmp_path / two).write_text('GUIDE = "AGENTS.md"')
    previous = keys({guide: 'v1'})
    current = keys({guide: 'v2'})
    assert previous[one] == current[one] and previous[two] != current[two]
    identity = ['后端全量', 'stable']
    snapshot = {**tree, guide: 'v1'}
    aliases = evidence['runtime_aliases'](tmp_path, snapshot, 'HEAD', identity, None)
    stable = evidence['runtime_digest'](tmp_path, snapshot, identity)
    old = evidence['digest']([identity, {**evidence['runtime_inputs'](tmp_path, snapshot, identity), guide: 'v1'}])
    assert aliases[stable] == {old}
    assert stable not in evidence['runtime_aliases'](tmp_path, snapshot, 'HEAD', ['后端全量', 'changed'], None)
    (tmp_path / two).write_text('')

    priority = 'tests/config/case_priority.py'
    (tmp_path / priority).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / priority).write_text('CASE_OVERRIDES = {}')
    tree[priority] = 'old'
    (tmp_path / two).write_text('from tests.config import case_priority')
    before = keys({})
    after = keys({priority: 'new'})
    assert before[one] == after[one] and before[two] != after[two]
    assert keys({'tests/config/runner.py': 'new'})[one] != before[one]
    identity = ['后端全量', 'env']
    current = proofs(tmp_path, {**tree, priority: 'new'}, {one, two}, identity)
    old_common = evidence['runtime_inputs'](tmp_path, tree, identity)
    digest = evidence['digest']
    old_runtime = digest([identity, {**old_common, priority: tree[priority]}])
    for path in (one, two):
        inputs = {**before[path], '环境或运行配置': old_runtime}
        (tmp_path / (digest(path) + '.json')).write_text(json.dumps({
            'inputs': inputs, 'digest': digest([path, inputs])}))
    legacy = evidence['legacy_runtimes'](tmp_path, tree, 'HEAD', identity, None)
    assert set(evidence['lookup'](tmp_path, current, legacy)) == {one}
    other_env = evidence['legacy_runtimes'](tmp_path, tree, 'HEAD', ['后端全量', 'other'], None)
    assert not evidence['lookup'](tmp_path, current, other_env)

    # 旧公共键迁移时，只有无关文件可复用。裸导入、间接导入和读盘仍须补测。
    catalog, impact = evidence['SELECTORS']
    (tmp_path / catalog).write_text('TABLE = {}')
    (tmp_path / impact).write_text('from catalog import TABLE')
    parent = {**tree, catalog: 'a', impact: 'b'}
    candidate = {**parent, catalog: 'next', impact: 'changed'}
    aliases = evidence['runtime_aliases'](tmp_path, candidate, 'HEAD', identity, 'neutral', parent=parent)
    runtime = evidence['runtime_digest'](tmp_path, candidate, identity)
    old = digest([identity, {**old_common, catalog: 'a', impact: 'b'}])
    assert old in aliases[runtime]
    assert old not in aliases[evidence['runtime_digest'](tmp_path, candidate, ['后端全量', 'neutral'])]
    assert digest([identity, {**old_common, catalog: 'a', impact: 'changed'}]) not in aliases[runtime]
    for content in ('import catalog', 'from change_impact import TABLE',
                    "def test_load(root): (root / 'tests/config/catalog.py').read_text()"):
        (tmp_path / two).write_text(content)
        initial = proofs(tmp_path, parent, {one, two}, identity)
        updated = proofs(tmp_path, {**parent, catalog: 'next'}, {one, two}, identity)
        assert initial[one] == updated[one] and initial[two] != updated[two]
        for name, row in initial.items():
            inputs = {**row, '环境或运行配置': old}
            (tmp_path / (digest(name) + '.json')).write_text(json.dumps({
                'inputs': inputs, 'digest': digest([name, inputs])}))
        assert set(evidence['lookup'](tmp_path, updated, runtime_aliases=aliases)) == {one}
    (tmp_path / two).write_text('from tests.config import case_priority')

    # 临时仓库的模拟 VERSION 不应随 ERP 升版失效。环境、命令和真实部署输入仍须一致。
    import subprocess
    repo = tmp_path / 'release'
    repo.mkdir()

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo, text=True).strip()

    def snapshot():
        git('add', '--', 'VERSION', 'tests', 'deploy')
        git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'snapshot')
        return {p: meta for row in git('ls-tree', '-rz', 'HEAD').split('\0') if row
                for meta, p in [row.split('\t', 1)]}

    git('init', '-q')
    target = 'tests/backend/unit/system/release/test_deploy_migration_contract.py'
    for file, body in [(target, 'def test_file(tmp_path): (tmp_path / "VERSION").write_text("1")'),
                       ('VERSION', '1.0.0'), ('deploy/start.sh', 'true')]:
        (repo / file).parent.mkdir(parents=True, exist_ok=True)
        (repo / file).write_text(body)
    old = snapshot()
    base = git('rev-parse', 'HEAD')
    receipt = tmp_path / base
    receipt.write_text(json.dumps({'stages': {'后端选测': {}}}))
    previous = proofs(repo, old, {target}, ['后端选测', 'env', '1.0.0', 'pytest'])
    (repo / 'VERSION').write_text('1.1.0')
    current_tree = snapshot()

    def replay(environment='env', command='pytest'):
        identity = ['后端选测', environment, '1.1.0', command]
        current_keys = proofs(repo, current_tree, {target}, identity)
        return evidence['release_aliases'](repo, current_tree, 'HEAD', current_keys, identity, None,
                                           lambda sha: tmp_path / sha).get(target)

    assert replay() == previous[target]
    command = {'cwd': '<ROOT>', 'args': ['bash', 'scripts/ops/test-local.sh', '-q']}
    selected = ['后端选测', 'env', '1.0.1', command]
    projected = {'day': 'env', 'neutral': 'stable'}
    def scoped(inputs, test=target, identity=selected):
        row = {'环境或运行配置': evidence['runtime_digest'](repo, inputs, identity)}
        return evidence['offline_keys'](repo, inputs, {test: row}, identity, None, projected)[test]
    shared = {**current_tree, 'scripts/ops/release/backend_evidence.py': 'a'}
    assert scoped(shared) == scoped({**shared, 'scripts/ops/release/backend_evidence.py': 'b'})
    assert scoped(shared) != scoped({**shared, 'backend/requirements.lock.txt': 'new'})
    assert scoped(shared) != scoped({**shared, 'tests/backend/conftest.py': 'new'})
    reader = target.replace('test_deploy_migration_contract', 'test_release_gate_cache')
    assert scoped(shared, reader) != scoped({**shared, 'scripts/ops/release/backend_evidence.py': 'b'}, reader)
    assert scoped(shared) != scoped(shared, identity=[*selected[:3], {'args': ['pytest', '-k', 'one']}])

    # 较近全量可补足过期的专项，要求校验完整报告、环境、文件签名及源提交。
    from types import SimpleNamespace
    import sys
    module = cache_module()
    def offline(env):
        calendar = {}
        module.environment_digests(tmp_path, env, backend_calendar=calendar)
        return calendar['offline']
    knobs = dict.fromkeys(('GOMAXPROCS', 'HEIJIN_E2E_CONCURRENCY', 'HEIJIN_RELEASE_PARALLEL',
                           'RAYON_NUM_THREADS', 'VITEST_MAX_WORKERS'), '2')
    assert offline(knobs) == offline({})
    assert offline(dict(knobs, TZ='UTC')) != offline({})
    assert offline(dict(knobs, PYTEST_ADDOPTS='-x')) != offline({})

    cache = module.shared_directory()
    full_command = {'cwd': '<ROOT>/backend', 'args': [sys.executable, 'run_regression.py', 'ci',
                                                      '--backend-only', '--parallel']}
    full_id = ['后端全量', 'env', '1.0.0', full_command]
    proof = {'context': {'commit': base, 'environment': 'env'}, 'stage': '后端全量',
             'key': '1' * 64, 'command': full_command}
    ref = {'key': proof['key'], 'digest': module.digest(proof)}
    module.atomic_json(cache / 'entries' / (proof['key'] + '.json'), proof)
    module.atomic_json(module.warm_receipt(base), {'commit': base, 'version': '1.0.0', 'plan': {},
                                                  'stages': {'后端全量': ref}})
    checked = []
    stub = SimpleNamespace(shared_directory=module.shared_directory, warm_receipt=module.warm_receipt,
                           digest=module.digest, validate_evidence=lambda *args: checked.append(args))
    def full_hits(inputs, candidate=selected):
        return evidence['full_contract_hits'](repo, inputs, 'HEAD', {target}, candidate, 'stable', stub)
    assert not full_hits(current_tree)
    evidence['save'](module, cache / 'backend-full-v1', proofs(repo, old, {target}, full_id, 'stable'), {target})
    assert full_hits(current_tree) == {target} and checked[-1][0] == proof
    assert not full_hits(current_tree, ['后端选测', 'different', *selected[2:]])
    assert not full_hits({**current_tree, 'deploy/start.sh': 'other'})
    assert not full_hits(current_tree, [*selected[:3], {'args': ['pytest', '-x']}])
    module.atomic_json(cache / 'entries' / (proof['key'] + '.json'), dict(proof, tampered=True))
    assert not full_hits(current_tree)

    assert replay('different') != previous[target]
    assert replay(command='other') != previous[target]
    (repo / 'deploy/start.sh').write_text('false')
    current_tree = snapshot()
    assert replay() is None
    scan = evidence['scan_inputs']
    assert scan('def test_a(): pass') == scan('def test_a(): assert True')
    assert scan('"""new"""')[0] != scan('"""old"""')[0]
    assert scan('@pytest.mark.db\ndef test_a(): pass')[1] != scan('def test_a(): pass')[1]

    # 队列跨过两个工具提交仍能重建旧扫描输入；未知脚本和夹具改动不允许迁移。
    doc = 'tests/backend/unit/system/contracts/test_document_contract.py'
    guard = 'tests/backend/unit/system/testing/test_db_channel.py'
    for name in (reader, doc, guard):
        (repo / name).parent.mkdir(parents=True, exist_ok=True)
        (repo / name).write_text('def test_a(): pass')
    (repo / guard).write_text('def test_a(): pass\ndef test_live(request): return request.session.items')
    baseline = snapshot()
    (repo / reader).write_text('def test_a(): assert True')
    snapshot()
    (repo / reader).write_text('def test_a(): assert 1')
    head = snapshot()
    history = evidence['tooling_history'](repo, 'HEAD')
    assert len(history) == 2
    def migrated_cases():
        options = {}
        pending = proofs(repo, head, {guard, doc, reader}, runtime, 'neutral')
        evidence['add_tooling_cases'](repo, head, pending, runtime, evidence['tooling_history'](repo, 'HEAD'), options)
        return options
    options = migrated_cases()
    assert reader not in options and guard in options
    assert options[guard][-1][1] == {'test_a'}
    prior, eligible, _ = options[doc][-1]
    assert prior['跨目录契约输入'] == digest(baseline)
    assert 'test_http_permission_index_matches_registered_dependencies' not in eligible
    (repo / reader).write_text('@pytest.mark.db\ndef test_a(): pass')
    head = snapshot()
    assert guard not in migrated_cases()
    (repo / 'deploy/start.sh').write_text('unknown')
    head = snapshot()
    assert not migrated_cases()

    # 跨日只复用无时钟依赖的文件，间接调用和夹具也要参与判断。
    calendar = {}
    today, _ = cache_module().environment_digests(tmp_path, {}, backend_calendar=calendar)
    yesterday = calendar['previous'][0]
    def day_keys(day):
        return proofs(tmp_path, tree, {one, two}, ['后端全量', day], calendar['neutral'])
    (tmp_path / source).write_text('from datetime import date as D\ncutoff = D.today()')
    assert day_keys(today)[one] != day_keys(yesterday)[one]
    assert day_keys(today)[two] == day_keys(yesterday)[two]
    # 历史键只可迁移无日期依赖的文件，且同样核对原始环境和测试内容。
    dated = proofs(tmp_path, tree, {one, two}, ['后端全量', yesterday])
    for name, inputs in dated.items():
        (tmp_path / (digest(name) + '.json')).write_text(json.dumps({
            'inputs': inputs, 'digest': digest([name, inputs])}))
    now = day_keys(today)
    allowed = evidence['legacy_runtimes'](tmp_path, tree, 'HEAD', ['后端全量', today], None)
    past = evidence['legacy_runtimes'](tmp_path, tree, 'HEAD', ['后端全量', today],
                                       None, calendar['previous']) - allowed
    neutral = now[two]['环境或运行配置']
    assert set(evidence['lookup'](tmp_path, now, allowed, neutral_runtime=neutral, past=past)) == {two}
    changed = {two: {**now[two], '测试文件': 'new'}}
    assert not evidence['lookup'](tmp_path, changed, allowed, neutral_runtime=neutral, past=past)
    other = {}
    cache_module().environment_digests(tmp_path, {'TZ': 'UTC'}, backend_calendar=other)
    assert other['neutral'] != calendar['neutral'] and yesterday not in other['previous']
    (tmp_path / fixture).write_text('from app.core.time import now_second as clock\nday = clock().date()')
    assert day_keys(today)[two] != day_keys(yesterday)[two]
    (tmp_path / fixture).write_text('')
    (tmp_path / source).write_text('def cutoff(): return date.today()')
    assert day_keys(today)[one] == day_keys(yesterday)[one]
    (tmp_path / helper).write_text('from app.source import cutoff as limit\nvalue = limit()')
    assert day_keys(today)[one] != day_keys(yesterday)[one]
    (tmp_path / helper).write_text(tree[helper])
    (tmp_path / source).write_text('''
first = APIRouter(prefix="/fixed")
second = APIRouter(prefix="/period")
@first.get("/{id}")
def fixed(id): return id
@second.get("/{id}")
def period(id): return date.today()
''')
    for route, sensitive in [('fixed', False), ('period', True), ('unknown', True)]:
        (tmp_path / two).write_text(_api_test_source(f'/api/{route}/{{id}}'))
        assert (day_keys(today)[two] != day_keys(yesterday)[two]) == sensitive
    # 混合文件按节点核验。当前日期、动态 URL、未通过节点和不同环境均不能抵扣。
    day_cases = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/backend_cases.py'))
    day_folder = tmp_path / 'day-cases'
    (tmp_path / two).write_text("""
def test_static(): pass
def test_clock(): return date.today()
def test_fixed(client): client.get('/api/fixed/1')
def test_period(client): client.get('/api/period/1')
def test_unknown(client, path): client.get(path)
def test_failed(): pass
""")
    day_paths = [two + '::test_' + name for name in ('static', 'clock', 'fixed', 'period', 'unknown', 'failed')]
    def by_day(day, callbacks):
        return proofs(tmp_path, tree, {two}, ['后端全量', day], calendar['neutral'], calendar_cases=callbacks)
    earlier = by_day(yesterday, {})
    saved_plan = day_cases['prepare'](tmp_path, day_folder, earlier, tmp_path)
    day_cases['save'](cache_module(), saved_plan, day_paths[:-1])
    callbacks = {}
    new_day = by_day(today, callbacks)
    def across(previous):
        return day_cases['prepare'](tmp_path, day_folder, new_day, tmp_path, calendar_cases=callbacks,
                                    previous_days=previous)['reuse']
    assert across([earlier[two]['环境或运行配置']]) == sorted([day_paths[0], day_paths[2]])
    assert not across(['changed'])
    assert not across([])
    record = saved_plan['files'][two][0]
    ledger = json.loads(record.read_text())
    record.write_text(json.dumps({k: ledger[k] for k in ('digest', 'passed')}))
    assert across([earlier[two]['环境或运行配置']]) == sorted([day_paths[0], day_paths[2]])
    saved_plan['observed'][day_paths[0]] = [source + '::period']
    day_cases['save'](cache_module(), saved_plan, day_paths[:-1])
    assert across([earlier[two]['环境或运行配置']]) == [day_paths[2]]
    (tmp_path / fixture).write_text('@pytest.fixture(autouse=True)\ndef global_day(): return date.today()')
    guarded = {}
    by_day(today, guarded)
    assert guarded[two](set())[0] == set()
    (tmp_path / fixture).write_text('')
    (tmp_path / two).write_text(tree[two])
    (tmp_path / source).write_text('')
    # DB 夹具保留种子和模型；只有请求该路由的文件需要随处理函数失效。
    seed = 'backend/app/settings/field_definitions/seeds.py'
    unrelated = 'backend/app/operations/report.py'
    tree.update({seed: 'seed', unrelated: 'other'})
    for name in (seed, unrelated):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text('')
    (tmp_path / source).write_text('router = APIRouter()\n@router.get("/fixed")\ndef fixed(): return 1')
    (tmp_path / one).write_text('def test_db(db): pass')
    (tmp_path / two).write_text(_api_test_source('/api/fixed'))
    def scoped(changes):
        return proofs(tmp_path, {**tree, **changes}, {one, two}, ['后端全量', today], calendar['neutral'])
    base = scoped({})
    assert scoped({unrelated: 'other2'}) == base
    # 旧全服务端指纹只能通过同一棵历史树迁移，种子变化不得借用父提交记录。
    prior = proofs(tmp_path, tree, {one, two}, ['后端全量', today])
    for name, inputs in prior.items():
        (tmp_path / (digest(name) + '.json')).write_text(json.dumps({
            'inputs': inputs, 'digest': digest([name, inputs])}))

    def migrate(changes):
        candidates = {}
        current = proofs(tmp_path, {**tree, **changes}, {one, two}, ['后端全量', today],
                         calendar['neutral'], parent=tree, migrations=candidates)
        return set(evidence['lookup'](tmp_path, current, allowed, migrations=candidates))

    assert migrate({unrelated: 'other2'}) == {one, two}
    assert migrate({seed: 'seed2'}) == set()
    assert migrate({source: 'route2'}) == {one}
    added = 'backend/app/operations/unrelated_added.py'
    (tmp_path / added).write_text('VALUE = 1')
    assert migrate({added: '100644 blob added'}) == {one, two}
    frontend_added = 'frontend/src/workbench/notifications/new.ts'
    (tmp_path / frontend_added).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / frontend_added).write_text('export const label = "new"')
    assert migrate({frontend_added: '100644 blob added'}) == {one, two}
    assert migrate({added: '100644 blob added', frontend_added: '100644 blob added'}) == {one, two}
    fixture_added = 'backend/app/settings/field_definitions/new_seed.py'
    (tmp_path / fixture_added).write_text('VALUE = 1')
    assert migrate({fixture_added: '100644 blob added'}) == set()
    pure_system = 'tests/backend/unit/system/test_money.py'
    (tmp_path / pure_system).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / pure_system).write_text('def test_money(): pass')
    old_system_tree = {pure_system: '100644 blob old'}
    system_migrations = {}
    proofs(tmp_path, {**old_system_tree, frontend_added: '100644 blob added'},
           {pure_system}, ['后端全量', today], calendar['neutral'],
           parent=old_system_tree, migrations=system_migrations)
    assert not any(row.get('跨目录契约输入') == digest(old_system_tree)
                   for row in system_migrations.get(pure_system, []))

    # 从真实 Git 对象核对公共函数改动。覆盖别名、间接调用、装饰器和模块初始化。
    subprocess.run(['git', 'init', '-q'], cwd=tmp_path, check=True)
    def blob(text):
        sha = subprocess.check_output(['git', 'hash-object', '-w', '--stdin'], cwd=tmp_path,
                                      input=text, text=True).strip()
        return '100644 blob ' + sha

    enum_path = evidence['ENUM_MODULE']
    enum_file = tmp_path / enum_path
    enum_file.parent.mkdir(parents=True, exist_ok=True)
    original_enum = 'from enum import StrEnum\nclass Action(StrEnum):\n    READ = "READ"\n'
    added_enum = original_enum + '    WRITE = "WRITE"\n'
    enum_file.write_text(added_enum)
    prior = {enum_path: blob(original_enum), fixture: 'fixture', one: 'plain', two: 'consumer'}
    (tmp_path / one).write_text('def test_plain(): assert True')
    (tmp_path / two).write_text('from app.domain.enums import Action as A\ndef test_enum(): assert list(A)')
    current_enum = {**prior, enum_path: blob(added_enum), 'backend/app/other.py': 'new'}
    candidates = {}
    proofs(tmp_path, current_enum, {one, two}, identity, parent=prior, migrations=candidates)
    assert candidates.get(one) and not candidates.get(two)
    extensions = evidence['added_enum_members'](original_enum, added_enum)
    consumes = evidence['uses_extended_enum']
    assert not consumes('from app.domain.enums import Action as A\nvalue = A.READ', extensions)
    for expression in ('list(A)', 'A.WRITE', 'getattr(A, key)', 'A.__members__'):
        assert consumes('from app.domain.enums import Action as A\nvalue = ' + expression, extensions)
    for unsafe in (original_enum.replace('"READ"', '"OTHER"'), added_enum + '    ALIAS = "READ"\n',
                   added_enum + 'print(Action)\n'):
        assert not evidence['added_enum_members'](original_enum, unsafe)

    # 仅接受原有 functools.cache 的函数正文变化，拒绝同名装饰器、重绑定和签名变更。
    cached = b'from functools import cache\n@cache\ndef lookup(x): return x\n'
    compare = evidence['changed_functions']
    assert compare(cached, cached.replace(b'return x', b'return x + 1')) == ({'lookup'}, set())
    assert compare(cached, cached.replace(b'(x)', b'(x, y)')) is None
    for invalid in (cached.replace(b'functools', b'other'), cached.replace(b'@cache', b'cache = custom\n@cache')):
        assert compare(invalid, invalid.replace(b'return x', b'return x + 1')) is None

    common = 'backend/app/shared/choices.py'
    (tmp_path / common).parent.mkdir(exist_ok=True)
    first = 'def stable(): return 1\ndef changed(): return 2\n'
    (tmp_path / common).write_text(first)
    (tmp_path / helper).write_text('from app.shared.choices import changed as pick\ndef indirect(): return pick()')
    (tmp_path / one).write_text('from helper import indirect\ndef test_use(): assert indirect()')
    (tmp_path / two).write_text('from app.shared.choices import stable\ndef test_other(): assert stable()')
    prior_tree = {**tree, common: blob(first)}
    prior_keys = proofs(tmp_path, prior_tree, {one, two}, ['后端全量', today], calendar['neutral'])
    for name, inputs in prior_keys.items():
        (tmp_path / (digest(name) + '.json')).write_text(json.dumps({
            'inputs': inputs, 'digest': digest([name, inputs])}))

    def changed_hits(text):
        (tmp_path / common).write_text(text)
        candidates = {}
        current = proofs(tmp_path, {**prior_tree, common: blob(text)}, {one, two},
                         ['后端全量', today], calendar['neutral'], parent=prior_tree, migrations=candidates)
        return set(evidence['lookup'](tmp_path, current, allowed, migrations=candidates))

    optional = first.replace('def changed(): return 2',
                             'def changed(*, batch=None):\n    if batch is None: return 2\n    return batch')
    assert changed_hits(optional) == {one, two}
    assert changed_hits(optional.replace('return 2', 'return 3')) == {two}
    assert changed_hits(optional.replace('batch=None', 'batch=True')) == {two}
    for expr in ('pick(batch=3)', 'pick(**options)', 'callback(pick)'):
        (tmp_path / helper).write_text('from app.shared.choices import changed as pick\ndef indirect(): return ' + expr)
        assert changed_hits(optional) == {two}
    (tmp_path / helper).write_text('from app.shared.choices import changed as pick\ndef indirect(): return pick()')
    assert changed_hits(first.replace('return 2', 'return 3')) == {two}
    assert changed_hits(first.replace('return 1', 'return 3')) == {one}
    assert changed_hits(first + 'def unused(): return 3\n') == {one, two}
    assert not changed_hits(first.replace('changed()', 'changed(flag=register())'))
    assert not changed_hits('LIMIT = 5\n' + first)
    assert not changed_hits(first.replace('def changed', '@register\ndef changed'))
    for selector in ("'changed'", 'input()'):
        (tmp_path / two).write_text(
            f'from app.shared import choices\ndef test_other(): getattr(choices, {selector})()')
        assert not changed_hits(first.replace('return 2', 'return 3'))
    # 同一文件的类方法分别通过别名和间接调用访问两个公共函数。
    cases = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/backend_cases.py'))
    (tmp_path / one).write_text(
        'from helper import indirect\nfrom app.shared.choices import stable as read\n'
        'class TestPair:\n    def test_left(self): assert indirect()\n    def test_right(self): assert read()')
    (tmp_path / common).write_text(first)
    old_keys = proofs(tmp_path, prior_tree, {one}, ['后端全量', today], calendar['neutral'])
    folder = tmp_path / 'cases'
    plan = cases['prepare'](tmp_path, folder, old_keys, tmp_path)
    pair = [one + '::TestPair::test_' + side for side in ('left', 'right')]
    cases['save'](cache_module(), plan, pair)
    for value, expected in [('2', pair[1:]), ('1', pair[:1])]:
        text = first.replace('return ' + value, 'return 3')
        (tmp_path / common).write_text(text)
        partial = {}
        new_keys = proofs(tmp_path, {**prior_tree, common: blob(text)}, {one},
                          ['后端全量', today], calendar['neutral'], parent=prior_tree,
                          migrations={}, case_migrations=partial)
        assert cases['prepare'](tmp_path, folder, new_keys, tmp_path, partial)['reuse'] == expected
    # 即使静态路径判定可复用，运行时确实进入过变化函数的节点也要补测。
    plan['observed'] = {pair[0]: [common + '::stable'], pair[1]: ['fixture::shared']}
    cases['save'](cache_module(), plan, pair)
    assert not cases['prepare'](tmp_path, folder, new_keys, tmp_path, partial)['reuse']
    # 多次切换后仍按完整输入寻址，失败节点和损坏凭据均不能复活。
    ledger = tmp_path / 'ledger'
    for rev in ('a', 'b', 'c'):
        snapshot = {one: {'引用依赖': rev}}
        evidence['save'](cache_module(), ledger, snapshot, [one])
        current = cases['prepare'](tmp_path, folder, snapshot, tmp_path)
        cases['save'](cache_module(), current, pair[:1])
    original = {one: {'引用依赖': 'a'}}
    assert evidence['lookup'](ledger, original) == original
    restored = cases['prepare'](tmp_path, folder, original, tmp_path)
    assert restored['reuse'] == pair[:1]
    cases['save'](cache_module(), restored, [])
    assert not cases['prepare'](tmp_path, folder, original, tmp_path)['reuse']
    record = restored['files'][one][0]
    record.write_text(json.dumps({**json.loads(record.read_text()), 'digest': 'broken'}))
    assert not cases['prepare'](tmp_path, folder, snapshot, tmp_path)['reuse']
    # 同一文件混用直接请求、封装请求、未解析路径及间接夹具，不能互相扩大或抵扣。
    (tmp_path / source).write_text("""
from app.shared.choices import changed as read
router = APIRouter()
@router.get("/fixed")
def fixed(): return 1
@router.get("/affected")
def affected(): return read()
""")
    (tmp_path / one).write_text(_mixed_request_source())
    partial = {}
    text = first.replace('return 2', 'return 3')
    (tmp_path / common).write_text(text)
    proofs(tmp_path, {**prior_tree, common: blob(text)}, {one}, ['后端全量', today], calendar['neutral'],
           parent=prior_tree, migrations={}, case_migrations=partial)
    assert partial[one][0][1] == {'TestRoutes::test_safe'}
    (tmp_path / source).write_text('router = APIRouter()\n@router.get("/fixed")\ndef fixed(): return 1')
    (tmp_path / helper).write_text(tree[helper])
    (tmp_path / one).write_text('def test_db(db): pass')
    assert scoped({seed: 'seed2'})[one] != base[one]
    assert scoped({source: 'route2'})[two] != base[two]
    (tmp_path / two).write_text(_api_test_source())
    assert scoped({unrelated: 'other2'})[two] != scoped({})[two]
    (tmp_path / one).write_text('def test_dynamic(): open(input())')
    assert scoped({unrelated: 'other2'})[one] != scoped({})[one]
    for name in (one, two, source):
        (tmp_path / name).write_text(tree[name])
    # 只变更未调用夹具的正文时，间接消费者补测，其他文件继承。自动夹具不可绕过。
    before_fixture = b'import pytest\n@pytest.fixture()\ndef shared(): return 1\n@pytest.fixture()\ndef chained(shared): return shared'
    updated_fixture = before_fixture.replace(b'return 1', b'return 2')
    (tmp_path / fixture).write_bytes(updated_fixture)
    (tmp_path / one).write_text('def test_consumer(chained): pass')
    (tmp_path / two).write_text('def test_other(): pass')
    old_tree = {**tree, fixture: blob(before_fixture.decode())}
    new_tree = {**tree, fixture: blob(updated_fixture.decode())}
    upgrades = {}
    old_keys = proofs(tmp_path, old_tree, {one, two}, identity, calendar['neutral'])
    for name, inputs in old_keys.items():
        (tmp_path / (digest(name) + '.json')).write_text(json.dumps({
            'inputs': inputs, 'digest': digest([name, inputs])}))
    new_keys = proofs(tmp_path, new_tree, {one, two}, identity, calendar['neutral'],
                      parent=old_tree, migrations=upgrades)
    assert set(evidence['lookup'](tmp_path, new_keys, migrations=upgrades)) == {two}
    (tmp_path / one).write_text('def test_uses(chained): pass\ndef test_free(): pass')
    partial = {}
    proofs(tmp_path, new_tree, {one}, identity, calendar['neutral'], parent=old_tree,
           migrations={}, case_migrations=partial)
    assert partial[one][0][1] == {'test_free'}
    assert evidence['fixture_delta'](before_fixture, updated_fixture.replace(b'fixture()', b'fixture(autouse=True)')) is None
    # 交接跨过调度提交，历史夹具变化只能抵扣未使用它的节点。实际运行轨迹仍可否决。
    history_folder = tmp_path / 'history-cases'
    old_plan = cases['prepare'](tmp_path, history_folder, {one: old_keys[one]}, tmp_path)
    nodes = [one + '::test_uses', one + '::test_free']
    cases['save'](cache_module(), old_plan, nodes)
    def historical_reuse(previous, candidate):
        changes = {}
        current = proofs(tmp_path, candidate, {one}, identity, calendar['neutral'],
                         parent=candidate, migrations={}, case_migrations=changes, history=[previous])
        return cases['prepare'](tmp_path, history_folder, current, tmp_path, changes)['reuse']
    assert historical_reuse({fixture: old_tree[fixture]}, new_tree) == nodes[1:]
    old_plan['observed'][nodes[1]] = ['fixture::shared']
    cases['save'](cache_module(), old_plan, nodes)
    assert not historical_reuse({fixture: old_tree[fixture]}, new_tree)
    # 模块中的方法和无关函数独立判定，类注册和字段变化不得缩小影响。
    original_module = 'class Prices:\n    def quote(self): return 1\ndef fixed(): return 2\n'
    modified = original_module.replace('quote(self): return 1', 'quote(self, *, lock=None): return 3')
    assert evidence['method_changes'](original_module, modified)[0] == {'Prices', 'quote'}
    assert evidence['method_changes'](original_module, modified.replace('class Prices:', '@register\nclass Prices:')) is None
    assert evidence['method_changes'](original_module, modified.replace('class Prices:', 'class Prices:\n    flags = {}')) is None
    (tmp_path / one).write_text('from app.source import Prices, fixed\ndef test_uses(): Prices().quote()\ndef test_free(): fixed()')
    (tmp_path / source).write_text(original_module)
    previous_tree = {**new_tree, source: blob(original_module)}
    before = proofs(tmp_path, previous_tree, {one}, identity, calendar['neutral'])
    old_plan = cases['prepare'](tmp_path, history_folder, before, tmp_path)
    cases['save'](cache_module(), old_plan, nodes)
    (tmp_path / source).write_text(modified)
    candidate = {**new_tree, source: blob(modified)}
    assert historical_reuse({source: previous_tree[source]}, candidate) == nodes[1:]
    old_plan['observed'][nodes[1]] = [source + '::quote']
    cases['save'](cache_module(), old_plan, nodes)
    assert not historical_reuse({source: previous_tree[source]}, candidate)
    (tmp_path / source).write_text('router = APIRouter()\n@router.get("/fixed")\ndef fixed(): return 1')
    (tmp_path / one).write_text("def test_load(): import_module('app.source')")
    assert scoped({unrelated: 'other2'})[one] == scoped({})[one]
    assert scoped({source: 'route2'})[one] != scoped({})[one]
    (tmp_path / one).write_text("def test_load(): import_module(input())")
    assert scoped({unrelated: 'other2'})[one] != scoped({})[one]
    artwork = 'tests/backend/integration/workbench/artwork/test_artwork.py'
    sample = 'tests/fixtures/artwork/accounts/shot.jpg'
    (tmp_path / artwork).parent.mkdir(parents=True)
    (tmp_path / artwork).write_text('def test_render(client, path): client.get(path); sample.read_bytes()')
    def artwork_key(**changes):
        data = {**tree, artwork: 'render', sample: 'sample', **changes}
        return proofs(tmp_path, data, {artwork}, identity, calendar['neutral'])[artwork]
    assert artwork_key() == artwork_key(**{'frontend/vitest.config.ts': 'workers'})
    assert artwork_key() != artwork_key(**{sample: 'edited'})
    assert artwork_key() != artwork_key(**{source: 'endpoint'})
    for name in (one, two, fixture):
        (tmp_path / name).write_text(tree[name])
    runner = tmp_path / 'backend/run_regression.py'
    def full_key(branch, command):
        runner.write_text(f'def main():\n    if args.group == "changed":\n        {branch}\n    {command}\n')
        return proofs(tmp_path, {**tree, 'backend/run_regression.py': runner.read_text()},
                      {one}, ['后端全量'])[one]
    assert full_key('select()', 'run()') == full_key('different()', 'run()')
    assert full_key('select()', 'run()') != full_key('select()', 'skip()')
    version = 'backend/app/version.py'
    (tmp_path / one).write_text('from app.version import __version__')
    (tmp_path / version).write_text(
        "from pathlib import Path\n_version_file = Path(__file__).resolve().parents[2] / 'VERSION'\n"
        "__version__ = _version_file.read_text()")
    tree.update({version: 'v', 'VERSION': '1'})
    def full(changes):
        return proofs(tmp_path, {**tree, **changes}, {one, two}, ['后端全量'])
    assert full({}) == full({'docs/testing/测试元数据台账.csv': 'edited'})
    assert full({})[one] != full({'VERSION': '2'})[one]
    assert full({})[two] == full({one: 'edited'})[two]
    assert full({})[one] != full({'backend/requirements.lock.txt': 'edited'})[one]


def test_warm_queue_yields_only_between_stages_to_newer_dev(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    monkeypatch.setattr(warm, 'desktop_idle', lambda: True)
    monkeypatch.setattr(warm.os, 'getloadavg', lambda: (0, 0, 0))
    current, later = 'a' * 40, 'b' * 40
    plan = {'mode': 'selected', 'paths': ['frontend/src/business/orders/Orders.tsx'],
            'backend_paths': ['tests/backend/unit/test_one.py'], 'frontend_paths': [], 'e2e_mode': 'none'}
    progress = warm.WarmProgress(tmp_path, current, plan)
    assert not progress('后端选测', {'后端选测': 3}, ['前端类型检查'])
    warm.CACHE.atomic_json(tmp_path / 'pending.json', {'commit': later})
    monkeypatch.setattr(warm, 'queued_descendant', lambda *args: False)
    assert not progress('后端选测', {'后端选测': 3}, ['前端类型检查'])
    monkeypatch.setattr(warm, 'queued_descendant', lambda *args: True)
    assert progress('后端选测', {'后端选测': 3}, ['前端类型检查'])
    assert not progress('前端生产构建', {'前端生产构建': 4}, [])
    assert not (tmp_path / (current + '.json')).exists()
    assert warm.WarmProgress(tmp_path, later, plan).estimate(['后端选测']) == 3
    assert progress.estimate(['未采样阶段']) is None
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '1')
    batch = warm.WarmProgress(tmp_path, current, dict(plan, e2e_mode="all"))
    times = {'后端选测': 9, '前端选测': 5, '浏览器 E2E': 7, '前端生产构建': 4}
    assert batch('前端选测', times, ['后端选测', '浏览器 E2E', '前端生产构建'])
    assert batch('浏览器 E2E', times, ['后端选测', '前端生产构建'])
    assert batch('后端选测', times, ['前端生产构建'])
    batch('前端生产构建', times, [])
    assert batch.estimate(list(times)) == 13

    # 发布进程的串行配置不能阻塞提交预热。旧后端仍持锁时，新提交的另两路先接管。
    import threading
    from concurrent.futures import ThreadPoolExecutor
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '0')
    monkeypatch.delenv('HEIJIN_WARM_PARALLEL', raising=False)
    (tmp_path / 'pending.json').unlink()
    older, newer = [warm.WarmProgress(tmp_path, sha, plan) for sha in (current, later)]
    assert newer.parallel
    start = threading.Event()
    def take(title):
        start.set()
        with newer.lane(title) as acquired:
            return acquired
    with ThreadPoolExecutor(max_workers=3) as pool:
        with older.lane('后端选测') as acquired:
            assert acquired
            warm.CACHE.atomic_json(tmp_path / 'pending.json', {'commit': later})
            waiting = pool.submit(take, '后端全量')
            assert start.wait(3)
            assert pool.submit(take, '前端全量').result(3)
            assert pool.submit(take, '浏览器 E2E').result(3)
            assert not waiting.done()
            with older.lane('前端选测') as stale:
                assert not stale
            assert older.handed_off
        assert waiting.result(3)
    assert not list(tmp_path.glob('backend.json'))



def test_warm_handoff_keeps_passed_stages_without_publishing_receipt(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import local_release as release
    commit = 'd' * 40
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', lambda op, *_: commit if op == 'rev-parse' else '')
    calls = []
    monkeypatch.setattr(release, 'run_serial_gate', lambda cwd, args, env: calls.append(args) or [])
    plan = dict(mode='static', severity='P3', base='b' * 40, paths=['docs/example.md'])
    passed, _ = release.run_gates(commit, '1.2.3', plan, production_version='1.2.2', warm=True,
                                  checkpoint=lambda title, times, pending: title == '后端静态检查')
    assert not passed and len(calls) == 2
    assert not cache_module().warm_receipt(commit).exists()
    report = next((tmp_path / 'outputs/local-release/reports').glob('*/release-test-report.md'))
    assert '| 结果 | 已交接 |' in report.read_text()
    release.run_gates(commit, '1.2.3', plan, production_version='1.2.2', warm=True)
    assert '后端静态检查' in plan['stage_cache']


def test_browser_chains_keep_finance_dependencies_and_reject_incomplete_mapping(monkeypatch, tmp_path):
    import runpy
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import local_release as release
    scope = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/e2e_test_scope.py'))
    assert scope['ORDER_IMPORT'] in scope['select'](['backend/app/settings/auth/router.py'], False)[1]
    assert scope['select'](['frontend/src/shared/hooks/useImagePreview.ts'], False)[0] == 'selected'
    deposits = 'frontend/src/finance/deposits/DepositModal.tsx'
    transfers = 'frontend/src/finance/transfers/TransferModal.tsx'
    payment = 'frontend/src/business/installments/hooks/useContractActions.ts'

    def plan(*paths):
        selected = dict(mode='selected', frontend_incremental=True, e2e_core=True,
                        e2e_mode='all', paths=list(paths))
        release.select_incremental_browser(selected, list(paths))
        return selected

    change = plan(deposits, transfers)
    cases = change['e2e_cases']
    assert set(cases) == set(scope['FINANCE_SPECS'])
    assert sum(map(len, cases.values())) == 2
    assert scope['SMOKE_SPEC'] in change['e2e_paths']
    args = next(args for name, _, args in release.gate_commands(change) if name == '浏览器 E2E')
    assert '--selected-cases' in args and sum(':' in arg for arg in args) == 2
    assert sum(map(len, plan(payment)['e2e_cases'].values())) == 3
    assert not plan(deposits, 'frontend/src/finance/cashflow/CashflowTab.tsx').get('e2e_cases')
    assert 'e2e_cases' not in plan(deposits, 'frontend/src/shared/api/auth.ts')
    assert plan('frontend/src/settings/ai_training/AiTrainingPanel.tsx')['e2e_mode'] == 'selected'
    assert plan('frontend/src/settings/ai_training/Unknown.tsx')['e2e_mode'] == 'all'

    # 在真实 Git 树中验证旧参数分支、业务别名和未识别的导入。测试仓库不依赖项目历史。
    import subprocess
    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()
    git('init', '-q')
    shared = scope['INSTALLMENT_SHARED']
    reader = 'backend/app/business/installments/queries/filters.py'
    stable = 'backend/app/operations/reports/analysis.py'
    for path in (shared, reader, stable, *scope['CORE_SPECS']):
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
    for path in scope['CORE_SPECS']:
        (tmp_path / path).write_bytes((_repo.REPO_ROOT / path).read_bytes())
    prefix = 'from app.shared.orders.installment_customers import '
    (tmp_path / reader).write_text(prefix + 'payers as read\ndef rows(): return read()')
    (tmp_path / stable).write_text(prefix + 'condition\ndef report(): return condition()')
    (tmp_path / shared).write_text('def condition(): return 1\ndef payers(): return condition()')
    git('add', '--', shared, reader, stable, *scope['CORE_SPECS'])
    git('commit', '-qm', 'base')
    (tmp_path / shared).write_text('def condition(*, batch=None):\n    if batch is None: return 1\n'
                                   '    return batch\ndef payers(): return condition(batch=2)')
    git('commit', '-qm', 'batch', '--', shared)
    matched = scope['installment_scope'](tmp_path, 'HEAD^', 'HEAD', [shared])
    assert matched['callers'] == [reader] and sum(map(len, matched['cases'].values())) == 3
    assert not scope['installment_scope'](tmp_path, 'HEAD^', 'HEAD', [shared, 'backend/app/api.py'])
    (tmp_path / stable).write_text(prefix + '*\n')
    git('commit', '-qm', 'ambiguous', '--', stable)
    assert not scope['shared_callers'](tmp_path, 'HEAD~2', 'HEAD')
    sale = scope['SALE_SHARED']
    (tmp_path / sale).write_text('def period(): return 1\ndef stable(): return 2')
    (tmp_path / stable).write_text('from app.shared.orders.order_sale import period as select_period')
    (tmp_path / reader).write_text('def read():\n    from app.shared.orders.order_sale import stable\n    return stable()')
    git('add', '--', sale, stable, reader)
    git('commit', '-qm', 'sale')
    (tmp_path / sale).write_text('def period(): return 2\ndef stable(): return 2')
    git('commit', '-qm', 'period', '--', sale)
    assert scope['shared_callers'](tmp_path, 'HEAD^', 'HEAD', sale) == [stable]

    # 改动浏览器清单后，旧标题映射不可继续抵扣未识别的流程。
    for path in (deposits, *scope['FINANCE_SPECS']):
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / path).write_bytes((_repo.REPO_ROOT / path).read_bytes())
    impact = release.release_impact_module()
    assert impact.finance_flow_cases(tmp_path, [deposits], scope)
    with (tmp_path / scope['TRANSFER']).open('a') as stream:
        stream.write('\ntest("新的资金流程", { tag: "@core" }, async () => {})\n')
    assert impact.finance_flow_cases(tmp_path, [deposits], scope) == {}


def test_imported_test_helpers_invalidate_dependent_file_proofs(tmp_path):
    import runpy
    shared = 'tests/backend/unit/test_shared_values.py'
    caller = 'tests/backend/unit/test_amount.py'
    web = 'tests/frontend/unit/format.test.ts'
    view = 'tests/frontend/unit/display.test.ts'
    for name, code in ((shared, 'VALUE = 1'), (caller, 'from .test_shared_values import VALUE'),
                       (web, 'export const data = 1'), (view, 'import { data } from "./format.test"')):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(code)
    # 直接验证生产使用的 Python 导入解析和 Vitest 依赖图，辅助文件变更须影响调用者。
    base = _repo.REPO_ROOT / 'scripts/ops/release'
    backend = runpy.run_path(str(base / 'backend_evidence.py'))
    frontend = runpy.run_path(str(base / 'web_evidence.py'))
    tree = {name: 'old' for name in (shared, caller, web, view)}
    def fingerprint(inputs):
        return backend['proofs'](tmp_path, inputs, {caller}, ['后端选测', 'env'])[caller]
    assert fingerprint(tree) != fingerprint({**tree, shared: 'new'})
    graph = {'local': [web, view], 'externalTests': [], 'deps': {view: [view, web]}}
    assert frontend['frontend_keys'](tree, graph, 'env')[0] != frontend['frontend_keys'](
        {**tree, web: 'new'}, graph, 'env')[0]


def test_installment_read_scope_rejects_unknown_callers_and_other_functions(tmp_path):
    import runpy
    import subprocess

    impact = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/impact_scope.py'))
    files = impact['INSTALLMENT_SERIALIZATION']

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    git('init', '-q')
    for name in impact['INSTALLMENT_ROUTERS']:
        path = tmp_path / f'backend/app/business/installments/routers/{name}.py'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('from .responses import installment_output\n')
    for name, function in files.items():
        p = tmp_path / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(f'def {function}(): return 1\ndef other(): return 1\n')
    git('add', 'backend')
    git('commit', '-qm', 'base')
    for name, function in files.items():
        (tmp_path / name).write_text(f'def {function}(): return 2\ndef other(): return 1\n')
    git('commit', '-qam', 'read change')
    check = impact['installment_serialization_scope']
    assert check(tmp_path, 'HEAD^', 'HEAD', list(files)) == set(files)
    name = next(iter(files))
    (tmp_path / name).write_text((tmp_path / name).read_text().replace('other(): return 1', 'other(): return 2'))
    git('commit', '-qam', 'mixed change')
    assert not check(tmp_path, 'HEAD~2', 'HEAD', list(files))
    git('checkout', '--detach', 'HEAD^')
    caller = 'backend/app/new_consumer.py'
    (tmp_path / caller).write_text('from app.business.installments.routers.responses import schedule_output\n')
    git('add', caller)
    git('commit', '-qm', 'new caller')
    assert not check(tmp_path, 'HEAD~2', 'HEAD', list(files))


def test_profit_expression_reuse_requires_unchanged_scope_and_known_callers(tmp_path, monkeypatch):
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import local_release as release
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    path = 'backend/app/operations/_shared.py'
    report = 'tests/backend/integration/operations/reports/test_profit_monthly_accounting.py'

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    def put(name, text):
        file = tmp_path / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
        git('add', '--', name)

    git('init', '-q')
    original = ('from app.shared.orders.order_profit_recognition import recognized_profit_date_expression\n'
                'def period_order_query(user, from_date, sale_date=None):\n'
                '    if sale_date is None:\n        sale_date = recognized_profit_date_expression()\n'
                '    return scoped_order_dates(user, from_date, sale_date)\n')
    import e2e_test_scope
    for spec in e2e_test_scope.CORE_SPECS:
        put(spec, '// core')
    put(path, original)
    put('backend/app/operations/reports/profit.py', 'from .._shared import period_order_query as query\n')
    groups = {'reporting': [report], 'smoke': ['tests/backend/unit/test_money.py'],
              'profit-allocation': ['tests/backend/integration/business/test_profit_allocation.py'],
              'orders': ['tests/backend/integration/business/test_flow_sale.py']}
    put('backend/run_regression.py', f'GROUPS = {groups!r}')
    for tests in groups.values():
        for name in tests:
            put(name, 'def test_example(): pass\n')
    git('commit', '-qm', 'base')
    base = git('rev-parse', 'HEAD')
    cached = 'from functools import cache\n' + original.replace(
        'def period_order_query', '@cache\ndef _default_profit_date() -> ColumnElement[date]:\n'
        '    return recognized_profit_date_expression()\ndef period_order_query').replace(
        'sale_date = recognized_profit_date_expression()', 'sale_date = _default_profit_date()')

    def plan(source):
        put(path, source)
        git('commit', '-qm', 'candidate')
        return release.release_test_plan(git('rev-parse', 'HEAD'), {'commit': base})

    put('docs/testing/测试用例库.csv', 'case')
    scoped = plan(cached)
    assert scoped['mode'] == 'selected' and scoped['backend_special']
    assert report in scoped['backend_paths'] and groups['orders'][0] in scoped['backend_paths']
    assert '前端选测' not in release.required_gates(scoped)
    assert scoped['e2e_core'] and len(scoped['e2e_paths']) >= 4
    page = 'frontend/src/operations/reports/AnalysisReport.tsx'
    put(page, 'export const analysis = true')
    mixed = plan(cached)
    assert mixed['mode'] == 'selected' and page in mixed['frontend_paths']
    assert report in mixed['backend_paths'] and set(scoped['e2e_paths']) <= set(mixed['e2e_paths'])
    for unsafe in ('None, from_date', 'user, None'):
        assert plan(cached.replace('scoped_order_dates(user, from_date', 'scoped_order_dates(' + unsafe))['mode'] == 'full'
    assert plan(cached.replace('expression()', 'expression(include_unfinished_installments=True)'))['mode'] == 'full'
    put('backend/app/finance/overview/extra.py', 'from app.operations._shared import period_order_query\n')
    assert plan(cached)['mode'] == 'full'


def test_warm_failure_finishes_independent_gates_and_blocks_receipt(tmp_path, monkeypatch):
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import local_release as release
    from unittest.mock import Mock
    process = Mock()
    with monkeypatch.context() as patch:
        signal_group = Mock(side_effect=[None, PermissionError(), ProcessLookupError()])
        patch.setattr(release.os, 'killpg', signal_group)
        release.stop_parallel_gates([process])
        assert [call.args[1] for call in signal_group.call_args_list] == [release.signal.SIGTERM, 0, 0]
        process.wait.assert_called_once()
        signal_group.side_effect = PermissionError()
        with pytest.raises(PermissionError):
            release.stop_parallel_gates([process])
    commit = 'd' * 40
    monkeypatch.setattr(release, 'ROOT', tmp_path)
    monkeypatch.setattr(release, 'git', lambda op, *_: commit if op == 'rev-parse' else '')
    plan = dict(mode='full', severity='P0', base='b' * 40, paths=['backend/app/api.py'])
    calls = []

    import threading
    monkeypatch.setenv('HEIJIN_RELEASE_PARALLEL', '1')
    together = threading.Barrier(3, timeout=5)

    def run(cwd, args, env):
        calls.append(args)
        if '--backend-only' in args or {'test:full:all', 'test:e2e:parallel'}.intersection(args):
            assert env['HEIJIN_COMMIT_WARMUP'] == '1'
            assert env['GOMAXPROCS'] == env['RAYON_NUM_THREADS'] == '2'
            if 'test:e2e:parallel' in args:
                assert env['HEIJIN_E2E_CONCURRENCY'] == '2'
            if '--backend-only' in args:
                assert '--parallel' not in args and env['PYTEST_ADDOPTS'].endswith('-n 2 --dist=loadfile')
            together.wait()
        if 'run_regression.py' in args or 'test:e2e:parallel' in args:
            raise subprocess.CalledProcessError(1, args)
        return []

    monkeypatch.setattr(release, 'run_serial_gate', run)
    with pytest.raises(subprocess.CalledProcessError):
        release.run_gates(commit, '1.2.3', plan, production_version='1.2.2', warm=True)
    assert any('test:full:all' in cmd for cmd in calls)
    assert any('test:e2e:parallel' in cmd for cmd in calls)
    assert calls[-1] == ['npm', 'run', 'build']
    report = next((tmp_path / 'outputs/local-release/reports').glob('*/release-test-report.md')).read_text()
    assert '| 结果 | 失败 |' in report and '| 后端全量 | 失败 |' in report and '| 浏览器 E2E | 失败 |' in report
    assert not cache_module().warm_receipt(commit).exists()
    calls.clear()
    monkeypatch.setattr(release, 'run_serial_gate', lambda cwd, args, env: calls.append(args) or [])
    gates, _ = release.run_gates(commit, '1.2.3', plan, production_version='1.2.2', warm=True)
    assert '前端全量' in gates and '前端全量' in plan['stage_cache']
    assert not any('test:full:all' in cmd for cmd in calls)
    assert any('run_regression.py' in cmd for cmd in calls)
    assert any('test:e2e:parallel' in cmd for cmd in calls)


def test_backend_layers_preserve_dependencies_and_priority(tmp_path):
    """后端预热按层派发，迁移变化仅复用离线单元或经调用链和历史轨迹核验的无关用例。"""
    import runpy
    root = _repo.REPO_ROOT / 'scripts/ops/release'
    cases = runpy.run_path(str(root / 'backend_cases.py'))
    evidence = runpy.run_path(str(root / 'backend_evidence.py'))
    fast = 'tests/backend/unit/system/test_money.py'
    quick = 'tests/backend/unit/system/contracts/test_api_contract.py'
    business = 'tests/backend/integration/finance/test_finance.py'
    deep = 'tests/backend/integration/system/migrations/test_migration.py'
    db = 'tests/backend/unit/business/test_db.py'
    model = 'class Item(Base):\n    __tablename__ = "items"\n'
    field = '    posted: Mapped[date | None] = mapped_column(Date)\n'
    assert evidence['nullable_columns'](model, model + field) == {('Item', 'items', 'posted')}
    for unsafe in (field.replace(' | None', ''), field.replace('Date)', 'Date, index=True)'),
                   field.replace('Date)', 'Date, default=None)'), field + '    changed = True\n'):
        assert not evidence['nullable_columns'](model, model + unsafe)
    assert not evidence['nullable_columns'](model + field, model)
    digest = cases['digest']
    source = b'def test_read(): pass'
    test_file = tmp_path / business
    test_file.parent.mkdir(parents=True, exist_ok=True)
    test_file.write_bytes(source)
    shared, bodies = cases['signatures'](source)
    previous = {'环境或运行配置': 'before', '引用依赖': 'old'}
    base = digest([business, shared, previous])
    node = business + '::test_read'
    passed = {f'{node}[{i}]': {'signature': bodies['test_read'], 'observed': trace}
              for i, trace in enumerate((['sql::select::other'], ['sql::select::items'], [], ['app::changed']))}
    (tmp_path / (digest(business) + '.json')).write_text(json.dumps(
        {'base': base, 'digest': digest([base, passed]), 'passed': passed}))
    for runtime, expected in [('before', [node + '[0]']), ('other', [])]:
        old_inputs = {**previous, '环境或运行配置': runtime}
        changes = {business: [(old_inputs, {'test_read'}, {'table::items', 'app::changed'})]}
        plan_cases = cases['prepare'](tmp_path, tmp_path, {business: {'环境或运行配置': 'new'}},
                                      tmp_path, changes)
        assert plan_cases['reuse'] == expected

    identity = ['后端全量', 'env', '1.0', {}]
    seed = 'backend/scripts/performance_seed.py'
    assert evidence['runtime_digest'](tmp_path, {seed: 'a'}, identity) == evidence['runtime_digest'](
        tmp_path, {seed: 'b'}, identity)
    orm = 'backend/app/domain/item.py'
    migration = 'backend/alembic/versions/v.py'
    fixture_path = 'tests/backend/conftest.py'
    original = {business: 'same', fixture_path: 'fixture', orm: 'before', migration: 'old'}
    current = {**original, orm: 'after', migration: 'new'}
    schema = (original, {orm, migration}, {orm}, {('Item', 'items', 'posted')})
    test_file.write_text('def test_read(): pass\ndef test_item(): return obj.posted\n')
    for filename, content in ((fixture_path, ''), (orm, model + field)):
        target = tmp_path / filename
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
    candidates = {}
    evidence['proofs'](tmp_path, current, [business], identity, 'neutral', schema=schema,
                       migrations={}, case_migrations=candidates)
    prior, allowed, _ = next(row for row in candidates[business] if 'table::items' in row[2])
    assert allowed() == {'test_read'}
    original_key = evidence['proofs'](tmp_path, original, [business], identity, 'neutral')[business]
    assert prior == {k: v for k, v in original_key.items() if k != '测试文件'}
    for changed in (fixture_path, 'backend/requirements.lock.txt'):
        candidates = {}
        evidence['proofs'](tmp_path, {**current, changed: 'edited'}, [business], identity, 'neutral',
                           schema=(original, schema[1] | {changed}, *schema[2:]),
                           migrations={}, case_migrations=candidates)
        assert not any('table::items' in row[2] for row in candidates.get(business, ()))

    def plan(version, lock='a'):
        tree = {'backend/alembic/squashed_versions/0024.py': version, 'backend/requirements.lock.txt': lock}
        old = evidence['runtime_digest'](tmp_path, tree, identity)
        keys = {p: {'环境或运行配置': old, '测试文件': p, '引用依赖': 'same'}
                for p in (deep, business, quick, fast, db)}
        keys[db]['夹具与专项依赖'] = 'fixture'
        aliases = {}
        evidence['isolate_migrations'](tmp_path, tree, identity, None, keys, aliases)
        assert old in aliases[keys[fast]['环境或运行配置']]
        return keys
    before, after = plan('old'), plan('new')
    assert {p for p in before if before[p] == after[p]} == {fast}
    assert plan('new', 'b')[fast] != after[fast]
    # 维护脚本与 ORM 变化不能污染纯计算用例。显式导入和数据库夹具仍失效。
    fixture = 'tests/backend/conftest.py'
    model = 'backend/app/domain/new_model.py'
    tool = 'backend/scripts/maintenance/fix.py'
    reader = 'tests/backend/unit/settings/test_script.py'
    sources = {fast: 'def test_x(): pass', db: 'def test_db(db): pass',
               reader: 'from scripts.maintenance.fix import repair', fixture: '',
               model: 'class Model: pass', tool: 'def repair(): pass'}
    def snapshot(version):
        tree = {**sources, model: version, tool: version}
        values = evidence['proofs'](tmp_path, tree, [fast, db, reader], identity, sources=sources)
        evidence['isolate_migrations'](tmp_path, tree, identity, None, values, {})
        return values
    first, second = snapshot('old'), snapshot('new')
    assert first[fast] == second[fast]
    assert first[reader]['引用依赖'] != second[reader]['引用依赖']
    assert first[db]['引用依赖'] != second[db]['引用依赖']
    # 交接跨过静态门禁变动和空提交。旧通过凭据只能迁移检查目录，锁文件变化仍失效。
    import subprocess
    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()
    git('init', '-q')
    check = 'backend/scripts/checks/check_shared_layer.py'
    (tmp_path / check).parent.mkdir(parents=True)
    def revision(value):
        (tmp_path / check).write_text(value)
        git('add', '--', check)
        git('commit', '-qm', value)
        return git('ls-tree', 'HEAD', check).split('\t')[0]
    original = revision('first')
    latest = revision('next')
    git('commit', '--allow-empty', '-qm', 'handoff')
    lock = 'backend/requirements.lock.txt'
    tree = {check: latest, lock: 'same'}
    groups = evidence['check_history'](tmp_path, 'HEAD', tree)
    assert {check: original} in groups
    old_key = evidence['digest']([identity, {check: original, lock: 'same'}])
    def matching(snapshot):
        aliases = evidence['runtime_aliases'](tmp_path, snapshot, 'HEAD', identity, None, checks=groups)
        return old_key in aliases[evidence['runtime_digest'](tmp_path, snapshot, identity)]
    assert matching(tree) and not matching({**tree, lock: 'changed'})
    web = runpy.run_path(str(root / 'web_evidence.py'))
    assert {check: original, lock: 'same'} in list(web['previous_tool_trees'](tmp_path, 'HEAD', tree))
    layers = cases['layer_plan'](after, {fast}, {})
    assert layers == {fast: 'Fast', quick: 'Quick', business: 'Business', db: 'Business', deep: 'Deep'}
    from types import SimpleNamespace
    items = [SimpleNamespace(nodeid='../' + p + '::test_x') for p in layers]
    cases['order_pending'](items, layers)
    assert [i.nodeid for i in items] == ['../' + p + '::test_x' for p in (fast, quick, business, db, deep)]
    assert cases['layer']('tests/backend/integration/business/test_flow_sale.py', {}) == 'Deep'


def test_backend_handoff_only_drains_superseded_dev_files(tmp_path, monkeypatch, request):
    import runpy
    import subprocess
    from types import SimpleNamespace
    plugin = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/warm_scheduler.py'))
    state = tmp_path / 'outputs/local-release/warm'
    state.mkdir(parents=True)

    def commit(name):
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(name)
        def git(*args):
            return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                            *args], cwd=tmp_path, text=True).strip()
        if not (tmp_path / '.git').exists():
            git('init', '-qb', 'dev')
        git('add', '--', name)
        git('commit', '-qm', 'test')
        head = git('rev-parse', 'HEAD')
        (state / 'pending.json').write_text(json.dumps({'commit': head}))
        return head

    base = commit('backend/app/example.py')
    docs = commit('docs/example.md')
    assert not plugin['queued_descendant'](state, base, docs)
    template = commit('.github/pull_request_template.md')
    assert not plugin['queued_descendant'](state, base, template)
    version = commit('VERSION')
    assert not plugin['queued_descendant'](state, base, version)
    later = commit('tests/backend/unit/test_example.py')
    assert not plugin['queued_descendant'](state, base, docs)
    assert plugin['queued_descendant'](state, base, later)
    marker = tmp_path / 'handoff.json'
    monkeypatch.setenv('HEIJIN_WARM_QUEUE', json.dumps([str(state), base, str(marker)]))
    config = SimpleNamespace(getvalue=lambda key: ['popen'] if key == 'tx' else 'loadfile')
    # 按 -p 插件先于仓库 conftest 注册的实际顺序验证 firstresult 调度。
    from xdist import newhooks
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops/release'))
    import warm_scheduler
    manager = pytest.PytestPluginManager()
    manager.add_hookspecs(newhooks)
    manager.register(warm_scheduler)
    manager.register(request.config.pluginmanager.get_plugin(str((_repo.REPO_ROOT / 'tests/backend/conftest.py').resolve())))
    config.getoption = lambda key, default=None: 'loadfile'
    def choose():
        return manager.hook.pytest_xdist_make_scheduler(config=config, log=None)
    scheduler = choose()
    assert hasattr(scheduler, 'drain_if_superseded')
    with monkeypatch.context() as normal:
        normal.delenv('HEIJIN_WARM_QUEUE')
        assert not hasattr(choose(), 'drain_if_superseded')
    scheduler.workqueue['untouched'] = {}
    scheduler.assigned_work['active'] = {'inflight': {'id': False}}
    scheduler.drain_if_superseded()
    assert not scheduler.workqueue and scheduler.assigned_work['active']['inflight'] == {'id': False}
    assert json.loads(marker.read_text())['commit'] == later
    session = SimpleNamespace(exitstatus=0, config=config)
    plugin['pytest_sessionfinish'](session, 0)
    assert session.exitstatus != 0


def test_web_warm_dependencies_and_case_identity(tmp_path, capsys):
    """前端按引用复用，发布工具和文档只使相关读盘测试失效，缺少可信依赖图时拒绝复用。"""
    import runpy
    import subprocess

    scope = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/web_evidence.py'))
    a, b = 'tests/frontend/a.test.ts', 'tests/frontend/b.test.ts'
    source = 'frontend/src/business/orders.ts'
    tree = {a: '1', b: '2', source: '3', 'setup': '4'}
    deps = {a: [a, source], b: [b]}
    graph = dict(local=[a, b, source], deps=deps, externalTests=[b])

    # 缺失、部分和损坏的凭据均按执行器实际命中统计，预判不撤回或改写记录。
    keys, inputs = scope['frontend_keys'](tree, graph, 'same')
    receipt = tmp_path / 'preview.json'
    def preview():
        return scope['_consume'](receipt, keys, inputs, True, None, False, None, preview=True)
    assert not preview()[1] and not receipt.exists()
    passed = {a: keys[a]}
    receipt.write_text(json.dumps({'passed': passed, 'digest': scope['digest'](passed)}))
    raw = receipt.read_bytes()
    assert preview()[1:] == (passed, {b: '无通过记录'})
    assert receipt.read_bytes() == raw
    receipt.write_text('{}')
    assert not preview()[1] and receipt.read_text() == '{}'
    # 同一辅助函数的间接调用放到对应回调。共享钩子、重名和动态用例须保守处理。
    inspect = """
        import { testBodies } from './frontend/scripts/testing/shared-ui-impact.mjs';
        const split = text => testBodies('sample.test.ts', text);
        const source = "function value(){return 1} function use(){return value()} " +
                       "it('a', () => use()); it('b', () => 2)";
        const shared = "beforeEach(() => value()); ";
        const update = source.replace('return 1', 'return 3');
        console.log(JSON.stringify([split(source), split(update), split(shared + source), split(shared + update),
          split(source.replace("'b'", "'a'")), split("it(name, () => 1)")]));
    """
    original, updated, shared, changed, duplicate, dynamic = json.loads(subprocess.check_output(
        ['node', '--input-type=module', '-e', inspect], cwd=_repo.REPO_ROOT, text=True))
    assert original['common'] == updated['common']
    assert original['cases']['a'] != updated['cases']['a'] and original['cases']['b'] == updated['cases']['b']
    assert shared['common'] != changed['common'] and duplicate is None and dynamic is None
    case_inputs = {}
    def vitest_cases(version, module, callbacks):
        graph = dict(local=[a, source], deps={a: [a, source]}, imports={a: [a, source]},
                     externalTests=[], bodies={a: callbacks})
        scope['frontend_keys']({a: version, source: module}, graph, 'env', case_keys=case_inputs)
        return case_inputs[a]
    baseline = vitest_cases('v1', 'lib', original)
    assert sum(baseline[k] == v for k, v in vitest_cases('v2', 'lib', updated).items()) == 1
    assert all(baseline[k] != v for k, v in vitest_cases('v1', 'changed', original).items())

    def browser_scope(value):
        spec = tmp_path / 'scope.spec.ts'
        spec.write_text(f'function helper(){{return {value}}}\n'
                        'test("a", () => helper());\ntest("b", () => 2);')
        raw = subprocess.check_output(['node', 'frontend/scripts/testing/e2e-case-impact.mjs', '--warm-keys'],
                                      cwd=_repo.REPO_ROOT, input=json.dumps([str(spec)]), text=True)
        return json.loads(raw)[str(spec)]
    prior, revised = browser_scope(1), browser_scope(2)
    assert prior['common'] == revised['common']
    assert prior['lines']['2'] != revised['lines']['2'] and prior['lines']['3'] == revised['lines']['3']

    # 同时检查真实 TypeScript 导入图：固定样式读取与启动脚本的测试应区别处理。
    business = 'tests/frontend/module/workbench/WorkbenchPage.test.tsx'
    tooling = 'tests/frontend/unit/system/test-changed.test.ts'
    shell = 'tests/frontend/module/system/AppShell.test.tsx'
    finance = 'tests/frontend/module/finance/cashflow/FinancePage.cashflow.test.tsx'
    panel = 'tests/frontend/module/business/installments/InstallmentsPanel.actions.test.tsx'
    audit = 'tests/frontend/module/settings/audit/AuditPanel.test.tsx'
    orders = 'tests/frontend/module/business/orders/OrdersPage.profit-allocation.test.tsx'
    style = 'frontend/src/business/installments/InstallmentsPanel.css'
    actual = json.loads(subprocess.check_output(
        ['node', 'frontend/scripts/testing/shared-ui-impact.mjs', str(_repo.REPO_ROOT), '--warm-dependencies'],
        cwd=_repo.REPO_ROOT, input=json.dumps([business, tooling, panel, shell, finance, audit, orders]), text=True, timeout=60))
    assert actual['externalTests'] == [tooling]
    api = 'frontend/src/shared/api/profitAllocation.api.ts'
    report_api = 'frontend/src/shared/api/reports.api.ts'
    audit_style = 'frontend/src/settings/audit/AuditPanel.css'
    assert api in actual['apiDeps'][orders] and report_api in actual['apiDeps'][audit]
    assert audit_style in actual['styleDeps'][audit]
    assert tooling not in actual['apiDeps']
    assert not any(name.endswith(('/auth.api.ts', '/session.api.ts')) for name in actual['api'])
    isolated = dict(graph, api=[api], apiDeps={a: []}, styles=[audit_style], styleDeps={a: []})
    def input_keys(**updates):
        return scope['frontend_keys']({**tree, api: '1', audit_style: '1', **updates}, isolated, 'env')[0]
    baseline = input_keys()
    for updates in ({api: '2'}, {audit_style: '2'}, {api: '2', audit_style: '2'}):
        changed_inputs = input_keys(**updates)
        assert changed_inputs[a] == baseline[a] and changed_inputs[b] != baseline[b]
    assert all(input_keys(setup='2')[p] != baseline[p] for p in deps)
    entry = 'frontend/src/app/pagePrefetch.ts'
    assert all(entry in actual['scopedDeps'][test] for test in (shell, finance))
    assert tooling not in actual['scopedDeps']
    # 工作台通过快捷入口间接导入，分期面板不依赖预取入口。
    assert entry in actual['scopedDeps'][business]
    assert entry not in actual['scopedDeps'][panel]
    scoped = dict(graph, scoped=[entry], scopedDeps={a: []})
    before = scope['frontend_keys']({**tree, entry: 'old'}, scoped, 'env')[0]
    after = scope['frontend_keys']({**tree, entry: 'new'}, scoped, 'env')[0]
    assert before[a] == after[a] and before[b] != after[b]
    assert tooling not in actual['imports'][business]
    assert business in actual['imports'][business]
    assert style in actual['styles'] and style in actual['styleDeps'][panel]
    assert tooling not in actual['styleDeps']
    assert set(actual['preview']) == scope['PREVIEW']
    assert tooling not in actual['previewDeps']
    assert all('/shared/styles/' not in path for path in actual['styles'])
    # 真实 Git 父树，仅未引用的文件可复用，直接读盘和无证据的文件继续补测。
    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()
    git('init', '-q')
    (tmp_path / style).parent.mkdir(parents=True)
    for color in ('red', 'blue'):
        (tmp_path / style).write_text('.local { color: ' + color + ' }')
        git('add', '--', style)
        git('commit', '-qm', color)
    def layer_blob(entry):
        source = 'export const fastTests = [\n' + entry + '\n];\n'
        oid = subprocess.check_output(['git', 'hash-object', '-w', '--stdin'], input=source,
                                      cwd=tmp_path, text=True).strip()
        return {scope['LAYERS']: '100644 blob ' + oid}
    baseline = layer_blob('  "tests/frontend/a.test.ts",')
    added = layer_blob('  "tests/frontend/a.test.ts",\n  "tests/frontend/b.test.ts",')
    assert scope['layer_changes'](tmp_path, baseline, added) == {b}
    with pytest.raises(ValueError):
        scope['layer_changes'](tmp_path, baseline, layer_blob('  ...dynamic,'))
    def snapshot(ref):
        return {**tree, style: git('ls-tree', ref, '--', style).split('\t')[0]}
    fresh = snapshot('HEAD')
    traced = dict(graph, styles=[style], styleDeps={a: []})
    previous = scope['frontend_keys'](snapshot('HEAD^'), traced, 'env')[0]
    assert scope['style_keys'](tmp_path, 'HEAD', fresh, 'env', traced) == {a: previous[a]}
    assert not scope['style_keys'](tmp_path, 'HEAD', fresh, 'env', dict(traced, styleDeps={a: [style]}))
    mixed = scope['style_keys'](tmp_path, 'HEAD', {**fresh, source: 'changed'}, 'env', traced)
    assert mixed[a] != previous[a]
    earlier = git('rev-parse', 'HEAD')
    (tmp_path / style).write_text('.local { color: green }')
    git('commit', '-qm', 'green', '--', style)
    later = snapshot('HEAD')
    assert scope['style_keys'](tmp_path, 'HEAD', later, 'env', traced, change=earlier) == {a: previous[a]}
    assert not scope['style_keys'](tmp_path, 'HEAD', later, 'env', dict(traced, styleDeps={a: [style]}), change=earlier)
    # 局部样式与缓存规则同时变化时，旧版文件仍须证明不引用该样式。
    daily = scope['DAILY_BROWSER']
    old = scope['frontend_keys']({**snapshot('HEAD^^'), daily: 'v1'}, traced, 'env', legacy=True)[0]
    assert scope['style_keys'](tmp_path, 'HEAD', {**fresh, daily: 'v1'}, 'env', traced, legacy=True, change=earlier) == {a: old[a]}

    boot = 'frontend/public/boot-recovery.js'
    (tmp_path / boot).parent.mkdir(parents=True, exist_ok=True)
    def boot_snapshot():
        return {**tree, boot: git('ls-tree', 'HEAD', '--', boot).split('\t')[0]}
    for value in ('one', 'two'):
        (tmp_path / boot).write_text(value)
        git('add', '--', boot)
        git('commit', '-qm', value)
        if value == 'one':
            prior_boot = scope['frontend_keys'](boot_snapshot(), graph, 'env')[0]
    current_boot = boot_snapshot()
    def restore(inputs, imports):
        return scope['boot_keys'](tmp_path, 'HEAD', inputs, 'env', dict(graph, imports=imports))
    assert restore(current_boot, deps) == {a: prior_boot[a]}
    assert restore({**current_boot, source: 'other'}, deps)[a] != prior_boot[a]
    assert not restore(current_boot, {a: [a, boot]})
    assert not restore(current_boot, {})
    # 交接时原凭据已移入历史。只恢复旧输入精确命中、没有直接读盘的文件。
    archived = tmp_path / 'boot-history.json'
    module = cache_module()
    scope['save'](module, archived, prior_boot)
    scope['consume'](archived, {a: 'intermediate', b: 'intermediate'}, module=module)
    latest = scope['frontend_keys'](current_boot, graph, 'env')[0]
    assert scope['consume'](archived, latest, module=module,
                            unaffected=lambda: [restore(current_boot, deps)]) == {a: latest[a]}

    def keys(**updates):
        return scope['frontend_keys']({**tree, **updates}, graph, 'env')[0]
    before = keys()
    changed = keys(**{source: '5'})
    assert before[a] != changed[a] and before[b] == changed[b]
    assert all(keys(setup='6')[p] != before[p] for p in deps)
    # 业务测试与读盘守卫分开核验，工具新增、删除不改变业务文件的公共键。
    for path in ('docs/testing/测试规范.md', 'docs/发布流程.md', 'tests/config/case_priority_reviews.csv', 'scripts/ops/local_release.py',
                 'tests/backend/unit/system/release/test_release_local_contract.py',
                 'frontend/scripts/testing/shared-ui-impact.mjs', 'frontend/scripts/testing/test-full-sharded.mjs'):
        revised = keys(**{path: 'new'})
        assert revised[a] == before[a] and revised[b] != before[b]
    for path in ('package-lock.json', 'tests/config/setup.ts', 'frontend/vitest.config.ts'):
        assert all(keys(**{path: 'new'})[test] != before[test] for test in deps)
    with pytest.raises(KeyError):
        scope['frontend_keys'](tree, dict(local=[a, b], deps=deps), 'env')
    receipt = tmp_path / 'receipt.json'
    _, inputs = scope['frontend_keys'](tree, graph, 'env')
    scope['save'](cache_module(), receipt, before, inputs)
    revised, current = scope['frontend_keys']({**tree, 'docs/testing/测试规范.md': 'v2'}, graph, 'env')
    assert scope['consume'](receipt, revised, current) == {a: before[a]}
    output = capsys.readouterr().out
    assert '工具或文档' in output and '范围内有记录 2，复用 1，失效 1' in output
    browser = tmp_path / 'browser.json'
    scope['save'](cache_module(), browser, {a: 'old'}, {a: ['same', 'before']})
    assert not scope['consume'](browser, {a: 'new'}, {a: ['same', 'after']}, browser=True)
    assert '业务依赖' in capsys.readouterr().out
    scope['save'](cache_module(), receipt, before)
    assert scope['consume'](receipt, changed) == {b: before[b]}
    assert not scope['consume'](receipt, before)
    scope['save'](cache_module(), receipt, before, inputs)
    assert scope['consume'](receipt, {a: before[a]}, module=cache_module()) == {a: before[a]}
    scope['save'](cache_module(), receipt, {a: before[a]})
    assert scope['consume'](receipt, before) == before
    receipt.write_text(json.dumps({'passed': before, 'digest': 'invalid'}))
    assert not scope['consume'](receipt, before)


def test_web_reviewed_browser_history_requires_unchanged_function_contract(tmp_path, monkeypatch):
    """只允许已登记函数体的旧凭据，其他函数和模块配置继续绑定当前版本。"""
    import runpy
    import subprocess

    release = _repo.REPO_ROOT / 'scripts/ops'
    web = runpy.run_path(str(release / 'release/web_evidence.py'))
    selector = tmp_path / 'scripts/ops/e2e_test_scope.py'
    selector.parent.mkdir(parents=True)
    selector.write_bytes((release / 'e2e_test_scope.py').read_bytes())
    source = 'backend/app/business/shared/form_config/section_labels.py'
    file = tmp_path / source
    file.parent.mkdir(parents=True)

    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()

    git('init', '-q')
    old = 'def rename_form_section():\n    return 1\n\ndef get_section_labels():\n    return 1\n'

    def commit(body):
        file.write_text(body)
        git('add', '--', source)
        git('commit', '-qm', 'fixture')
        meta = git('ls-tree', 'HEAD', '--', source).split('\t', 1)[0]
        return {source: meta}

    previous = commit(old)
    current = commit(old.replace('return 1', 'return 2', 1))
    cases = {
        'smoke': (('system/smoke.spec.ts', 1), {}),
        'import': (('settings/order-import.spec.ts', 1), {}),
    }
    history = web['reviewed_browser_keys']
    monkeypatch.setitem(history.__globals__, 'browser_keys',
                        lambda root, tree, identity, expected, **kw: dict.fromkeys(expected, tree[source]))
    assert list(history(tmp_path, 'HEAD', current, [], cases)) == [{'smoke': previous[source]}]
    expanded = commit(old.replace('return 1', 'return 3'))
    assert list(history(tmp_path, 'HEAD', expanded, [], cases)) == []


def test_web_runtime_cache_excludes_verified_types_and_development_audit(tmp_path):
    """Type-only API declarations and the click audit cannot invalidate runtime suites."""
    import runpy
    import subprocess

    web = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/web_evidence.py'))
    (tmp_path / 'frontend/scripts/testing').mkdir(parents=True)
    (tmp_path / 'scripts/ops').mkdir(parents=True)
    (tmp_path / 'node_modules').symlink_to(_repo.REPO_ROOT / 'node_modules', target_is_directory=True)
    for source in ('frontend/scripts/testing/performance-type-impact.mjs', 'scripts/ops/e2e_test_scope.py'):
        (tmp_path / source).write_bytes((_repo.REPO_ROOT / source).read_bytes())
    for spec in ('tests/e2e/system/smoke.spec.ts', 'tests/e2e/settings/order-import.spec.ts',
                 'tests/e2e/finance/transfer-and-installment.spec.ts',
                 'tests/e2e/settings/auth/auth-login.spec.ts', 'tests/e2e/settings/auth/role-switch.spec.ts',
                 'tests/e2e/cross/business-write.spec.ts', 'tests/e2e/cross/orders-lifecycle.spec.ts',
                 'tests/e2e/cross/finance-write-ui.spec.ts'):
        (tmp_path / spec).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / spec).write_text('test("case", () => {});')
    subprocess.run(['git', 'init', '-q'], cwd=tmp_path, check=True)
    def blob(text):
        return '100644 blob ' + subprocess.check_output(
            ['git', 'hash-object', '-w', '--stdin'], cwd=tmp_path, input=text,
            text=True).strip()
    original = blob('export interface NotificationItem { id: number }')
    updated = blob('export interface NotificationItem { id: number; hide_after_read?: boolean }')
    runtime = blob('export const NotificationItem = 1')
    path, gate = web['TYPE_ONLY_API'], web['PERFORMANCE_GATE']
    a = 'tests/frontend/a.test.ts'
    c = 'tests/frontend/unit/system/performance-startup.test.ts'
    graph = dict(local=[a, c], deps={a: [a], c: [c]}, imports={a: [a]},
                 externalTests=[c], _root=str(tmp_path))
    base = {a: 'test', c: 'test', path: original, gate: 'old'}
    def front(**changes):
        return web['frontend_keys']({**base, **changes}, graph, 'same')[0]
    assert front()[a] == front(**{path: updated})[a] == front(**{gate: 'new'})[a]
    assert front()[c] != front(**{gate: 'new'})[c]
    assert front()[a] != front(**{path: runtime})[a]
    assert front()[a] != web['frontend_keys'](base, graph, 'same', legacy_common=True)[0][a]
    unknown_reader = 'tests/frontend/unit/system/unknown-reader.test.ts'
    unknown_graph = {**graph, 'local': [a, c, unknown_reader],
                     'deps': {**graph['deps'], unknown_reader: [unknown_reader]},
                     'externalTests': [c, unknown_reader]}
    unknown_tree = {**base, unknown_reader: 'test'}
    unknown_key = lambda gate_value: web['frontend_keys'](
        {**unknown_tree, gate: gate_value}, unknown_graph, 'same')[0][unknown_reader]
    assert unknown_key('old') != unknown_key('new')
    migration = 'backend/alembic/env.py'
    before, after = (web['frontend_keys']({**unknown_tree, migration: rev}, unknown_graph, 'same')[0]
                     for rev in ('old', 'new'))
    assert before[a] == after[a]
    assert before[unknown_reader] != after[unknown_reader]
    for tool in ('backend/alembic/squashed_versions/0025.py', 'backend/scripts/maintenance/fix.py',
                 'frontend/scripts/testing/performance/observe.mjs', 'scripts/ops/check_operating_rollups.sql'):
        before, after = (web['frontend_keys']({**unknown_tree, tool: rev}, unknown_graph, 'same')[0]
                         for rev in ('old', 'new'))
        assert before[a] == after[a] and before[unknown_reader] != after[unknown_reader]
        if tool.startswith('frontend/'):
            assert before[c] != after[c]
    assert front(**{'unclassified.config': 'new'})[a] != front()[a]


    specs = ('tests/e2e/system/smoke.spec.ts', 'tests/e2e/settings/order-import.spec.ts')
    rows = {('chromium', spec): ((spec.removeprefix('tests/e2e/'), 1, 1, 'case'), {}) for spec in specs}
    parts = {spec: {'common': 'hooks', 'lines': {'1': 'case'}} for spec in specs}
    all_specs = runpy.run_path(str(tmp_path / 'scripts/ops/e2e_test_scope.py'))['CORE_SPECS']
    tests = {**base, **dict.fromkeys(all_specs, 'spec'),
             'frontend/src/shared/api/notifications.api.ts': 'old',
             'backend/app/shared/notification_rules.py': 'old'}
    def browser(**changes):
        return web['browser_keys'](tmp_path, {**tests, **changes}, 'same', rows, parts=parts)
    old = browser()
    assert old == browser(**{path: updated}) == browser(**{gate: 'new'})
    support = 'tests/e2e/support/read-gate.ts'
    (tmp_path / support).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / support).write_text("export const script = 'performance_gate.py'")
    with_reader = {**tests, support: 'support'}
    assert web['browser_keys'](tmp_path, with_reader, 'same', rows, parts=parts) != web['browser_keys'](
        tmp_path, {**with_reader, gate: 'new'}, 'same', rows, parts=parts)
    (tmp_path / support).unlink()
    for source in ('frontend/src/shared/api/notifications.api.ts',
                   'backend/app/shared/notification_rules.py'):
        changed = browser(**{source: 'new'})
        assert changed[web['digest'](('chromium', specs[0]))] != old[web['digest'](('chromium', specs[0]))]
        assert changed[web['digest'](('chromium', specs[1]))] == old[web['digest'](('chromium', specs[1]))]
    assert browser(**{path: runtime}) != old

    # 旧版把这些输入放在全局键里。只迁移新映射确认未受影响的旧通过记录。
    for name, content in tests.items():
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text('export interface NotificationItem { id: number }' if name == path else content)
    (tmp_path / gate).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / gate).write_text('old')
    def git(*args):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=tmp_path, text=True).strip()
    git('add', '--', *tests, 'scripts/ops/e2e_test_scope.py', gate,
        'frontend/scripts/testing/performance-type-impact.mjs')
    git('commit', '-qm', 'old inputs')
    parent = git('rev-parse', 'HEAD')
    (tmp_path / path).write_text('export interface NotificationItem { id: number; hide_after_read?: boolean }')
    (tmp_path / gate).write_text('new')
    for name in ('frontend/src/shared/api/notifications.api.ts',
                 'backend/app/shared/notification_rules.py'):
        (tmp_path / name).write_text('new')
    git('add', '--', path, gate, 'frontend/src/shared/api/notifications.api.ts',
        'backend/app/shared/notification_rules.py')
    git('commit', '-qm', 'new inputs')
    def tree(ref):
        listing = subprocess.check_output(['git', 'ls-tree', '-rz', ref], cwd=tmp_path).decode()
        return {name: meta for row in listing.split('\0') if row
                for meta, name in [row.split('\t', 1)]}
    prior, candidate = tree(parent), tree('HEAD')
    current = web['browser_keys'](tmp_path, candidate, 'same', rows, parts=parts)
    migrated = list(web['previous_notification_keys'](tmp_path, git('rev-parse', 'HEAD'),
                                                      candidate, 'same', rows, parts, current))
    assert len(migrated) == 1
    assert set(migrated[0]) == {web['digest'](('chromium', specs[1]))}
    old_keys = web['browser_keys'](tmp_path, prior, 'same', rows, parts=parts,
                                   legacy_common=True, legacy_selection=True)
    assert migrated[0][web['digest'](('chromium', specs[1]))] == old_keys[web['digest'](('chromium', specs[1]))]
    unknown = tmp_path / 'frontend/src/finance/unknown.ts'
    unknown.parent.mkdir(parents=True, exist_ok=True)
    unknown.write_text('import { notificationsApi } from "../shared/api/notifications.api";')
    scope = runpy.run_path(str(tmp_path / 'scripts/ops/e2e_test_scope.py'))['select']
    assert scope(['frontend/src/shared/api/notifications.api.ts'], False) == ('all', [])
    unknown.unlink()
    unknown = tmp_path / 'backend/app/settings/unknown.py'
    unknown.parent.mkdir(parents=True, exist_ok=True)
    unknown.write_text('from app.shared.notification_rules import accepts')
    scope = runpy.run_path(str(tmp_path / 'scripts/ops/e2e_test_scope.py'))['select']
    assert scope(['backend/app/shared/notification_rules.py'], False) == ('all', [])


def test_web_warm_browser_retries_only_failed_and_rejects_incomplete(tmp_path):
    import runpy
    import subprocess
    from pathlib import Path

    folder = _repo.REPO_ROOT / 'scripts/ops/release'
    web = runpy.run_path(str(folder / 'web_evidence.py'))
    evidence = runpy.run_path(str(folder / 'browser_evidence.py'))
    receipt = tmp_path / 'receipt.json'
    module = cache_module()

    def report(statuses):
        specs = []
        for name, status in statuses.items():
            test = dict(projectName='chromium', expectedStatus='passed', status='expected' if status == 'passed'
                        else 'unexpected', results=[dict(status=status)])
            specs.append(dict(file='a.spec.ts', id=name, title=name, line=1, column=2, tests=[test]))
        return dict(suites=[dict(specs=specs)])

    expected = evidence['cases'](report({'first': 'passed', 'second': 'failed'}))
    keys = {web['digest'](k): k[1] for k in expected}
    calls = []

    def collect(filters, output, env):
        lines = Path(filters[0].split('=', 1)[1]).read_text()
        assert 'second' in lines and 'first' not in lines
        return {k: row for k, row in expected.items() if k[1] == 'second'}

    def runner(cwd, args, env):
        calls.append(args)
        output = Path(env['PLAYWRIGHT_JSON_OUTPUT_FILE'])
        if len(calls) == 1:
            output.write_text(json.dumps(report({'first': 'passed', 'second': 'failed'})))
            raise subprocess.CalledProcessError(1, args)
        output.write_text(json.dumps(report({'second': 'passed'}) if len(calls) == 2 else report({'first': 'passed'})))
        return []

    evidence['collect'] = collect
    def execute(hits):
        return web['run_cases'](module, receipt, keys, hits, expected, evidence, tmp_path,
                                tmp_path, ['npm', 'run', 'test:e2e', '--', '--grep', '@core'], {}, runner, lambda: None)

    with pytest.raises(subprocess.CalledProcessError):
        execute({})
    hits = web['consume'](receipt, keys)
    assert list(hits.values()) == ['first']
    assert execute(hits) == []
    assert web['consume'](receipt, keys) == keys
    with pytest.raises(subprocess.CalledProcessError):
        execute({})


def test_private_ocr_warmup_is_readonly_and_tracks_only_selected_inputs(tmp_path, monkeypatch):
    """凭证预热仅挂载两张只读样本，样本、期望、识别代码变化须重验，跳过不得缓存。"""
    from pathlib import Path
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    monkeypatch.setattr(warm, 'ROOT', tmp_path / 'candidate')
    source = tmp_path / 'private'
    source.mkdir()
    cases = [{'file': f'{i}.png', 'expected': str(i), 'manual_only': i == 2} for i in range(3)]
    for case in cases:
        (source / case['file']).write_bytes(case['file'].encode())
    manifest = source / 'cases.json'
    manifest.write_text(json.dumps(cases))
    code = warm.ROOT / 'backend/app/settings/attachments/ocr.py'
    code.parent.mkdir(parents=True)
    code.write_text('first')
    mount = warm.ROOT / warm.OCR_TEST.parent / 'ocr_samples'
    mount.parent.mkdir(parents=True)
    (warm.ROOT / warm.OCR_TEST).touch()
    calls = []
    def run(args, **kwargs):
        assert mount.is_symlink() and mount.stat().st_mode & 0o777 == 0o500
        rows = json.loads((mount / 'cases.json').read_text())
        assert len(rows) == 2 and [row['manual_only'] for row in rows] == [False, True]
        assert sorted(p.read_bytes() for p in mount.glob('*.png')) == sorted([(source / '0.png').read_bytes(), b'2.png'])
        assert all(p.stat().st_mode & 0o777 == 0o400 for p in mount.iterdir())
        calls.append(1)
        report = Path(next(arg.split('=', 1)[1] for arg in args if arg.startswith('--junitxml=')))
        skipped = int(len(calls) == 4)
        report.write_text(f'<testsuites><testsuite tests="1" errors="0" failures="0" skipped="{skipped}">'
                          '<testcase name="test_local_payment_photos"/></testsuite></testsuites>')
    monkeypatch.setattr(warm, 'run_ocr_test', run)
    tool = tmp_path / 'tesseract'
    tool.write_bytes(b'tool')
    monkeypatch.setattr(warm.shutil, 'which', lambda name: str(tool) if name == 'tesseract' else None)
    assert warm.check_ocr(source)
    assert not mount.exists() and not mount.is_symlink()
    (source / '1.png').write_bytes(b'other')
    assert warm.check_ocr(source) and len(calls) == 1
    cases[0]['expected'] = '99'
    manifest.write_text(json.dumps(cases))
    assert warm.check_ocr(source) and len(calls) == 2
    code.write_text('second')
    assert warm.check_ocr(source) and len(calls) == 3
    (source / '0.png').write_bytes(b'changed')
    with pytest.raises(ValueError):
        warm.check_ocr(source)
    assert not mount.is_symlink()
    assert warm.check_ocr(source) and len(calls) == 5
    (source / '0.png').unlink()
    (source / '0.png').symlink_to(tool)
    with pytest.raises(ValueError):
        warm.check_ocr(source)
    assert not mount.is_symlink()


def test_web_incremental_preserves_unaffected_files_and_cases(tmp_path, monkeypatch):
    """跨提交按文件、浏览器用例复用，后继提交等待在途测试，失效或未通过的结果不得复用。"""
    import runpy
    import subprocess
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm
    web = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/release/web_evidence.py'))
    first, second = 'tests/frontend/a.test.ts', 'tests/frontend/b.test.ts'
    tree = {first: 'a', second: 'b', 'frontend/src/business/orders/a.ts': 'x'}
    graph = dict(local=list(tree), deps={first: [first, 'frontend/src/business/orders/a.ts'], second: [second]},
                 externalTests=[second])
    keys = web['frontend_keys']
    original = keys(tree, graph, 'env')[0]
    assert keys({**tree, web['DAILY_BROWSER']: 'new'}, graph, 'env')[0][first] == original[first]
    from types import SimpleNamespace
    calendar_graph = dict(graph, imports=graph['deps'], externalTests=[], calendarFree=[first])
    identity = ['web-v2', 'vitest', 'today', 'v1']
    prior = ['web-v2', 'vitest', 'yesterday', 'v1']
    receipt = tmp_path / (web['digest'](identity) + '.json')
    prior_file = tmp_path / (web['digest'](prior) + '.json')
    now = keys(tree, calendar_graph, identity)[0]
    web['save'](cache_module(), prior_file, keys(tree, calendar_graph, prior)[0])
    candidate = SimpleNamespace(root=tmp_path, context={'commit': 'HEAD'}, backend_calendar={'previous': ['yesterday']})
    def restored():
        return web['previous_web_hits'](candidate, receipt, now, tree, identity, calendar_graph, None, None)
    assert restored() == {first: now[first]}
    # 公共初始化继续绑定，普通夹具及工具只改变实际调用方；动态读盘保持保守。
    fixture = 'tests/fixtures/shared/helper.ts'
    tool = 'frontend/scripts/testing/typecheck.mjs'
    owner = web['SCOPED_CHECKS'][tool]
    reader = 'tests/frontend/read.test.ts'
    scoped = {**tree, fixture: 'a', tool: 'old', owner: 'owner', reader: 'reader'}
    deps = {**graph['deps'], owner: [owner], reader: [reader]}
    traced = dict(graph, local=[*tree, owner, reader], imports=deps, deps=deps, externalTests=[reader], fixtures=[fixture],
                  fixtureDeps={first: [fixture], second: [], owner: []})
    base = keys(scoped, traced, identity)[0]
    def changed_files(path):
        updated = keys({**scoped, path: 'updated'}, traced, identity)[0]
        return {p for p in base if base[p] != updated[p]}
    assert changed_files(fixture) == {first, reader}
    assert changed_files(tool) == {owner, reader}
    assert changed_files('tests/config/setup.ts') == set(base)
    # 旧公共键只按真实父树还原，访问新增夹具的用例必须重跑。
    with monkeypatch.context() as patch:
        patch.setattr(subprocess, 'check_output', lambda args, **kw: 'abc\n' if args[1] == 'log' else '')
        blobs = {**scoped, fixture: '100644 blob abc', tool: '100644 blob def'}
        legacy = list(web['legacy_frontend_scopes'](tmp_path, 'HEAD', blobs, traced, identity))
        assert set(legacy[-1]) == {second}
    # 真正的 TypeScript 导入图，公共初始化、间接夹具与业务日期分别检查。
    graph_root = tmp_path / 'fixture-project'
    for path, text in {
        'frontend/tsconfig.json': '{"include":["../tests"]}',
        first: 'import "../fixtures/helper";',
        second: 'export const value = true;',
        'tests/fixtures/helper.ts': 'import "./shared/helper";',
        fixture: 'export const day = new Date();',
        'tests/config/setup.ts': 'import "../fixtures/boot";',
        'tests/fixtures/boot.ts': 'export const boot = true;',
    }.items():
        file = graph_root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)
    graph_result = json.loads(subprocess.check_output(
        ['node', str(_repo.REPO_ROOT / web['GRAPH_TOOL']), str(graph_root), '--warm-dependencies'],
        input=json.dumps([first, second]), text=True, timeout=30))
    assert fixture in graph_result['fixtureDeps'][first]
    assert not graph_result['fixtureDeps'][second]
    assert 'tests/fixtures/boot.ts' not in graph_result['fixtures']
    assert graph_result['calendarFree'] == [second]
    web['save'](cache_module(), receipt, {second: now[second]})
    assert not restored()  # 当日已执行不能用昨日结果覆盖撤回记录。
    receipt.unlink()
    candidate.backend_calendar['previous'] = ['other-env']
    assert not restored()
    candidate.backend_calendar['previous'] = ['yesterday']
    prior_file.write_text('{}')
    assert not restored()
    label = 'export const AUDIT_ACTION_LABEL: Record<string, string> = {\n  A: "甲",\n};'
    assert web['added_audit_labels'](label, label.replace('\n};', '\n  B: "乙",\n};'))
    assert not web['added_audit_labels'](label, label.replace('甲', '甲变更'))
    assert not web['added_audit_labels'](label, label + 'export const other = 1;')

    # 同一规格按回调区分业务日和唯一标记，公共时钟、动态导入均不能抵扣。
    spec = 'tests/e2e/calendar.spec.ts'
    source = tmp_path / spec
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_text('test("stable", () => "ok");\ntest("daily", () => new Date());\n')
    def clock_lines():
        return json.loads(subprocess.check_output(
            ['node', str(_repo.REPO_ROOT / web['GRAPH_TOOL']), str(tmp_path), '--warm-case-calendar'],
            input=json.dumps([spec]), text=True, timeout=30))
    assert clock_lines() == {spec: [2]}
    source.write_text('import "./dates";\ntest("stable", () => "ok");')
    (source.parent / 'dates.ts').write_text('export const current = new Date();')
    assert clock_lines() == {}
    source.write_text('test("dynamic", () => import("./dates"));')
    assert clock_lines() == {}

    hook = 'frontend/src/shared/hooks/useImagePreview.ts'
    traced = dict(graph, preview=[hook], previewDeps={first: []})
    def preview_keys(value, mapping):
        return keys({**tree, hook: value}, mapping, 'env')[0]
    assert preview_keys('old', traced)[first] == preview_keys('new', traced)[first]
    css = 'frontend/src/workbench/artwork/ArtworkPage.css'
    style_graph = dict(graph, styles=[css], styleDeps={first: []})
    old_css, new_css = [keys({**tree, css: v}, style_graph, 'env')[0] for v in ('old', 'new')]
    assert old_css[first] == new_css[first] and old_css[second] != new_css[second]
    assert keys({**tree, css: 'new'}, dict(style_graph, styleDeps={first: [css]}), 'env')[0][first] != old_css[first]
    assert preview_keys('old', traced)[second] != preview_keys('new', traced)[second]
    for mapping in (graph, dict(traced, previewDeps={first: [hook]})):
        assert preview_keys('old', mapping)[first] != preview_keys('new', mapping)[first]
    changed = {**tree, 'tests/e2e/a.spec.ts': 'new', 'tests/backend/integration/a.py': 'new',
               'tests/config/case_priority.py': 'new', 'docs/README.md': 'new'}
    revised = keys(changed, graph, 'env')[0]
    assert revised[first] == original[first] and revised[second] != original[second]
    extra = 'tests/frontend/new.test.ts'
    def inventory(*files):
        source = dict.fromkeys(files, 'same')
        deps = {path: [path] for path in files}
        return keys(source, dict(local=list(files), deps=deps, externalTests=[]), 'env')[0]
    initial = inventory(first, second)
    expanded = inventory(first, second, extra)
    assert initial.items() < expanded.items()
    assert inventory(second).items() < initial.items()
    # 总数不变也要识别改名，不能用上次通过的数量替代当前路径。
    renamed = inventory(first, extra)
    assert initial.items() & renamed.items() == {(first, initial[first])}
    assert keys(tree, graph, 'other-env')[0][first] != original[first]
    # 配置测试用临时目录，目录契约只查后端目录存在性，UI 守卫实际读枚举和规范。
    system = 'tests/frontend/unit/system/'
    guards = system + 'ui-guards.test.ts'
    manifest = system + 'manifest-parity.test.ts'
    workflow = system + 'release-workflow.test.ts'
    readers = [guards, manifest, workflow, 'tests/frontend/unit/settings/version_history/versionHistory.test.ts']
    graph_readers = dict(local=readers, deps={p: [p] for p in readers}, externalTests=readers)
    folder = 'tests/backend/integration/finance/'
    def reader_keys(**extra):
        return keys({**dict.fromkeys(readers, 'v'), **extra}, graph_readers, 'env')[0]
    base = reader_keys(**{folder + 'old.py': 'old'})
    assert reader_keys(**{folder + 'new.py': 'new', 'docs/README.md': 'new',
                          'scripts/ops/release_warmup.py': 'new'}) == base
    assert reader_keys()[manifest] != base[manifest]
    for path in ('backend/app/domain/enums.py', 'docs/UI设计规范.md'):
        change = reader_keys(**{path: 'new'})
        assert change[guards] != reader_keys()[guards] and change[workflow] == reader_keys()[workflow]
    assert reader_keys(**{'.github/workflows/main-ci-cd.yml': 'new'})[workflow] != reader_keys()[workflow]
    # Python 选测入口只影响实际调用它的前端规则专项。
    selector, cache_script = web['SELECTOR'], web['WEB_CACHE']
    rule = system + 'test-changed.test.ts'
    tools = dict(local=[first, rule], deps={first: [first], rule: [rule]}, externalTests=[rule])
    runner, reporter, changed = ['frontend/scripts/testing/' + name + '.mjs'
                                 for name in ('test-full-sharded', 'warm-reporter', 'test-changed')]
    prior = {first: 'v1', rule: 'v1', selector: 'old', cache_script: 'old'}
    current = {**prior, selector: 'new', cache_script: 'new'}
    schedule = system + 'test-full-sharded-scheduling.test.ts'
    isolated = dict(local=[first, rule, schedule, second], deps={p: [p] for p in (first, rule, schedule, second)},
                    externalTests=[rule, schedule, second])
    fixture = {**current, schedule: 's', second: 'b', runner: 'r', reporter: 'p', changed: 'c'}
    original_keys = keys(fixture, isolated, 'env')[0]
    for script, affected in ((runner, schedule), (reporter, schedule), (changed, rule)):
        edited = keys({**fixture, script: 'edited'}, isolated, 'env')[0]
        assert {p for p in edited if edited[p] != original_keys[p]} == {affected, second}
    stable = keys(current, tools, 'env')[0]
    assert {p for p, key in keys(prior, tools, 'env')[0].items() if stable[p] != key} == {rule}
    spec = 'tests/e2e/system/smoke.spec.ts'
    cases = {('chromium', name): (('system/smoke.spec.ts', line, 1, name), {})
             for line, name in enumerate(('one', 'two'), 1)}
    parts = {spec: dict(common='hooks', lines={'1': ['one'], '2': ['two']})}
    def browser(files):
        with monkeypatch.context() as mock:
            mock.setattr(subprocess, 'check_output', lambda *a, **kw: json.dumps(parts))
            return web['browser_keys'](_repo.REPO_ROOT, files, 'env', cases)
    assert browser({**prior, spec: 'v1'}) == browser({**current, spec: 'v1'})
    for path in ('scripts/ops/test-e2e-parallel.py', 'frontend/playwright.config.ts', 'backend/app/core/security.py'):
        assert browser({**current, spec: 'v1', path: 'changed'}) != browser({**prior, spec: 'v1'})
    for path in (runner, reporter, changed, web['DAILY_BROWSER'], web['GRAPH_TOOL']):
        assert browser({spec: 'v1', path: 'new'}) == browser({spec: 'v1', path: 'old'})
    login = 'tests/e2e/settings/auth/auth-login.spec.ts'
    image = 'frontend/src/customers/wechat/media/WechatMedia.tsx'
    def preview_browser(value):
        rows = {('chromium', p): ((p.removeprefix('tests/e2e/'), 1, 1, p), {}) for p in (login, spec)}
        return web['browser_keys'](_repo.REPO_ROOT, {login: 'login', spec: 'smoke', image: value},
                                   'env', rows, parts={})
    old_image, new_image = preview_browser('old'), preview_browser('new')
    assert {key for key in old_image if old_image[key] != new_image[key]} == {web['digest'](('chromium', spec))}
    image = 'frontend/src/settings/ai_training/TrainingLearningLibrary.tsx'
    def training_keys(value):
        order_import = 'tests/e2e/settings/order-import.spec.ts'
        rows = {('chromium', p): ((p.removeprefix('tests/e2e/'), 1, 1, p), {}) for p in (login, spec, order_import)}
        return web['browser_keys'](_repo.REPO_ROOT, {login: 'login', spec: 'smoke', order_import: 'import', image: value},
                                   'env', rows, parts={})
    assert len(training_keys('old').items() & training_keys('new').items()) == 1
    before = browser({spec: 'v1'})
    def case_inventory(names):
        chosen = {('chromium', name): (('system/smoke.spec.ts', line, 1, name), {})
                  for line, name in enumerate(names, 1)}
        return web['browser_keys'](_repo.REPO_ROOT, {spec: 'v1'}, 'env', chosen, parts=parts)
    assert before.items() < case_inventory(['one', 'two', 'added']).items()
    assert case_inventory(['one']).items() < before.items()
    assert before.items() & case_inventory(['one', 'renamed']).items() == case_inventory(['one']).items()
    after = browser({spec: 'v1', first: 'new', 'tests/backend/integration/a.py': 'x', 'docs/README.md': 'x'})
    assert after == before
    parts[spec]['lines']['2'] = ['changed']
    revised = browser({spec: 'v2'})
    assert sum(before[k] == revised[k] for k in before) == 1
    parts[spec]['common'] = 'different hooks'
    assert all(before[k] != v for k, v in browser({spec: 'v3'}).items())
    monkeypatch.setenv('HEIJIN_WARM_PARALLEL', '1')
    state = warm.WarmProgress(tmp_path, 'a'*40, {'mode': 'full'})
    warm.CACHE.atomic_json(tmp_path / 'pending.json', {'commit': 'b'*40})
    monkeypatch.setattr(warm, 'queued_descendant', lambda *args: True)
    assert state('前端类型检查', {}, ['前端全量', '浏览器 E2E', '前端生产构建'])
    assert state('前端全量', {}, ['浏览器 E2E', '前端生产构建'])
    assert state('浏览器 E2E', {}, ['前端生产构建'])
    # 只认当前环境的逐项指纹。旧键不升级，已撤回的通过记录不得复活。
    context = {'environment': 'stable', 'version': '1.2.3'}
    identity = web['web_identity']('前端选测', context)
    assert identity == web['web_identity']('前端全量', context)
    assert identity != web['web_identity']('前端全量', dict(context, environment='changed'))
    stable, inputs = keys(tree, graph, identity)
    receipt = tmp_path / 'current.json'
    module = cache_module()
    web['save'](module, receipt, {first: 'obsolete', second: stable[second]}, inputs)
    assert web['consume'](receipt, stable, module=module) == {second: stable[second]}
    assert web['read_results'](receipt)['passed'] == {second: stable[second]}
    assert not web['consume'](receipt, {first: 'obsolete'}, module=module)
    assert web['consume'](receipt, stable, module=module) == {second: stable[second]}

    for browser in (True, False):
        ledger = tmp_path / f'history-{browser}.json'
        web['save'](module, ledger, stable, inputs)
        for rev in ('b', 'c'):
            candidate = {first: web['digest'](rev)}
            assert not web['consume'](ledger, candidate, module=module, browser=browser)
            web['save'](module, ledger, candidate)
        assert web['consume'](ledger, stable, module=module, browser=browser) == stable

    # 执行入口只传未命中路径。成功结果可直接供下一次全命中使用。
    cache = SimpleNamespace(root=tmp_path, run_dir=tmp_path)
    def run_selected(cwd, args, env):
        assert json.loads(env['HEIJIN_WEB_EXPECTED']) == [first]
        assert first in args and second not in args
        assert f'--reporter={tmp_path}/frontend/scripts/testing/warm-reporter.mjs' in args
        module.atomic_json(tmp_path / 'selected.json', [first])
        return ['ok']
    assert web['run_frontend'](cache, module, receipt, stable, {second: stable[second]}, inputs, tmp_path,
                               False, tmp_path, ['npm', 'run', 'test:unit', '--', first, second], {},
                               run_selected, lambda: None) == ['ok']
    assert web['consume'](receipt, stable, module=module) == stable

    def unexpected(cwd, args, env):
        module.atomic_json(tmp_path / 'selected.json', [extra])
    with pytest.raises(ValueError, match='计划外'):
        web['run_frontend'](cache, module, receipt, stable, {second: stable[second]}, inputs, tmp_path,
                            False, tmp_path, ['npm', 'run', 'test:unit', '--', first], {}, unexpected, lambda: None)


def test_worker_reads_latest_deployed_baseline_and_checks_version_only_fork(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm

    shared = tmp_path / 'production.json'
    monkeypatch.setattr(warm, 'STATE', tmp_path)
    monkeypatch.setattr(warm.release, 'warm_baseline_file', lambda: shared)
    module = cache_module()
    groups = {}
    profile = 'CODEX_PERMISSION_PROFILE'
    launch = {profile: ':danger-full-access', 'APP_MODE': 'a'}
    assert module.execution_environment(launch) == {'APP_MODE': 'a'}
    assert profile in launch
    for value in ('restricted', 'unknown', 'workspace:danger-full-access'):
        constrained = {**launch, profile: value}
        assert module.execution_environment(constrained) == constrained
    first_digest = module.environment_digests(
        tmp_path, {'HEIJIN_RELEASE_GATE_CACHE_DIR': '/tmp/a', 'APP_MODE': 'a'}, diagnostics=groups)[0]
    assert module.environment_digest(
        tmp_path, {'HEIJIN_RELEASE_GATE_CACHE_DIR': '/tmp/b', 'APP_MODE': 'a'}) == first_digest
    assert module.environment_digest(tmp_path, {'APP_MODE': 'b'}) != first_digest
    assert '环境变量 APP_MODE' in groups
    assert '环境变量 HEIJIN_RELEASE_GATE_CACHE_DIR' not in groups
    scratch = dict(launch, D=str(tmp_path), HEIJIN_SCRATCH_INDEX='temporary', CODEX_SCRATCH_DIR='other')
    assert module.execution_environment(scratch) == {'APP_MODE': 'a'}
    assert scratch['D'] == str(tmp_path)
    calendar, baseline = {}, {}
    assert module.environment_digests(tmp_path, scratch, backend_calendar=calendar,
                                      diagnostics=groups)[0] == first_digest
    module.environment_digests(tmp_path, launch, backend_calendar=baseline)
    assert calendar == baseline and '环境变量 D' not in groups
    for name in ('TMPDIR', 'TZ', 'TESSDATA_PREFIX', 'NODE_OPTIONS', 'PYTEST_ADDOPTS', 'UNKNOWN_SETTING'):
        assert module.environment_digest(tmp_path, {**scratch, name: 'changed'}) != first_digest

    first, deployed, candidate = 'a' * 40, 'b' * 40, 'c' * 40
    (tmp_path / 'base').write_text(first)
    assert warm.active_baseline() == first
    warm.release.save_warm_baseline(deployed)
    assert warm.active_baseline() == deployed

    def git(*args):
        if args == ('merge-base', deployed, candidate):
            return first
        assert args == ('show', deployed + ':VERSION')
        return '1.8.0'

    monkeypatch.setattr(warm.release, 'git', git)
    monkeypatch.setattr(warm.CACHE, 'version_parent', lambda *args: (first, '1.7.21'))
    assert warm.comparison_baseline(deployed, candidate) == first
    monkeypatch.setattr(warm.CACHE, 'version_parent', lambda *args: None)
    with pytest.raises(ValueError, match='遗漏线上业务提交'):
        warm.comparison_baseline(deployed, candidate)

    # 线上只升版时允许合并记录后再升版，合并夹带业务代码或改写版本记录均拒绝。
    merge, release = 'd' * 40, 'e' * 40
    parents = {merge: f'{candidate} {deployed}', candidate: first}
    versions = {release: '1.8.1', merge: '1.8.0', deployed: '1.8.0', candidate: '1.7.21'}
    changes = ['VERSION', 'docs/版本管理.md']
    record_diff = ''

    def history(*args):
        if args[0] == 'diff':
            return record_diff
        if args[0] == 'merge-base':
            return first
        if args[1] == '-s':
            return parents[args[-1]]
        return versions[args[1].split(':')[0]]

    monkeypatch.setattr(warm.release, 'git', history)
    monkeypatch.setattr(warm.release, 'release_diff_paths', lambda *args: changes)
    monkeypatch.setattr(module, 'version_parent', lambda root, sha, version: {
        release: (merge, '1.8.0'), deployed: (first, '1.7.21'),
    }.get(sha))
    source = warm.release.version_warm_source
    assert source(module, deployed, merge) == (candidate, first)
    assert source(module, deployed, release) == (candidate, first)
    record_diff = 'changed'
    assert source(module, deployed, release) is None
    record_diff = ''
    changes.append('backend/app/main.py')
    assert source(module, deployed, release) is None
    module.warm_receipt(merge).parent.mkdir(parents=True, exist_ok=True)
    module.warm_receipt(merge).write_text('{}')
    assert source(module, deployed, release) == (merge, deployed)


def test_adaptive_warmup_and_daily_load(tmp_path, monkeypatch):
    """高负载预热转串行，巡检等待有上限，显式并发设置优先。"""
    import runpy
    monkeypatch.syspath_prepend(str(_repo.REPO_ROOT / 'scripts/ops'))
    import release_warmup as warm

    gate = runpy.run_path(str(_repo.REPO_ROOT / 'scripts/ops/performance_gate.py'))
    monkeypatch.setattr(warm, 'ROOT', tmp_path)
    monkeypatch.setattr(warm.os, 'cpu_count', lambda: 8)
    monkeypatch.setattr(warm.os, 'getloadavg', lambda: (6, 0, 0))
    monkeypatch.delenv('HEIJIN_WARM_PARALLEL', raising=False)
    with monkeypatch.context() as mock:
        mock.setattr(warm.sys, 'platform', 'darwin')
        mock.setattr(warm.subprocess, 'check_output', lambda *a, **kw: b'"HIDIdleTime" = 120000000000')
        assert warm.desktop_idle()
        mock.setattr(warm.subprocess, 'check_output', lambda *a, **kw: b'"HIDIdleTime" = 119999999999')
        assert not warm.desktop_idle()
        mock.setattr(warm.subprocess, 'check_output', lambda *a, **kw: b'')
        assert not warm.desktop_idle()
    monkeypatch.setattr(warm, 'desktop_idle', lambda: True)
    assert not warm.warm_parallel()
    monkeypatch.setenv('HEIJIN_WARM_PARALLEL', '1')
    assert warm.warm_parallel()
    monkeypatch.delenv('HEIJIN_WARM_PARALLEL')
    sleeps = []
    monkeypatch.setattr(gate['time'], 'sleep', sleeps.append)
    gate['wait_for_lower_load']()
    assert sum(sleeps) == 60
    loads = iter([9, 3, 3])
    monkeypatch.setattr(warm.os, 'getloadavg', lambda: (next(loads), 0, 0))
    gate['wait_for_lower_load']()
    assert sum(sleeps) == 65
    assert warm.warm_parallel()

    monkeypatch.setattr(warm.os, 'getloadavg', lambda: (1, 0, 0))
    monkeypatch.setattr(warm, 'desktop_idle', lambda: False)
    assert not warm.warm_parallel()

    # 预热只持自身的锁，不能阻塞另一项开发任务的巡检。
    from contextlib import nullcontext
    monkeypatch.setattr(warm, 'STATE', tmp_path)
    monkeypatch.setattr(warm.release, 'candidate_lock', lambda commit: nullcontext())
    def read_head(*args):
        assert not (tmp_path / 'outputs/performance/.daily.lock').exists()
        return 'newer'
    monkeypatch.setattr(warm.release, 'git', read_head)
    warm.worker('sample')


def test_performance_checkout_keeps_matching_connection_timings(monkeypatch):
    """最慢连接获取只保留同次建连与探活时间，重试累计，非请求调用不计入。"""
    from contextvars import ContextVar
    from types import SimpleNamespace

    from scripts import performance_server

    current = ContextVar("test_request", default=None)
    stats = {"checkout": 0.0}
    dialect = SimpleNamespace(connect=lambda: "ok", do_ping=lambda conn: True)
    operations = iter([lambda: dialect.do_ping(None), lambda: dialect.connect(),
                       lambda: (dialect.do_ping(None), dialect.do_ping(None), dialect.connect())])
    engine = SimpleNamespace(pool=SimpleNamespace(connect=lambda: next(operations)()), dialect=dialect)
    ticks = iter([0, 1, 5, 6, 10, 11, 12, 13, 14, 15, 18, 20])
    monkeypatch.setattr(performance_server, "perf_counter", lambda: next(ticks))
    performance_server.instrument_checkout(engine, current)
    assert engine.pool.connect()
    current.set(stats)
    assert engine.pool.connect() == "ok"
    assert stats == {"checkout": 6, "checkout_spans": {"open": 4, "ping": 0}}
    assert engine.pool.connect() == (True, True, "ok")
    assert stats == {"checkout": 10, "checkout_spans": {"open": 3, "ping": 2}}
    assert dialect.connect() == "ok"
    assert stats["checkout_spans"]["open"] == 3
