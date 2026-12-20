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


def evidence(root, cache, title='后端选测', status='通过'):
    run = root / 'outputs/local-release/reports/first'
    run.mkdir(parents=True, exist_ok=True)
    report, log = run / 'release-test-report.md', run / 'gate.log'
    report.write_text(f'| ERP 版本 | `1.2.3` |\n| 候选提交 | `{"a"*40}` |\n'
                      f'| 阶段缓存计划 SHA256 | `{cache.context["plan"]}` |\n| {title} | {status} |\n')
    log.write_text(f'候选版本: 1.2.3；提交: {"a"*40}\n==> {title}\n全量测试报告：{report}\n')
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
    execution = module.execution_environment(original)
    assert all(key not in execution for key in module.INVOCATION_LABELS)
    assert execution == {key: value for key, value in original.items() if key not in module.INVOCATION_LABELS}
    one = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, execution, tmp_path / 'one')
    report, log = evidence(tmp_path, one)
    assert one.record('后端选测', tmp_path, ['test'], report, log)
    changed = dict(original, CODEX_TOOL_CALL_ID='two', CODEX_THREAD_ID='thread-two', CODEX_SESSION_ID='session-two')
    two = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, module.execution_environment(changed), tmp_path / 'two')
    assert two.lookup('后端选测', tmp_path, ['test'])
    for key in ['TZ', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_PERMISSION_PROFILE', 'CODEX_TASK_WORKSPACE_VERIFYING_IDENTITY']:
        constrained = dict(changed, **{key: 'changed'})
        three = module.GateCache(tmp_path, 'a'*40, '1.2.3', plan, module.execution_environment(constrained), tmp_path / 'three')
        assert three.lookup('后端选测', tmp_path, ['test']) is None
