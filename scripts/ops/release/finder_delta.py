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
           RULE_TEST, 'scripts/ops/release/merge_increments.py', 'docs/发布流程.md'} | CATALOG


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


def receipt_chain(root, source, candidate, receipts):
    """按增量实际提交取补丁。允许来源分支有未发布页面，不允许夹带或漏掉任何找号代码。"""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root).decode()

    def diff(before, after):
        return git('diff', '--no-renames', '--name-only', '-z', before, after).strip('\0').split('\0')

    def same_scope(before, after):
        if git('diff', '--name-only', before, after, '--', FINDER, TESTS):
            raise ValueError('找号源码或测试与验收记录不一致')

    def patch(previous, revision):
        line = git('rev-list', '--parents', '-1', revision).split()
        if len(line) != 2:
            raise ValueError('无法核验非单父提交的增量')
        parent = line[1]
        if previous != parent:
            if git('merge-base', previous, parent).strip() != previous:
                raise ValueError('缺少连续的找号基准')
            same_scope(previous, parent)
        return diff(parent, revision)

    if git('merge-base', source, candidate).strip() != source:
        raise ValueError('当前候选不包含全量基准')
    extra = verified_changes(source, diff(source, candidate), receipts, patch)
    same_scope(extra[-1], candidate)
    return extra


def equivalent_replay(git, parent, revision, candidate):
    """仅识别找号原件相同、CSV 补丁完整且 Markdown 新用例逐行一致的独立重放。"""
    md = 'docs/testing/测试用例库.md'
    csv = 'docs/testing/测试用例库.csv'
    files = set(git('diff', '--no-renames', '--name-only', '-z', parent, revision).stdout.decode().strip('\0').split('\0'))
    if not CATALOG <= files or not files & LOGIC or not any(p.startswith(TESTS) for p in files):
        return False
    if any(not re.fullmatch(re.escape(TESTS) + r'test_ai_finder_[a-z_]+\.py', p) for p in files - LOGIC - CATALOG):
        return False
    if git('diff', '--name-only', revision, candidate, '--', *sorted(files - CATALOG)).stdout:
        return False
    patch = git('diff', '--binary', '--full-index', parent, revision, '--', csv).stdout
    if not patch or git('apply', '--cached', '--reverse', '--check', data=patch, isolated=True, check=False).returncode:
        return False
    rows = git('show', f'{candidate}:{md}').stdout.decode().splitlines()
    change = git('diff', '--unified=0', parent, revision, '--', md).stdout.decode().splitlines()
    found = False
    for line in change:
        if not line.startswith(('+', '-')) or line.startswith(('+++ ', '--- ')):
            continue
        if line[1:].startswith(('> 生成时间：', '- 用例定义数：', '- 场景默认 P1 待复核：', '- 登记覆盖场景 ')):
            continue
        case = re.match(r'^\+\| (IT-A01-\d+) \|', line)
        if not case or rows.count(line[1:]) != 1 or ('+' + case[1] + ',').encode() not in patch:
            return False
        found = True
    return found
