"""DEPLOY-01 同一候选的逐阶段证据复用和失效规则。"""
import importlib.util
import json

import _repo
import pytest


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
    log.write_text(log.read_text()+'changed\n')
    assert second.lookup('后端选测', tmp_path, next_command) is None
    with pytest.raises(ValueError):
        module.validate_evidence(proof, tmp_path, 'a'*40, '1.2.3', plan)


@pytest.mark.parametrize('changed', ['candidate', 'scope', 'environment', 'dependencies'])
def test_gate_cache_invalidates_changed_inputs(tmp_path, changed):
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
    second = module.GateCache(tmp_path, candidate, '1.2.3', next_plan, env, tmp_path/'two')
    assert second.lookup('后端选测', tmp_path, ['python','tests.py']) is None


@pytest.mark.parametrize('stage,status', [('后端选测','失败'), ('后端选测','中断'), ('前端生产构建','通过'), ('线上结构恢复演练','通过')])
def test_gate_cache_never_reuses_failed_interrupted_or_live_stages(tmp_path, stage, status):
    module = cache_module()
    cache = module.GateCache(tmp_path, 'a'*40, '1.2.3', {}, {}, tmp_path/'one')
    report, log = evidence(tmp_path, cache, stage, status)
    assert cache.record(stage, tmp_path, ['test'], report, log) is None
    assert cache.lookup(stage, tmp_path, ['test']) is None
