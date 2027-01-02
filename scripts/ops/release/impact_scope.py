"""已核对的局部影响映射；未知源码和非纯注册变更继续交给全量兜底。"""
from __future__ import annotations

import ast
import csv
import io
import re
import runpy
import json
import subprocess
from pathlib import Path

# 高风险用例仍为 P0；这里只描述实现和依赖的可验证边界。
IMPORT_PREFIXES = ('backend/app/finance/studio_import/',)
IMPORT_FILES = {f'backend/app/finance/payroll/importing/{name}.py'
                for name in ('__init__', 'router', 'service', 'workbook')}
IMPORT_APIS = {'frontend/src/shared/api/studioImport.api.ts', 'frontend/src/shared/api/payrollImport.api.ts'}
IMPORT_ROUTERS = {'app.finance.studio_import.router', 'app.finance.payroll.importing.router'}
IMPORT_SPECS = ('tests/e2e/settings/order-import.spec.ts', 'tests/e2e/finance/transfer-and-installment.spec.ts')


PROFILE = 'frontend/H5/app/MyPage.tsx'
RECORD_STYLE = 'frontend/H5/shared/ui/H5TableRecord.css'
REVIEWS = 'tests/config/case_priority_reviews.csv'


def _source(root: Path, rev: str, path: str) -> str:
    return subprocess.check_output(['git', 'show', f'{rev}:{path}'], cwd=root,
                                   stderr=subprocess.DEVNULL, timeout=10).decode('utf-8-sig')


def review_digest_only(root: Path, base: str, commit: str, paths: list[str]) -> bool:
    """仅接受同编号、同等级、同复核依据且对应规格一同修改的 E2E 摘要刷新。"""
    try:
        before, after = [list(csv.reader(io.StringIO(_source(root, rev, REVIEWS)), strict=True))
                         for rev in (base, commit)]
        if len(before) != len(after) or not before or before[0] != after[0]:
            return False
        changed = set()
        for old, new in zip(before, after):
            if old == new:
                continue
            if (len(old) != 4 or len(new) != 4 or not old[0].startswith('E2E-') or old[0] != new[0]
                    or old[2:] != new[2:] or not all(re.fullmatch('[a-f0-9]{20}', row[1]) for row in (old, new))):
                return False
            changed.add(old[0])
        if not changed:
            return False
        cases = csv.DictReader(io.StringIO(_source(root, commit, 'docs/testing/测试用例库.csv')))
        specs = {p for p in paths if p.startswith('tests/e2e/') and p.endswith('.spec.ts')}
        return changed <= {row['测试编号'] for row in cases if row['自动化测试文件及函数'] in specs}
    except (OSError, UnicodeError, subprocess.SubprocessError, csv.Error, KeyError):
        return False


def h5_layout_scope(root: Path, base: str, commit: str | None, paths: list[str]) -> dict:
    files = set(paths) & {PROFILE, PROFILE.replace('.tsx', '.css'), RECORD_STYLE}
    if not files or not commit:
        return {}
    try:
        sources = {p: [_source(root, rev, p) for rev in (base, commit)] for p in sorted(files)}
        result = subprocess.run(['node', 'frontend/scripts/testing/h5-layout-impact.mjs'], cwd=root,
                                input=json.dumps(sources), capture_output=True, text=True, check=True, timeout=20)
        if json.loads(result.stdout) != sorted(files):
            return {}
    except (OSError, UnicodeError, subprocess.SubprocessError, ValueError):
        return {}
    consumers, tests = [], []
    if files - {RECORD_STYLE}:
        consumers.append(PROFILE)
        tests.extend(['tests/frontend/module/system/AppShell.deep.test.tsx',
                      'tests/frontend/module/system/AppShell.user-center.test.tsx',
                      'tests/frontend/module/shared/state/session.test.tsx'])
    if RECORD_STYLE in files:
        consumers.extend(['frontend/src/settings/config_center/business_categories/games/GameCatalogPanel.tsx',
                          'frontend/src/settings/config_center/field_configuration/list_columns/ListColumnsPanel.tsx'])
        tests.extend(['tests/frontend/module/settings/panels/panels.settings.test.tsx',
                      'tests/frontend/module/settings/SettingsPage.test.tsx'])
    if not all((root / p).is_file() for p in consumers + tests):
        return {}
    return {'paths': files, 'consumers': consumers, 'tests': tests}


def import_source(path: str) -> bool:
    return path.startswith(IMPORT_PREFIXES) or path in IMPORT_APIS or path in IMPORT_FILES


def registry_only(root: Path, base: str, commit: str, path: str) -> bool:
    """只允许已知局部路由注册，或保持所有既有项的测试归属追加。"""
    try:
        before, after = [ast.parse(subprocess.check_output(['git', 'show', f'{rev}:{path}'], cwd=root, stderr=subprocess.DEVNULL)) for rev in (base, commit)]
    except (OSError, subprocess.SubprocessError, SyntaxError):
        return False
    if path == 'backend/app/finance/router.py':
        def normalize(tree):
            aliases = {item.names[0].asname or item.names[0].name for item in tree.body
                       if isinstance(item, ast.ImportFrom) and item.module in IMPORT_ROUTERS
                       and len(item.names) == 1 and item.names[0].name == 'router'}
            registrations = []
            keep = []
            for item in tree.body:
                if isinstance(item, ast.ImportFrom) and item.module in IMPORT_ROUTERS and len(item.names) == 1 and item.names[0].name == 'router':
                    registrations.append(ast.dump(item))
                elif (isinstance(item, ast.Expr) and isinstance(item.value, ast.Call)
                      and isinstance(item.value.func, ast.Attribute) and isinstance(item.value.func.value, ast.Name)
                      and item.value.func.value.id == 'router' and item.value.func.attr == 'include_router'
                      and len(item.value.args) == 1 and isinstance(item.value.args[0], ast.Name)
                      and item.value.args[0].id in aliases and not item.value.keywords):
                    registrations.append(ast.dump(item))
                else:
                    keep.append(item)
            tree.body = keep
            return ast.dump(tree), registrations
        old, old_rows = normalize(before)
        new, new_rows = normalize(after)
        return old == new and all(new_rows.count(item) >= old_rows.count(item) for item in old_rows)
    if path == 'tests/config/catalog.py':
        def normalize(tree):
            dictionaries = {}
            for item in tree.body:
                if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name) and isinstance(item.value, ast.Dict) and item.target.id in {'BACKEND_FILE_TO_FUNC', 'FRONTEND_FILE_TO_FUNC'}:
                    pairs = [(ast.literal_eval(key), ast.literal_eval(value)) for key, value in zip(item.value.keys, item.value.values)]
                    if any(not isinstance(key, str) or not isinstance(value, str) for key, value in pairs) or len(dict(pairs)) != len(pairs):
                        raise ValueError('测试映射必须为无重复键的字符串字典')
                    dictionaries[item.target.id] = dict(pairs)
                    item.value = ast.Dict(keys=[], values=[])
            return ast.dump(tree), dictionaries
        try:
            old, old_maps = normalize(before)
            new, new_maps = normalize(after)
            return old == new and old_maps.keys() == new_maps.keys() and bool(old_maps) and all(
                new_maps[name].get(key) == value for name, mapping in old_maps.items() for key, value in mapping.items())
        except (ValueError, TypeError):
            return False
    return False


def dependency_paths(paths: list[str]) -> list[str]:
    result = []
    for path in paths:
        if path.startswith('backend/app/finance/studio_import/'):
            result.append('backend/app/finance/cashflow/')
        elif path in IMPORT_FILES:
            result.append('backend/app/finance/payroll/')
    return result


LOCAL_FINANCE_PREFIXES = ('backend/app/finance/deposits/', 'backend/app/finance/rebates/',
                          'backend/app/finance/reconciliation/', 'backend/app/finance/payroll/')
CROSS_FINANCE_PREFIXES = ('backend/app/finance/payroll/items', 'backend/app/finance/payroll/projects',
                          'backend/app/finance/payroll/settlement', 'backend/app/finance/payroll/disbursement',
                          'backend/app/finance/payroll/assembly', 'backend/app/finance/payroll/periods', 'backend/app/finance/payroll/order_locks',
                         'backend/app/finance/payroll/commission_orders')


def local_finance(path: str) -> bool:
    return path.startswith(LOCAL_FINANCE_PREFIXES) and not path.startswith(CROSS_FINANCE_PREFIXES)


LOADING_MODAL = 'frontend/src/shared/ui/modals/ModalLoading.tsx'
LOADING_STYLE = 'frontend/src/shared/ui/PageLoading.css'
_LOADING_PROPS = {
    'frontend/src/finance/FinancePage.tsx': ('<ModalLoading immediate ', '<ModalLoading '),
    'frontend/src/finance/shared/FundsActionModal.tsx': (
        '<OpeningStatus immediate={scope === "FUNDTRANSFER" || scope === "FUNDRECON"} ', '<OpeningStatus '),
}
# 只允许提示动画的局部规则，不能放行同一文件中的全局样式和其他加载组件。
_STATUS = r'\.opening-status(?:\[data-immediate\])?(?:\s+\.page-loading__detail)?'
_ANIMATION = re.compile(
    rf'(?m)^{_STATUS}(?:,\s*{_STATUS})*\s*\{{\s*animation:\s*'
    r'(?:none|detail-loading-delay \d+ms step-end);\s*\}[ \t]*(?:\n|$)'
)


def loading_feedback(root: Path, base: str, commit: str | None, paths: list[str]) -> set[str]:
    """用两版源码确认资金页面只切换加载提示，调用关系再由共享组件引用图验证。"""
    changes = {p for p in paths if p not in {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION'}
               and not p.startswith('docs/')}
    if not commit or not changes or changes - {LOADING_MODAL, LOADING_STYLE, *_LOADING_PROPS}:
        return set()
    try:
        for path in changes - {LOADING_MODAL}:
            before, after = (_source(root, rev, path) for rev in (base, commit))
            if path == LOADING_STYLE:
                if _ANIMATION.sub('', before).rstrip('\n') != _ANIMATION.sub('', after).rstrip('\n'):
                    return set()
            else:
                prop, plain = _LOADING_PROPS[path]
                if before.replace(prop, plain) != after.replace(prop, plain):
                    return set()
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return set()
    return changes


def financial_ui(root: Path, path: str) -> bool:
    return (path.startswith(('frontend/src/finance/', 'frontend/H5/finance/'))
            and not path.startswith(('frontend/src/finance/shared/', 'frontend/H5/finance/shared/'))
            and (root / path).is_file())


def resource_api_scope(root: Path, paths: list[str]) -> dict | None:
    candidates = [path for path in paths if path.startswith('frontend/src/shared/api/') and path.endswith('.api.ts')]
    if not candidates:
        return {'paths': [], 'domains': [], 'consumers': []}
    try:
        result = subprocess.run(['node', str(root / 'frontend/scripts/testing/business-api-impact.mjs'), str(root), *candidates],
                                capture_output=True, text=True, check=True, timeout=30)
        scope = json.loads(result.stdout)
        if not isinstance(scope, dict) or not scope.get('domains') or not scope.get('consumers'):
            return None
        return {**scope, 'paths': candidates}
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def business_shared(path):
    return bool(re.fullmatch(r'frontend/(src|H5)/(finance/shared|business/shared/forms)/[\w/-]+\.(tsx?|css)', path)
                and not path.endswith(('/ProofGallery.css', '/EvidenceImagesField.css', '.d.ts')))


def shared_ui_scope(root: Path, paths: list[str], base: str | None = None) -> dict | None:
    """组件测试与浏览器规格使用同一份 TypeScript 引用图。任一文件缺少证据均不选测。"""
    if not paths:
        return {'consumers': [], 'tests': []}
    try:
        originals = {p: _source(root, base, p) for p in paths if base and p.endswith('.css') and ('/shared/ui/' in p or business_shared(p))}
        result = subprocess.run(
            ['node', str(root / 'frontend/scripts/testing/shared-ui-impact.mjs'), str(root), '--originals', *paths],
            input=json.dumps(originals), cwd=root, capture_output=True, text=True, check=True, timeout=30,
        )
        scope = json.loads(result.stdout)
        if not isinstance(scope, dict):
            return None
        for key, prefix in [('consumers', 'frontend/'), ('tests', 'tests/frontend/')]:
            files = scope.get(key)
            if not isinstance(files, list) or not files or any(
                not isinstance(file, str) or not file.startswith(prefix) or '..' in Path(file).parts
                or not (root / file).is_file() or (root / file).is_symlink() for file in files
            ):
                return None
        return scope
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


RELEASE_ENTRY = 'scripts/ops/local_release.py'
IMAGE_LAYERS = 'scripts/ops/release/image_layers.py'
IMAGE_TEST = 'tests/backend/unit/system/release/test_release_image_layers.py'
SELECTION_TOOLS = {
    'scripts/ops/e2e_test_scope.py',
    'scripts/ops/daily_checks.py', 'scripts/ops/release/gate_cache.py',
    RELEASE_ENTRY, 'scripts/ops/release/impact_scope.py', 'frontend/scripts/testing/e2e-case-impact.mjs',
    'scripts/ops/test-e2e-parallel.py', 'scripts/ops/release/browser_evidence.py', 'scripts/ops/release/gate_preview.py',
    'frontend/scripts/testing/h5-layout-impact.mjs', 'frontend/scripts/testing/shared-ui-impact.mjs',
}
RULE_TESTS = [
    'tests/backend/unit/system/release/test_release_local_contract.py',
    'tests/backend/unit/system/release/test_release_gate_cache.py',
]
SHARD_TESTS = [
    f'tests/backend/unit/system/testing/test_group_coverage.py::test_e2e_{name}' for name in (
        'shards_cover_every_spec_once_and_balance_slow_files', 'default_shards_fit_cpu_and_explicit_override',
        'weights_accept_only_complete_successful_report', 'cancel_requests_graceful_browser_cleanup',
    )
]
FRONTEND_RULE_TEST = 'tests/frontend/unit/system/test-changed.test.ts'


def _release_contract(source: str) -> str:
    """比较选测与续跑之外的语法树。执行器仅允许等价的环境提取及专项分支接线。"""
    tree = ast.parse(source)
    functions = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    runner = functions['execute_gates']
    environment = functions.get('gate_environment')
    if environment:
        if (ast.unparse(runner.body[1]) != 'base_env = gate_environment(cache_module)'
                or ast.unparse(environment.body[-1]) != 'return base_env'
                or environment.decorator_list or ast.unparse(environment.args) != 'cache_module'):
            raise ValueError('执行环境提取不一致')
        runner.body[1:2] = environment.body[:-1]
    hooks = {
        'gate_commands': "if plan and plan.get('tooling_only'):\n    return tooling_commands(plan)",
        'execute_gates': "if plan and plan.get('tooling_only'):\n    backend_titles = []",
    }
    for name, hook in hooks.items():
        body = functions[name].body
        for index, node in enumerate(body):
            if ast.unparse(node) == hook:
                body.pop(index)
                break
    for branch in functions['main'].body:
        if isinstance(branch, ast.If) and ast.unparse(branch.test) == "args.action == 'plan'":
            branch.body = [node for node in branch.body if ast.unparse(node) !=
                           "plan['gate_preview'] = gate_preview(plan, production)"]
    allowed = {'classify_test_paths', 'resume_evidence', 'full_stage_logs', 'gate_environment',
               'tooling_commands', 'gate_preview'}
    tree.body = [n for n in tree.body if not (isinstance(n, ast.FunctionDef) and n.name in allowed)]
    return ast.dump(tree)


def _image_contract(source: str) -> str:
    """仅忽略本地压缩函数体及并行压缩所需的标准库导入，保留传输和校验逻辑。"""
    tree = ast.parse(source)
    imports = {'import shutil', 'from concurrent.futures import ThreadPoolExecutor',
               'from contextlib import ExitStack'}
    retained = []
    seen = set()
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)) and ast.unparse(node) in imports:
            continue
        if isinstance(node, ast.FunctionDef) and node.name in {'pack', '_compress', '_compress_at'}:
            if node.name in seen or node.decorator_list or node.args.defaults or node.args.kwonlyargs:
                raise ValueError('压缩函数声明异常')
            seen.add(node.name)
            if node.name != 'pack':
                if ast.unparse(node.args) not in {'source, length, output', 'fd, start, length, output'} or node.returns:
                    raise ValueError('压缩辅助函数签名变化')
                continue
            node.body = []
        retained.append(node)
    if 'pack' not in seen:
        raise ValueError('缺少压缩入口')
    tree.body = retained
    return ast.dump(tree)


def tooling_only(root: Path, base: str, commit: str | None, paths: list[str]) -> bool:
    if not commit or not (IMAGE_LAYERS in paths or SELECTION_TOOLS.intersection(paths) or any(p.startswith('tests/e2e/') for p in paths)):
        return False
    for path in paths:
        if path.startswith('docs/') and (path.endswith('.md') or path == 'docs/testing/测试用例库.csv'):
            continue
        if (path not in SELECTION_TOOLS and path not in RULE_TESTS and path not in {FRONTEND_RULE_TEST, IMAGE_LAYERS, IMAGE_TEST}
                and path != 'tests/e2e/support/modal-workflows.ts'
                and not (path.startswith('tests/e2e/') and path.endswith('.spec.ts'))):
            return False
        if not (root / path).is_file() or (root / path).is_symlink():
            return False
    try:
        if IMAGE_LAYERS in paths and _image_contract(_source(root, base, IMAGE_LAYERS)) != _image_contract(
                _source(root, commit, IMAGE_LAYERS)):
            return False
        if RELEASE_ENTRY in paths:
            return _release_contract(_source(root, base, RELEASE_ENTRY)) == _release_contract(
                _source(root, commit, RELEASE_ENTRY))
        return True
    except (SyntaxError, ValueError, IndexError, KeyError, OSError, subprocess.SubprocessError):
        return False


def browser_cases(root: Path, base: str, commit: str, browser: list[str], specs: set[str]) -> dict | None:
    """按提交读取两版测试，解析不完整时交回文件级选测。"""
    if not browser:
        return {}
    try:
        changed = {p: [_source(root, rev, p) for rev in (base, commit)] for p in browser}
        consumers = {}
        if 'tests/e2e/support/modal-workflows.ts' in changed:
            matches = subprocess.check_output(
                ['git', 'grep', '-lz', '-F', 'modal-workflows', commit, '--', 'tests/e2e'],
                cwd=root, timeout=15).decode().strip('\0').split('\0')
            for item in matches:
                path = item.split(':', 1)[1]
                if not path.endswith('.ts') or (path.endswith('.spec.ts') and path not in specs):
                    return None
                consumers[path] = _source(root, commit, path)
        result = subprocess.run(['node', 'frontend/scripts/testing/e2e-case-impact.mjs'], cwd=root,
                                input=json.dumps(dict(changed=changed, consumers=consumers)), text=True,
                                capture_output=True, timeout=20, check=True)
        lines = json.loads(result.stdout)
        if (not isinstance(lines, dict) or not set(lines) <= specs
                or not {p for p in browser if p.endswith('.spec.ts')} <= set(lines)
                or not all(isinstance(items, list) and items and all(type(i) is int and i > 0 for i in items)
                           for items in lines.values())):
            return {}
        return dict(sorted(lines.items()))
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return {}


# 这些文件不改变服务运行代码；跨端读取、测试清单和发布执行器仍按专项验证。
RELEASE_TESTS = 'tests/backend/unit/system/release'
WEB_SCHEDULER = {'frontend/scripts/testing/warm-case-runner.mjs',
                 'frontend/scripts/testing/test-full-sharded.mjs', 'frontend/scripts/testing/warm-reporter.mjs',
                 'scripts/ops/release/web_evidence.py', 'scripts/ops/release/warm_scheduler.py'}
RELEASE_SUPPORT = WEB_SCHEDULER | {
                   'scripts/ops/release/warm_replay.py', 'scripts/ops/install_database_governance_hook.sh',
                   'backend/scripts/checks/check_shared_layer.py',
                   'scripts/ops/release/backend_cases.py', 'scripts/ops/release/evidence_store.py',
                   'scripts/ops/release/backend_evidence.py', 'scripts/ops/release/file_evidence.py', 'scripts/ops/release/warm_scheduler.py', 'backend/run_regression.py', 'tests/config/change_impact.py',
                   'tests/backend/unit/system/testing/test_group_coverage.py', 'docs/testing/测试元数据台账.csv',
                   'scripts/ops/release_warmup.py', REVIEWS, FRONTEND_RULE_TEST,
                   'scripts/ops/performance_gate.py', 'frontend/scripts/testing/performance/observe.mjs',
                   'frontend/scripts/testing/performance/report.mjs', 'frontend/scripts/testing/performance/scenarios.mjs',
                   'tests/backend/unit/system/testing/test_manifest_parity.py'}
CROSS_TESTS = [
    'tests/backend/unit/settings/lists/test_list_scope_ui_parity.py',
    'tests/backend/unit/system/contracts/test_api_contract.py',
    'tests/backend/unit/system/test_settings.py',
    'tests/backend/integration/settings/field_definitions/test_foundation_order_types_service.py',
    'tests/backend/integration/settings/options/test_business_dictionary_contract.py',
    'tests/backend/integration/business/orders/importing/test_order_import_template.py',
    'tests/backend/integration/finance/cashflow/test_studio_cashflow_summary.py',
]


def independent_inspection(path: str) -> bool:
    # 仅巡检规格本身独立，公共夹具、配置和发布用规格仍需要分析。
    return bool(re.fullmatch(r'tests/ui/(?:[\w-]+/)*[\w.-]+\.spec\.ts', path))


VITEST = 'frontend/vitest.config.ts'
SCHEDULING = {VITEST, *('frontend/scripts/testing/test-full-sharded-scheduling.' + ext
                        for ext in ('mjs', 'd.mts'))}


def scheduling_source(path, text):
    # 仅消除预热并发数字、看门狗倍数和局部参数改名。项目、收集、报告和失败语义仍逐字比较。
    if path == VITEST:
        text = re.sub(r"(?m)^// 提交预热各层依次执行，[^\n]*$", "", text)
        return re.sub(r'(?m)^(\s*maxWorkers: warmup \? )[1-9]\d*( : [^\n]+,)$', r'\g<1>#\2', text)
    if path not in SCHEDULING:
        return text
    text = re.sub(r'\bsingleWorkerFast\b', 'warmupFast', text)
    text = re.sub(r'(?m)^  // 预热 fast [^\n]*\n(?=  const limitMs = )', '', text)
    return re.sub(r'(?m)^  const limitMs = idleMs \* \(warmupFast \? [1-9]\d* : 3\);$',
                  '  const limitMs = idleMs * (warmupFast ? # : 3);', text)


def verified_scheduling(root, base, commit, paths):
    touched = SCHEDULING.intersection(paths)
    if not touched or not base or not commit:
        return False
    try:
        modes = [subprocess.check_output(['git', 'ls-tree', '-z', rev, '--', *sorted(touched)],
                                         cwd=root, stderr=subprocess.DEVNULL, timeout=10).split(b'\0')[:-1]
                 for rev in (base, commit)]
        if any(len(rows) != len(touched) or any(not row.startswith(b'100644 blob ') for row in rows)
               for rows in modes):
            return False
        return all(scheduling_source(p, _source(root, base, p)) ==
                   scheduling_source(p, _source(root, commit, p)) for p in touched)
    except (OSError, UnicodeError, subprocess.SubprocessError):
        return False


def verified_specialties(root, base, commit, paths):
    """选测分支可复用原业务证明，实际 ci 运行器变化必须重新验证。"""
    if SCHEDULING.intersection(paths):
        if not verified_scheduling(root, base, commit, paths):
            return None
        paths = [RELEASE_ENTRY, *(p for p in paths if p not in SCHEDULING)]
    coverage = backend_specialties(paths)
    runner = 'backend/run_regression.py'
    if coverage and runner in paths:
        if not base or not commit:
            return None
        try:
            contract = runpy.run_path(str(Path(__file__).with_name('backend_evidence.py')))['ci_contract']
            if contract(_source(root, base, runner)) != contract(_source(root, commit, runner)):
                return None
        except (OSError, SyntaxError, ValueError, RecursionError, subprocess.SubprocessError):
            return None
    return coverage


def backend_specialties(paths: list[str]) -> dict | None:
    tooling = web = False
    paths = [p for p in paths if not independent_inspection(p)]
    for path in paths:
        if path in {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION',
                    'AGENTS.md', '.agents/skills/erp-performance-audit/SKILL.md'}:
            continue
        if path.startswith('docs/') and (path.endswith(('.md', '.txt')) or path == 'docs/testing/测试用例库.csv'):
            continue
        if (path in SELECTION_TOOLS or path in RELEASE_SUPPORT
                or path.startswith(RELEASE_TESTS + '/test_') and path.endswith('.py')):
            tooling = True
        elif (path.startswith(('frontend/src/', 'frontend/H5/', 'tests/frontend/'))
              and path.endswith(('.tsx', '.ts', '.css'))):
            web = True
        else:
            return None
    if not (tooling or web):
        return None
    tests = [RELEASE_TESTS, 'tests/backend/unit/system/testing'] if tooling else []
    if web:
        tests.extend(CROSS_TESTS)
        if any(re.search(r'/(auth|users|permissions?|roles?)/', p) for p in paths):
            tests.append('tests/backend/integration/settings/auth')
    return {'web': web, 'tests': tests}


def release_specialty_plan(base: str, paths: list[str], coverage: dict) -> dict:
    suites = [FRONTEND_RULE_TEST]
    if SCHEDULING.intersection(paths):
        suites.append('tests/frontend/unit/system/release-workflow.test.ts')
    if (WEB_SCHEDULER | SCHEDULING).intersection(paths):
        suites.append('tests/frontend/unit/system/test-full-sharded-scheduling.test.ts')
    return dict(mode='selected', severity='P2', base=base, paths=paths, tooling_only=True,
                backend_paths=coverage['tests'], frontend_paths=suites,
                impact_scope='发布脚本专项', e2e_mode='none', e2e_paths=[])


def frontend_suites(root: Path, base: str, commit: str, paths: list[str]) -> list[str] | None:
    """只将有引用证明的页面和局部组件纳入增量，鉴权实现、全局配置及未知依赖保留全量。"""
    coverage = backend_specialties(paths)
    if not coverage or not coverage['web']:
        return None
    shared, pages, suites = set(), set(), set()
    if RELEASE_TESTS in coverage['tests']:
        suites.update((FRONTEND_RULE_TEST, 'tests/frontend/unit/system/release-workflow.test.ts'))
    loading = [p for p in paths if p in {LOADING_STYLE, LOADING_MODAL, *_LOADING_PROPS}]
    feedback = loading_feedback(root, base, commit, loading)
    for path in paths:
        if path in feedback:
            shared.add(LOADING_MODAL)
            continue
        if path.startswith('tests/frontend/'):
            if not re.fullmatch(r'tests/frontend/(?:module|unit)/[\w./-]+\.test\.tsx?', path):
                return None
            suites.add(path)
            continue
        if not path.startswith(('frontend/src/', 'frontend/H5/')) or path == 'frontend/H5/VERSION':
            continue
        if business_shared(path) or path.startswith(('frontend/src/shared/ui/', 'frontend/H5/shared/ui/')):
            shared.add(path)
            continue
        if not re.match(r'frontend/(src|H5)/(finance|settings|business|customers|operations|workbench)/', path):
            return None
        if re.search(r'/(auth|permissions?|security|session|login|finance/shared|business/shared/forms)/', path, re.I):
            return None
        if '/users/' in path or '/roles/' in path:
            if not re.fullmatch(r'frontend/(src|H5)/settings/users/(members/UsersPanel\.tsx|members/useUserOptions\.ts|roles/RolesPanel\.tsx)', path):
                return None
            for area in ('users', 'auth'):
                tests = list((root / 'tests/frontend/module/settings' / area).rglob('*.test.ts*'))
                if not tests:
                    return None
                suites.update(p.relative_to(root).as_posix() for p in tests)
        pages.add(path)
    if shared:
        scope = shared_ui_scope(root, sorted(shared), base)
        if not scope or not (feedback - {LOADING_STYLE, LOADING_MODAL}).issubset(scope['consumers']):
            return None
        suites.update(scope['tests'])
    if pages:
        try:
            output = subprocess.check_output(
                ['node', 'frontend/scripts/testing/shared-ui-impact.mjs', str(root), '--pages',
                 *(p.removeprefix('frontend/') for p in sorted(pages))],
                cwd=root, text=True, stderr=subprocess.DEVNULL, timeout=40)
            tests = json.loads(output)
            if not isinstance(tests, list) or not tests or not all(isinstance(t, str) for t in tests):
                return None
            suites.update(tests)
            catalog = Path(__file__).resolve().parents[3] / 'tests/config/catalog.py'
            if (root / 'tests/config/catalog.py').is_file():
                index = runpy.run_path(str(catalog))['AssociationIndex'](root)
                suites.update(index.mirrors(pages))
        except (OSError, KeyError, ValueError, subprocess.SubprocessError):
            return None
    if not suites or any(not p.startswith('tests/frontend/') or '..' in Path(p).parts
                         or not (root / p).is_file() or (root / p).is_symlink() for p in suites):
        return None
    return sorted(suites)


def _python_sources(root, revisions):
    """一次读取指定提交中的源码，避免逐个导入方启动 Git。"""
    if any('\n' in name or '\r' in name for name in revisions):
        raise ValueError('非法路径')
    data = subprocess.check_output(['git', 'cat-file', '--batch'], cwd=root, timeout=20,
                                   input=''.join(name + '\n' for name in revisions).encode())
    stream = io.BytesIO(data)
    contents = {}
    for name in revisions:
        _, kind, size = stream.readline().split()
        if kind != b'blob':
            raise ValueError('期望源码文件')
        contents[name] = stream.read(int(size)).decode('utf-8-sig')
        if stream.read(1) != b'\n':
            raise ValueError('源码读取不完整')
    return contents


def python_move_scope(root: Path, base: str, commit: str | None, paths: list[str]) -> dict | None:
    """只认同域、内容完全相同的 Python 迁移。所有业务改动必须能逐项证明。"""
    from importlib.util import resolve_name

    def module(path):
        return path.removeprefix('backend/').removesuffix('.py').replace('/', '.')

    def target(node, path):
        package = module(path).rpartition('.')[0]
        return resolve_name('.' * node.level + (node.module or ''), package)

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, stderr=subprocess.DEVNULL,
                                       timeout=15).decode().rstrip('\0').split('\0')

    if not commit or not any(p.startswith('backend/app/') for p in paths):
        return None
    try:
        records = iter(git('diff', '--raw', '-z', '--find-renames=100%', base, commit,
                           '--', 'backend/app', 'tests/backend'))
        moves, edits, files = {}, set(), set()
        for header in records:
            path = next(records)
            if path == PROFIT_HELPER and path not in paths and header.endswith(' M'):
                continue
            if header.endswith(' M') and (path in RELEASE_SUPPORT or path.startswith(RELEASE_TESTS + '/')):
                continue
            files.add(path)
            if not header.startswith(':100644 100644 ') or not path.endswith('.py'):
                return None
            if header.endswith(' M'):
                edits.add(path)
            elif header.endswith(' R100') and path.startswith('backend/app/'):
                dest = next(records)
                if Path(path).parts[:3] != Path(dest).parts[:3] or not dest.endswith('.py'):
                    return None
                files.add(dest)
                moves[module(path)] = module(dest)
                code = _source(root, commit, dest)
                if any(isinstance(n, ast.ImportFrom) and n.level or
                       isinstance(n, ast.Name) and n.id in {'__file__', '__package__', '__name__', '__spec__'}
                       for n in ast.walk(ast.parse(code))):
                    return None
            else:
                return None
        if not moves or not edits or not files <= set(paths):
            return None
        areas = set()
        for path in files:
            if path.startswith('tests/backend/'):
                if not Path(path).match('test_*.py'):
                    return None
                continue
            parts = Path(path).parts
            if (len(parts) < 5 or parts[2] not in {'business', 'customers', 'finance', 'operations', 'workbench'}
                    or re.search(r'/(auth|permissions?|roles?|security|migrations?|__init__)([./_]|$)', path)):
                return None
            areas.add(parts[2:4])
        used = set()
        sources = _python_sources(root, [f'{rev}:{path}' for path in edits for rev in (base, commit)])
        for path in edits:
            before = ast.parse(sources[f'{base}:{path}'])
            after = ast.parse(sources[f'{commit}:{path}'])
            for tree, mapping in ((before, moves), (after, {})):
                for node in ast.walk(tree):
                    if isinstance(node, ast.Import):
                        for alias in node.names:
                            if alias.asname and alias.name in mapping:
                                used.add(alias.name)
                                alias.name = mapping[alias.name]
                    if isinstance(node, ast.ImportFrom):
                        name = target(node, path)
                        if name in mapping:
                            used.add(name)
                        node.module, node.level = mapping.get(name, name), 0
            if ast.dump(before) != ast.dump(after):
                return None
        if used != moves.keys():
            return None
        # 检查提交快照中的旧引用，包括没有随迁移改动的相对导入。
        candidates = git('ls-tree', '-r', '--name-only', '-z', commit, '--', 'tests/backend')
        tests = {path for path in edits if path.startswith('tests/backend/')}
        for domain, area in areas:
            if area == 'shared':
                continue
            matches = {p for p in candidates if Path(p).parts[3:5] == (domain, area)
                       and p.startswith('tests/backend/') and Path(p).match('test_*.py')}
            if not matches:
                return None
            tests.update(matches)
        if not tests or all(area == 'shared' for _, area in areas):
            return None
        pattern = '|'.join(re.escape(name.rsplit('.', 1)[-1]) for name in moves)
        result = subprocess.run(['git', 'grep', '-lzE', pattern, commit, '--', '*.py'], cwd=root,
                                capture_output=True, timeout=15)
        if result.returncode not in (0, 1):
            return None
        refs = [item for item in result.stdout.decode().split('\0') if item]
        for item, code in _python_sources(root, refs).items():
            path = item.split(':', 1)[1]
            if any(name in code for name in moves):
                return None
            for node in ast.walk(ast.parse(code)):
                if isinstance(node, ast.ImportFrom):
                    name = target(node, path)
                    if name in moves or any(f'{name}.{alias.name}' in moves for alias in node.names):
                        return None
        return {'sources': sorted(p for p in files if p.startswith('backend/app/')),
                'tests': sorted(tests), 'remaining': sorted(set(paths) - files)}
    except (OSError, ValueError, ImportError, SyntaxError, StopIteration, IndexError, subprocess.SubprocessError):
        return None


def finance_flow_cases(root, paths, scope):
    """仅收窄独立页面的浏览器操作链；代码跨出页面边界时保留原规格。"""
    areas = {'finance/deposits': '押金', 'finance/transfers': '划转',
             'business/installments': '分期', 'business/shared/rebate': '返点'}
    wanted = set()
    for path in paths:
        if path.startswith(('docs/', 'tests/frontend/')) or independent_inspection(path):
            continue
        if not path.startswith(('frontend/src/', 'frontend/H5/')):
            return {}
        feature = next((key for key in areas if path.split('/', 2)[2].startswith(key + '/')), None)
        if not feature or not (root / path).is_file() or re.search('permission|auth|security', path, re.I):
            return {}
        wanted.add(areas[feature])
    if not wanted:
        return {}
    return finance_case_lines(root, scope, wanted)


def finance_case_lines(root, scope, wanted):
    # 按用例标题找当前声明行，新增、重名或无法识别的声明保留整组。
    inventory = {
        scope['FINANCE_WRITE']: ('资金中心·工作室收入', '押金登记', '订单台账登记返点', '回收分期部分收款',
                                 '回收入库登记买号返点', '提号分期自动逾期'),
        scope['TRANSFER']: ('资金划转回执', '回收分期部分收款'),
    }
    cases = {}
    for spec, prefixes in inventory.items():
        code = (root / spec).read_text(encoding='utf-8')
        declarations = re.findall(r'^\s*test\("([^"]+)", \{ tag: "@core" \}', code, re.M)
        if (len(declarations) != len(prefixes) or len(re.findall(r'\btest\s*\(', code)) != len(prefixes)
                or any(sum(t.startswith(prefix) for t in declarations) != 1 for prefix in prefixes)):
            return {}
        cases[spec] = [number for number, line in enumerate(code.splitlines(), 1)
                       if any(line.lstrip().startswith(f'test("{title}"') and any(word in title for word in wanted)
                              for title in declarations)]
    return cases if any(cases.values()) else {}


PROFIT_HELPER = 'backend/app/operations/_shared.py'


def _only_profit_expression_cache(before, after):
    """还原唯一允许的无参 SQL 表达式提取，再逐节点核对整个模块。"""
    original = ast.parse(before, type_comments=True)
    candidate = ast.parse(after, type_comments=True)
    helper = ast.parse('@cache\ndef _default_profit_date() -> ColumnElement[date]:\n'
                       '    return recognized_profit_date_expression()').body[0]
    cache_import = ast.parse('from functools import cache').body[0]
    found = []
    for node in list(candidate.body):
        if ast.dump(node) == ast.dump(cache_import):
            found.append('cache')
            candidate.body.remove(node)
        elif isinstance(node, ast.FunctionDef) and node.name == helper.name:
            if ast.get_docstring(node) is not None:
                node.body.pop(0)
            if ast.dump(node) != ast.dump(helper):
                return False
            found.append('helper')
            candidate.body.remove(node)
        elif isinstance(node, ast.FunctionDef) and node.name == 'period_order_query':
            for statement in ast.walk(node):
                if isinstance(statement, ast.Assign) and ast.dump(statement) == ast.dump(
                        ast.parse('sale_date = _default_profit_date()').body[0]):
                    found.append('query')
                    statement.value = helper.body[0].value
    return found == ['cache', 'helper', 'query'] and ast.dump(original) == ast.dump(candidate)


INSTALLMENT_SERIALIZATION = {
    'backend/app/business/installments/queries/details.py': 'list_installment_details',
    'backend/app/business/installments/routers/responses.py': 'schedule_output',
}
INSTALLMENT_ROUTERS = frozenset({
    'cancellations_router', 'contracts_router', 'dispositions_router', 'export_router',
    'operation_operators_router', 'payments_router', 'schedules_router', 'settlements_router',
})


def installment_serialization_scope(root, base, commit, paths):
    """核对批量读取和期次序列化的函数边界，以及前后两版的调用方。"""
    changed = set(paths) & INSTALLMENT_SERIALIZATION.keys()
    if not commit or not changed:
        return set()
    proof = runpy.run_path(str(Path(__file__).with_name('backend_evidence.py')))
    expected = set(INSTALLMENT_SERIALIZATION) | {
        f'backend/app/business/installments/routers/{name}.py' for name in INSTALLMENT_ROUTERS
    }
    try:
        for path in changed:
            result = proof['changed_functions'](_source(root, base, path), _source(root, commit, path))
            if result is None or result[0] != {INSTALLMENT_SERIALIZATION[path]}:
                return set()
        for rev in (base, commit):
            refs = subprocess.check_output([
                'git', 'grep', '-lzE', 'list_installment_details|schedule_output|installment_details|installment_output',
                rev, '--', 'backend/app'], cwd=root, timeout=15).decode().strip('\0').split('\0')
            if {ref.split(':', 1)[1] for ref in refs} != expected:
                return set()
            for path in expected:
                source = ast.parse(_source(root, rev, path))
                if any(isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                       and node.func.id in {'getattr', 'globals', 'eval', 'exec', '__import__'}
                       for node in ast.walk(source)):
                    return set()
    except (SyntaxError, ValueError, OSError, IndexError, subprocess.SubprocessError):
        return set()
    return changed


def profit_expression_scope(root, base, commit):
    """调用方必须全部归属报表，并能在候选里找到完整回归组和业务链。"""
    try:
        if not _only_profit_expression_cache(_source(root, base, PROFIT_HELPER),
                                             _source(root, commit, PROFIT_HELPER)):
            return None
        refs = subprocess.check_output(
            ['git', 'grep', '-lzE', r'period_order_query|_default_profit_date|from .*_shared import \*',
             commit, '--', 'backend/app/*.py'], cwd=root, timeout=15).decode().strip('\0').split('\0')
        callers = []
        for ref, code in _python_sources(root, refs).items():
            path = ref.split(':', 1)[1]
            if path == PROFIT_HELPER:
                continue
            if not path.startswith('backend/app/operations/reports/'):
                return None
            imports = [node for node in ast.walk(ast.parse(code)) if isinstance(node, ast.ImportFrom)
                       and (node.level, node.module) in {(2, '_shared'), (0, 'app.operations._shared')}]
            if not any(a.name == 'period_order_query' for node in imports for a in node.names):
                return None
            callers.append(path)
        if not callers:
            return None
        runner = ast.parse(_source(root, commit, 'backend/run_regression.py'))
        groups = next(ast.literal_eval(n.value) for n in runner.body if isinstance(n, ast.Assign)
                      and ast.unparse(n.targets[0]) == 'GROUPS')
        if not all(groups[name] for name in ('smoke', 'reporting', 'profit-allocation')):
            return None
        tests = set(groups['smoke'] + groups['reporting'] + groups['profit-allocation'])
        tests.update(p for group in groups.values() for p in group if Path(p).name.startswith('test_flow_'))
        tracked = subprocess.check_output(['git', 'ls-tree', '-rz', '--name-only', commit, '--', 'tests/backend'],
                                          cwd=root, timeout=15).decode().split('\0')
        tests.update(p for p in tracked if re.fullmatch(r'tests/backend/(unit|integration)/operations/reports/test_.*\.py', p))
        if not tests <= set(tracked) or not any('/operations/reports/' in p for p in tests):
            return None
        return {'tests': sorted(tests), 'callers': sorted(callers)}
    except (OSError, ValueError, KeyError, TypeError, SyntaxError, StopIteration, IndexError, subprocess.SubprocessError):
        return None


# 只登记已知业务入口。会话、授权中间件、跨域金额原语、路由和模型仍由全量规则处理。
MONEY_CHAIN = {
    'backend/app/operations/reports/' + name + '.py'
    for name in ('profit', 'analysis', 'monthly_pnl', 'daily_pnl', 'business_pnl', 'commission', 'monthly_details')
} | {
    'backend/app/business/profit_allocation/calculation.py',
    'backend/app/business/profit_allocation/listing.py',
    'backend/app/finance/cashflow/writes/create.py',
    'backend/app/finance/cashflow/writes/studio_validation.py',
}
ACCESS_CHAIN = {
    'frontend/src/settings/auth/LoginPage.tsx', 'frontend/src/settings/auth/ChangePasswordPage.tsx',
    'frontend/src/settings/users/roles/RolesPanel.tsx', 'frontend/src/settings/users/members/UsersPanel.tsx',
    'backend/app/settings/auth/account_validation.py', 'backend/app/settings/users/roles/reads.py',
}


def _module_contract(source):
    tree = ast.parse(source)
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            node.body = []
    return ast.dump(tree)


def critical_chain(root, base, commit, paths):
    """已登记的局部实现变更保留 P0，按业务链合并双端、跨模块及权限回归。"""
    sources = set(paths) & (MONEY_CHAIN | ACCESS_CHAIN)
    if not commit or not sources:
        return None
    money, access = bool(sources & MONEY_CHAIN), bool(sources & ACCESS_CHAIN)
    try:
        tracked = set(subprocess.check_output(
            ['git', 'ls-tree', '-rz', '--name-only', commit, '--', 'tests', 'backend/app', 'frontend'],
            cwd=root, timeout=15).decode().split('\0'))
        if not sources <= tracked or not all((root / p).is_file() for p in sources):
            return None
        for path in sources:
            before, after = (_source(root, rev, path) for rev in (base, commit))
            if (root / path).read_text(encoding='utf-8-sig') != after:
                return None
            if path.endswith('.py') and _module_contract(before) != _module_contract(after):
                return None
        runner = ast.parse(_source(root, commit, 'backend/run_regression.py'))
        groups = next(ast.literal_eval(n.value) for n in runner.body if isinstance(n, ast.Assign)
                      and ast.unparse(n.targets[0]) == 'GROUPS')
        names = {'smoke', 'auth'}
        domains = set()
        if money:
            names.update(('orders', 'installments', 'finance', 'reporting', 'profit-allocation'))
            domains.update(('finance', 'business', 'operations'))
        if access:
            domains.add('settings')
        if not all(groups[name] for name in names):
            return None
        server = {p for name in names for p in groups[name]}
        web = set()
        for path in tracked:
            parts = path.split('/')
            if len(parts) < 5:
                continue
            related = parts[3] in domains or bool(re.search(r'permission|roles?|auth|session|profit|payroll', path, re.I))
            if parts[1] == 'backend' and related and re.fullmatch(r'tests/backend/(unit|integration)/.+/test_\w+\.py', path):
                server.add(path)
            if (related or parts[3] == 'system') and re.fullmatch(r'tests/frontend/(unit|module)/.+\.test\.tsx?', path):
                web.add(path)
        if (not web or not server <= tracked or not all(any('/' + area + '/' in p for p in web) for area in domains)
                or not all((root / p).is_file() and not (root / p).is_symlink() for p in server | web | sources)):
            return None
        for path in set(paths) - sources - server - web:
            if path in {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION', 'docs/testing/测试用例库.csv'}:
                continue
            if not path.startswith('docs/') or not path.endswith(('.md', '.txt')):
                return None
        return dict(backend_paths=sorted(server), frontend_paths=sorted(web), scoped_sources=sorted(sources),
                    impact_scope='P0 ' + '、'.join(label for label, enabled in (
                        ('资金利润与分润', money), ('登录与权限', access)) if enabled) + '业务链')
    except (OSError, subprocess.SubprocessError, ValueError, SyntaxError, KeyError, TypeError, StopIteration):
        return None
