"""在完整 P0 证据上补验已验收的找号增量。任何其他业务差异均拒绝复用。"""
from pathlib import Path
import re
import subprocess


FINDER = 'backend/app/workbench/ai_finder/'
TESTS = 'tests/backend/integration/workbench/ai_finder/'
LOGIC = {FINDER + name + '.py' for name in (
    'detail_review', 'honor_of_kings_prompt', 'matching', 'native_filters', 'requirements', 'service',
)}
CATALOG = {'docs/testing/测试用例库.csv', 'docs/testing/测试用例库.md'}
RULE_TEST = 'tests/backend/unit/system/release/test_release_gate_cache.py'
# 只允许附带本次选测工具及其回归，不把其他运维、门禁、部署脚本归入找号。
TOOLING = {'scripts/ops/local_release.py', 'scripts/ops/release/finder_delta.py',
           RULE_TEST, 'docs/发布流程.md'} | CATALOG


def verified_changes(source, paths, receipts, diff):
    if not paths or receipts.count(source) != 1:
        raise ValueError('全量基准必须是唯一的已验收增量来源')
    extra = receipts[receipts.index(source) + 1:]
    previous, covered = source, set()
    for revision in extra:
        if not re.fullmatch('[0-9a-f]{40}', revision):
            raise ValueError('增量提交号格式无效')
        changes = set(diff(previous, revision) or ())
        if not changes & LOGIC or any(
            not re.fullmatch(re.escape(TESTS) + r'test_ai_finder_[a-z_]+\.py', path)
            for path in changes - LOGIC - CATALOG
        ):
            raise ValueError('增量不属于找号内部逻辑或缺少完整的提交链')
        covered.update(changes)
        previous = revision
    if not extra or set(paths) - covered - TOOLING or not set(paths) & LOGIC:
        raise ValueError('找号增量未覆盖全量基准之后的变更')
    return extra


def full_proof(module, cache, commands):
    """校验原始完整批次，不能拼接不同候选、环境或未通过的报告。"""
    fingerprints = {}
    reports = set()
    for title, cwd, args in commands:
        if title not in module.CACHEABLE:
            continue
        proof = cache.lookup(title, cwd, args)
        if not proof or proof['context'] != cache.context:
            raise ValueError(f'全量证据已失效或来源不一致：{title}')
        reports.add((proof['report'], proof['log']))
        fingerprints[title] = module.digest(proof)
    required = {'后端全量', '前端全量', '浏览器 E2E'}
    if len(reports) != 1 or not required.issubset(fingerprints):
        raise ValueError('缺少同一次完整前后端及浏览器检查')
    report, log = map(Path, reports.pop())
    output = log.read_text()
    if (not re.search(r'^\| 结果 \| (?:预检通过|通过) \|$', report.read_text(), re.M)
            or not re.search(r'^[1-9]\d* passed(?:, \d+ subtests? passed)? in [\d.]+s\b', output, re.M)
            or module.passed_layers(output) != set(module.WEB_LAYERS)
            or not re.search(r'^全量核对：计划 [1-9]\d*，全部通过$', output, re.M)):
        raise ValueError('全量报告缺少完整通过记录')
    return {'commit': cache.context['commit'], 'report_sha256': module.file_digest(report),
            'log_sha256': module.file_digest(log), 'stages': fingerprints}


def selected_tests(root, python):
    smoke = subprocess.check_output(
        [python, 'backend/run_regression.py', 'smoke', '--list', '--backend-only'], cwd=root, text=True,
    ).splitlines()
    core = [p for p in smoke if p.startswith('tests/backend/')]
    finder = sorted(p.relative_to(root).as_posix() for p in (root / TESTS).glob('test_*.py'))
    if not core or not finder:
        raise ValueError('找号或核心冒烟用例清单为空')
    return sorted(set(core + finder + [
        'tests/backend/integration/settings/ai_configuration/test_ai_configuration.py',
        'tests/backend/unit/system/release/test_release_local_contract.py', RULE_TEST,
    ]))
