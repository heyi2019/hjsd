"""后端全量与选测的单文件通过记录。只在隔离的候选检出目录中解析依赖。"""
import ast
from collections import Counter
from functools import lru_cache
import json
import re
import runpy
import subprocess
import sys
from pathlib import Path


# 这些离线契约通过 subprocess、runpy 或读盘访问仓库，显式登记非 import 输入。
DEPLOY = ('deploy/', '.github/workflows/')
CONTRACTS = {
    'test_backup_scripts.py': DEPLOY + ('backend/scripts/',),
    'test_deploy_migration_contract.py': DEPLOY + ('backend/alembic', 'backend/migrations/'),
    'test_deploy_script_contract.py': DEPLOY + (
        'scripts/ops/auto_release.sh', 'scripts/ops/bump_version.sh', 'scripts/ops/ci_test_scope.py',
        'scripts/ops/release/release_record_fields.py', 'scripts/ops/release/release_reset_requested.py'),
    'test_image_retention.py': DEPLOY + ('scripts/ops/local_release.py', 'scripts/ops/production_drill_remote.sh'),
    'test_release_backup_contract.py': DEPLOY + (
        'backend/Dockerfile', 'scripts/ops/local_release', 'scripts/ops/production_drill_remote.sh',
        'scripts/ops/release/image_layers.py', 'scripts/ops/release/gate_preview.py',
        'scripts/ops/release/increment_inventory.py', 'scripts/ops/release/merge_increments.py',
        'scripts/ops/release/release_reset_requested.py'),
    'test_release_image_layers.py': ('scripts/ops/release/image_layers.py',),
}
# 这两个专项有应用启动和跨目录读盘，保留完整后端及其实际读取的部署、版本输入。
SYSTEM_READERS = {
    'tests/backend/unit/system/release/test_public_release_security.py': (
        'backend/', 'deploy/', 'frontend/nginx', 'frontend/security-headers.conf', 'frontend/Dockerfile'),
    'tests/backend/unit/system/test_settings.py': (
        'backend/', 'VERSION', 'frontend/H5/VERSION', 'frontend/package.json', 'package-lock.json',
        '.github/workflows/', 'docs/版本管理.md', 'scripts/ops/auto_release.sh', 'scripts/ops/bump_version.sh',
        'scripts/ops/changelog.sh', 'scripts/ops/release/release_record_fields.py',
        'scripts/ops/release/record_release_published.py'),
}
# API 契约读取前端会话和角色标签。三个契约均保留服务端、测试夹具和数据库输入。
SYSTEM_CONTRACTS = {
    'test_api_contract.py': ('backend/', 'tests/backend/integration/shared/',
                             'frontend/src/shared/state/session.tsx', 'frontend/src/shared/lib/labels.ts',
                             'frontend/src/settings/shared/permissionGroups.ts',
                             'frontend/src/settings/users/roles/rolePagePermissions.ts',
                             'frontend/src/settings/users/shared/permissionDependencies.ts'),
    'test_core_contract.py': ('backend/', 'tests/backend/integration/shared/'),
    'test_request_schema_contract.py': ('backend/', 'tests/backend/integration/shared/'),
}
# 这些专项只校验巡检工具、配置或文件清单，不消费已生成的性能报告正文。
PERFORMANCE_REPORT = (Path('docs') / '性能规范附件-性能报告.md').as_posix()
REPORT_INDEPENDENT = {'tests/backend/unit/system/' + suffix for suffix in (
    'release/test_public_release_security.py', 'release/test_release_gate_cache.py',
    'release/test_release_local_contract.py', 'test_settings.py',
    'testing/test_group_coverage.py', 'testing/test_manifest_parity.py',
)}


def report_inventory(tree):
    """只折叠普通文件正文，保留增删、文件类型和权限变化。"""
    entry = tree.get(PERFORMANCE_REPORT, '')
    if entry.startswith('100644 blob '):
        return {**tree, PERFORMANCE_REPORT: '100644 blob'}
    return tree


SCANS = {
    'test_db_channel.py': ('tests/backend/',),
    'test_promise_declaration.py': ('tests/', 'docs/testing/', 'frontend/', 'backend/'),
    'test_group_coverage.py': ('tests/', 'docs/', 'backend/', 'frontend/', 'scripts/', '.github/'),
}
RUNTIME = ('backend/requirements', 'backend/alembic', 'backend/migrations/', 'backend/scripts/',
           'backend/run_regression.py', 'scripts/ops/test-local', 'scripts/ops/release/backend_evidence.py',
           'scripts/ops/release/file_evidence.py', 'tests/manifest.json')
# 已审查的非 import 输入。仅限下列入口，其他动态读盘、导入及脚本仍保留整树校验。
ATTACHMENTS = ('backend/app/settings/attachments/', 'backend/app/finance/reconciliation/')
AI_TRANSPORT = ('backend/app/shared/ai/', 'backend/app/workbench/ai_finder/', 'backend/app/settings/ai_configuration/')
DYNAMIC_INPUTS = {
    # 只登记已检查过的读盘、外部命令与动态导入。静态引用仍由 imports 展开。
    **{f'{kind}/customers/wechat/test_{name}.py': ('desktop/customers/', 'backend/app/customers/wechat/')
       for kind, names in [('unit', ('auto_sync', 'collector', 'ensure_wechat_followups', 'login_session',
                                     'sync_checkpoint', 'web_controller')),
                           ('integration', ('wechat_collector_bridge', 'wechat_followups'))] for name in names},
    **{f'integration/workbench/weibo_publisher/test_weibo_{name}.py':
       ('backend/app/workbench/weibo_publisher/', 'desktop/workbench/weibo_publisher/')
       for name in ('assistant', 'commands', 'state')},
    **{f'integration/workbench/ai_finder/test_ai_finder_{name}.py': AI_TRANSPORT
       for name in ('evaluation', 'glossary', 'training')},
    'integration/shared/test_openai_network_transport.py': AI_TRANSPORT,
    'integration/settings/ai_configuration/test_ai_configuration.py': AI_TRANSPORT,
    'integration/workbench/artwork/test_artwork.py': ('backend/app/workbench/artwork/', 'tests/fixtures/artwork/', 'docs/AI作图/'),
    'integration/business/shared/order_detail/test_order_execution_cashflows.py':
        ('backend/scripts/maintenance/backfill_event_cashflow_order_id.py',),
    'integration/settings/attachments/test_attachments_contract.py': (*ATTACHMENTS, 'backend/alembic/'),
    'integration/settings/attachments/test_attachments_service.py': ATTACHMENTS,
    'integration/settings/field_definitions/test_game_types.py': ('backend/alembic/',),
    'integration/settings/options/test_business_dictionary_contract.py': ('frontend/src/shared/lib/labels.ts',),
    'integration/settings/users/test_auth_teams.py': ('backend/app/settings/users/', 'desktop/'),
    'integration/finance/cashflow/test_cashflow_proof_attachments.py': ATTACHMENTS,
    'integration/finance/cashflow/test_cashflow_totals.py': ATTACHMENTS,
    'integration/finance/shared/test_finance_router_contract.py': ATTACHMENTS,
    'unit/finance/shared/test_finance_boundaries.py': ATTACHMENTS,
    'integration/system/migrations/test_migration.py': ('backend/', 'scripts/ops/production_drill_remote.sh'),
    'integration/system/migrations/test_migration_finance_profit.py': ('backend/',),
    'integration/system/test_ratelimit.py': ('backend/app/core/', 'backend/app/settings/auth/'),
    'integration/settings/field_definitions/test_foundation_order_types_service.py': ('frontend/src/shared/lib/labels.ts',),
    'unit/settings/lists/test_list_scope_ui_parity.py': ('frontend/src/', 'frontend/H5/'),
    'unit/customers/wechat/test_openai_network.py': ('desktop/', 'backend/app/customers/wechat/'),
    'unit/customers/wechat/test_web_bridge.py': ('desktop/', 'backend/app/customers/wechat/'),
    'unit/customers/wechat/test_wechat_image_v2.py': ('desktop/', 'backend/app/customers/wechat/'),
    'unit/customers/wechat/test_wechat_deepseek.py': ('backend/app/customers/wechat/',),
    'integration/workbench/ai_finder/test_ai_finder_native_filters.py': ('backend/app/workbench/ai_finder/',),
    'integration/workbench/ai_finder/test_ai_finder_detail_review.py': ('backend/app/workbench/ai_finder/',),
}
PURE_SYSTEM = {'tests/backend/unit/system/test_money.py', 'tests/backend/unit/system/test_state_machine.py'}
DYNAMIC = {'run_path', 'run_module', 'open', 'read_text', 'read_bytes', 'glob', 'rglob', 'iterdir',
           'import_module', '__import__', 'spec_from_file_location', 'exec', 'eval', 'run', 'Popen',
           'check_call', 'check_output', 'getfixturevalue'}


_store = runpy.run_path(str(Path(__file__).with_name('evidence_store.py')))
digest = _store['digest']
EvidenceHistory = _store['EvidenceHistory']
locked = _store['locked']


RUNNER = 'backend/run_regression.py'
EVIDENCE = {'scripts/ops/release/backend_evidence.py', 'scripts/ops/release/file_evidence.py'}


def ci_contract(source):
    """仅剔除 ci 不执行的 changed 分支及其专用声明，保留收集、参数和实际执行逻辑。"""
    tree = ast.parse(source)
    body = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef):
            if node.name in {'_is_document', 'is_structural_change', 'structural_change_reason'} and not node.decorator_list:
                continue
            if node.name == 'main':
                node.body = [stmt for stmt in node.body if not (
                    isinstance(stmt, ast.If) and not stmt.orelse
                    and ast.unparse(stmt.test) == "args.group == 'changed'")]
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if node.targets[0].id in {'PR_TEMPLATE', 'DOCUMENT_CONTRACT', 'NON_STRUCTURAL_FILES'}:
                ast.literal_eval(node.value)
                continue
        body.append(node)
    tree.body = body
    # 专用声明若进入其他执行路径，就不能再按仅选测改动处理。
    reserved = {'_is_document', 'is_structural_change', 'structural_change_reason',
                'PR_TEMPLATE', 'DOCUMENT_CONTRACT', 'NON_STRUCTURAL_FILES'}
    if any(isinstance(node, ast.Name) and node.id in reserved for node in ast.walk(tree)):
        return ast.dump(ast.parse(source))
    return ast.dump(tree)


CHECKS = 'backend/scripts/checks/'
MIGRATION_ENV = _store['MIGRATION_ENV']
PERFORMANCE_SERVER = 'backend/scripts/performance_server.py'
PERFORMANCE_SEED = 'backend/scripts/performance_seed.py'
PRIORITY = 'tests/config/case_priority.py'
SELECTORS = ('tests/config/catalog.py', 'tests/config/change_impact.py')


def runtime_inputs(root, tree, identity):
    full = identity[0] == '后端全量'
    common = {p: v for p, v in tree.items()
              if '/' not in p or p.startswith(RUNTIME)
              or Path(p).name in ('pytest.ini', 'pyproject.toml', 'setup.cfg')
              or p.startswith('tests/config/') and p.endswith('.py')}
    if full:
        # 证据算法由缓存格式版本隔离；依赖它的契约测试仍使用完整源码。
        for name in EVIDENCE:
            common.pop(name, None)
        if RUNNER in tree:
            common[RUNNER] = ci_contract((root / RUNNER).read_bytes())
        if 'scripts/ops/release/warm_scheduler.py' in tree:
            common['scripts/ops/release/warm_scheduler.py'] = tree['scripts/ops/release/warm_scheduler.py']
    # 清单生成和独立性能采集不改变 pytest 的执行。未登记的配置仍是公共输入。
    for name in (PRIORITY, *SELECTORS, PERFORMANCE_SERVER, PERFORMANCE_SEED, MIGRATION_ENV):
        common.pop(name, None)
    # 静态门禁独立执行。读取门禁源码的测试仍核对导入图和读盘范围。
    for path in tuple(common):
        if path.startswith(CHECKS):
            common.pop(path)
    common.pop('AGENTS.md', None)
    return common


def runtime_digest(root, tree, identity):
    return digest([identity, runtime_inputs(root, tree, identity)])


def check_history(root, commit, tree):
    """只重建历史静态检查目录，不能借用旧命令、运行环境或业务源码。"""
    current = {p: v for p, v in tree.items() if p.startswith(CHECKS)}
    snapshots = [current] if current else []
    if not current or not (root / '.git').exists():
        return snapshots
    try:
        changes = subprocess.check_output(
            ['git', 'log', '--first-parent', '--format=%H', f'-{EvidenceHistory.limit}', commit, '--', CHECKS],
            cwd=root, text=True, timeout=10, stderr=subprocess.DEVNULL)
        for sha in changes.splitlines():
            rows = subprocess.check_output(['git', 'ls-tree', '-rz', sha + '^', '--', CHECKS],
                                           cwd=root, text=True, timeout=10, stderr=subprocess.DEVNULL)
            prior = {p: meta for row in rows.split('\0') if row for meta, p in [row.split('\t', 1)]}
            if prior and prior not in snapshots and all(v.startswith('100644 blob ') for v in prior.values()):
                snapshots.append(prior)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return snapshots


def isolate_migrations(root, tree, identity, neutral, keys, aliases, migration_versions=(), checks=()):
    """只有静态闭包明确的离线单元可省略迁移版本；旧键仍须逐一匹配。"""
    versions = ('backend/alembic/squashed_versions/', 'backend/alembic/versions/', 'backend/migrations/',
                'backend/scripts/maintenance/', 'backend/scripts/checks/')
    common = runtime_inputs(root, tree, identity)
    reduced = {p: value for p, value in common.items() if not p.startswith(versions)}
    mapping = {}
    for env in {identity[1], neutral} - {None}:
        current = [identity[0], env, *identity[2:]]
        old = digest([current, common])
        new = digest([current, reduced, 'offline-unit'])
        mapping[old] = new
        previous = {p: v for p, v in common.items() if not p.startswith(versions[:3])}
        aliases[new] = {old, digest([current, previous, 'offline-unit']), *aliases.get(old, ())}
        aliases[new].update(digest([current, {**previous, **group}, 'offline-unit']) for group in checks)
        for oid in migration_versions:
            aliases[new].add(digest([current, {**reduced, MIGRATION_ENV: oid}, 'offline-unit']))
    for path, inputs in keys.items():
        if not path.startswith('tests/backend/unit/') or set(inputs) != {'环境或运行配置', '测试文件', '引用依赖'}:
            continue
        if path.startswith('tests/backend/unit/system/') and path not in PURE_SYSTEM:
            continue
        if inputs['环境或运行配置'] in mapping:
            keys[path] = {**inputs, '环境或运行配置': mapping[inputs['环境或运行配置']]}


def performance_versions(root, tree, commit):
    """回查旧键中误计入 pytest 环境和数据库夹具的巡检入口，只接受 Git 普通文件。"""
    current = tree.get(PERFORMANCE_SERVER, '')
    if not current.startswith('100644 blob '):
        return ()
    versions = {current}
    try:
        rows = subprocess.check_output(
            ['git', 'log', '--first-parent', '--raw', '--no-abbrev', '--format=', '-3',
             commit, '--', PERFORMANCE_SERVER], cwd=root, timeout=10, text=True, stderr=subprocess.DEVNULL)
        for row in rows.splitlines():
            if row.startswith(':100644 100644 ') and row.endswith('\t' + PERFORMANCE_SERVER):
                versions.add('100644 blob ' + row.split()[2])
    except (OSError, subprocess.SubprocessError):
        pass
    return sorted(versions)


def runtime_aliases(root, tree, commit, identity, neutral, previous=(), *, parent=None, performance=(), migration_versions=(), checks=()):
    """仅重建旧格式的公共输入，命令、环境和每个测试的实际依赖仍须匹配。"""
    common = runtime_inputs(root, tree, identity)
    # 只使用同一棵树中实际存在的一组配置，不拼接不同版本的文件。
    snapshots = [tree]
    if parent and all((p in parent) == (p in tree) for p in SELECTORS):
        snapshots.append(parent)
    selectors = [{p: snapshot[p] for p in SELECTORS if p in snapshot} for snapshot in snapshots]
    versions = {tree.get('AGENTS.md')}
    if (root / '.git').exists():
        try:
            rows = subprocess.check_output(
                ['git', 'log', '--first-parent', '--raw', '--no-abbrev', '--format=', '-4',
                 commit, '--', 'AGENTS.md'], cwd=root, timeout=10, text=True, stderr=subprocess.DEVNULL)
            for row in rows.splitlines():
                if row.startswith(':100644 ') and row.endswith('\tAGENTS.md'):
                    versions.add('100644 blob ' + row.split()[2])
        except (OSError, subprocess.SubprocessError):
            pass
    result = {}
    for env in dict.fromkeys([identity[1], neutral, *previous]):
        if env is None:
            continue
        current = [identity[0], env, *identity[2:]]
        aliases = {digest([current, {**common, 'AGENTS.md': oid}]) for oid in versions if oid}
        aliases.update(digest([current, {**common, **inputs}]) for inputs in selectors if inputs)
        aliases.update(digest([current, {**common, **group}]) for group in checks)
        if PERFORMANCE_SEED in tree:
            aliases.add(digest([current, {**common, PERFORMANCE_SEED: tree[PERFORMANCE_SEED]}]))
        aliases.update(digest([current, {**common, PERFORMANCE_SERVER: oid}]) for oid in performance)
        aliases.update(digest([current, {**common, MIGRATION_ENV: oid}]) for oid in migration_versions)
        # 选测调度器源码不是业务运行环境。仅回查真实父树，导入或读取它的专项仍核对文件指纹。
        if identity[0] == '后端选测' and parent and all(
                t.get(p, '').startswith('100644 blob ') for t in (tree, parent) for p in EVIDENCE):
            aliases.add(digest([current, {**common, **{p: parent[p] for p in EVIDENCE}}]))
        result[digest([current, common])] = aliases
    return result


def legacy_runtimes(root, tree, commit, identity, legacy, previous=()):
    """旧格式把分级表放入公共键。只替换这一项，其余环境、命令与逐文件依赖须完全匹配。"""
    common = runtime_inputs(root, tree, identity)
    identities = [identity]
    if legacy and legacy != identity[1]:
        identities.append([identity[0], legacy, *identity[2:]])
    identities.extend([identity[0], env, *identity[2:]] for env in previous)
    result = {digest([item, common]) for item in identities}
    if PRIORITY not in tree:
        return result
    versions = {tree[PRIORITY]}
    if (root / '.git').exists():
        def git(*args):
            return subprocess.check_output(['git', *args], cwd=root, text=True, timeout=10,
                                           stderr=subprocess.DEVNULL).splitlines()
        try:
            for rev in git('log', '--first-parent', '-4', '--format=%H', commit, '--', PRIORITY):
                for row in git('ls-tree', rev, '--', PRIORITY):
                    versions.add(row.split('\t', 1)[0])
        except (OSError, subprocess.SubprocessError):
            pass  # 无历史时只核对当前树。
    result.update(digest([item, {**common, PRIORITY: version}]) for item in identities for version in versions)
    return result


CLOCKS = {'today', 'now', 'utcnow', 'now_second', 'current_date', 'current_timestamp',
          'localtime', 'gmtime', 'ctime', 'getfixturevalue', '__import__',
          'import_module', 'exec', 'eval'}


def calendar_calls(parsed, path):
    # 结果库写入时间不影响测试。业务夹具仍须检查。
    nodes = [n for n in parsed.body if not (
        path == 'tests/backend/conftest.py' and isinstance(n, ast.FunctionDef)
        and n.name in {'pytest_sessionstart', 'pytest_sessionfinish'})]
    # ORM 自动时间戳及审计写入本身不按自然日分支。
    if path == 'backend/app/core/time.py':
        nodes = [n for n in nodes if getattr(n, 'name', '') != 'now_second']
    ignored = {n.value for n in ast.walk(parsed) if isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)}
    if path.startswith('backend/app/'):
        for n in ast.walk(parsed):
            if isinstance(n, ast.keyword) and n.arg in ('server_default', 'occurred_at', 'posted_at'):
                if ast.unparse(n.value) in ('func.now()', 'text(\'CURRENT_TIMESTAMP\')', 'now_second()',
                                            'occurred_at or now_second()'):
                    ignored.update(ast.walk(n.value))
    aliases = {a.asname: a.name for stmt in ast.walk(parsed) if isinstance(stmt, ast.ImportFrom)
               for a in stmt.names if a.asname}
    # 对已知 ORM 模型取列不等同于反射调用模块函数。
    module_aliases = {a.asname or a.name.split('.')[0] for stmt in ast.walk(parsed)
                      if isinstance(stmt, (ast.Import, ast.ImportFrom))
                      if not (isinstance(stmt, ast.ImportFrom) and (stmt.module or '').startswith('app.domain.'))
                      for a in stmt.names}
    # 明确绑定到外部包的属性不是业务模块的再导出。局部遮蔽或重复绑定时保留保守判断。
    packages = {a.asname or a.name for n in parsed.body if isinstance(n, ast.Import)
                for a in n.names if a.name == 'sqlalchemy' or a.name in sys.stdlib_module_names}
    if packages:
        counts = Counter(a.asname or a.name.split('.')[0] for a in ast.walk(parsed) if isinstance(a, ast.alias))
        shadowed = {n.id for n in ast.walk(parsed) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}
        shadowed.update(n.arg for n in ast.walk(parsed) if isinstance(n, ast.arg))
        shadowed.update(n.name for n in ast.walk(parsed) if isinstance(n, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)))
        module_aliases -= {name for name in packages if counts[name] == 1 and name not in shadowed}
    direct = {n.func: n for n in ast.walk(parsed) if isinstance(n, ast.Call)}
    calls = {'': set()}
    for stmt in nodes:
        if isinstance(stmt, ast.If) and ast.unparse(stmt.test) == "__name__ == '__main__'":
            continue
        owner = stmt.name if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) else ''
        refs = calls.setdefault(owner, set())
        if owner and any('autouse' in ast.unparse(dec) for dec in stmt.decorator_list):
            calls[''].add(owner)
        for dec in getattr(stmt, 'decorator_list', ()):
            if isinstance(dec, ast.Call) and ast.unparse(dec.func) in ('fixture', 'pytest.fixture'):
                if any(k.arg in ('name', 'autouse', None) for k in dec.keywords):
                    calls[''].add(owner)
        if owner.startswith('pytest_'):
            calls[''].add(owner)
        for n in ast.walk(stmt):
            if n in ignored:
                continue
            if isinstance(n, (ast.Name, ast.Attribute)) and not isinstance(n.ctx, ast.Load):
                continue
            if isinstance(n, (ast.Name, ast.Attribute, ast.arg)):
                name = n.id if isinstance(n, ast.Name) else n.attr if isinstance(n, ast.Attribute) else n.arg
                refs.add(name)
                if isinstance(n, ast.Attribute):
                    base = n.value
                    while isinstance(base, ast.Attribute):
                        base = base.value
                    if isinstance(base, ast.Name) and base.id in module_aliases:
                        refs.add('@' + name)
                if name in aliases:
                    refs.add(aliases[name])
                if not isinstance(n, ast.arg):
                    target = aliases.get(name, name)
                    call = direct.get(n)
                    if call is None or any(k.arg is None for k in call.keywords):
                        refs.add('!escape:' + target)
                    else:
                        refs.update('!kw:' + target + ':' + k.arg for k in call.keywords)
            if isinstance(n, ast.Call):
                name = getattr(n.func, 'attr', getattr(n.func, 'id', ''))
                if name == '__import__' and n.args and isinstance(n.args[0], ast.Constant) and n.args[0].value == 'time':
                    continue
                if name == 'eval' and ast.unparse(n.func) == 'self._redis.eval':
                    continue
                if name in ('getfixturevalue', 'usefixtures'):
                    if not n.args or n.keywords:
                        refs.add('<dynamic>')
                    for arg in n.args:
                        refs.add(arg.value if isinstance(arg, ast.Constant) and isinstance(arg.value, str) else '<dynamic>')
                if name == 'parametrize' and any(k.arg == 'indirect' for k in n.keywords):
                    refs.add('<dynamic>')
                if name in ('globals', 'eval', 'exec', '__import__', 'import_module'):
                    refs.add('<dynamic>')
                if name in ('getattr', 'setattr', 'hasattr', 'delattr') and len(n.args) >= 2:
                    attr = n.args[1]
                    if isinstance(attr, ast.Constant) and isinstance(attr.value, str):
                        refs.update((attr.value, '@' + attr.value, '!escape:' + attr.value))
                    elif isinstance(n.args[0], ast.Name) and n.args[0].id in module_aliases:
                        refs.add('<dynamic>')
                if name in ('fromtimestamp', 'utcfromtimestamp', 'strftime') and any(
                        isinstance(arg, ast.Call) and getattr(arg.func, 'attr', getattr(arg.func, 'id', ''))
                        in ('time', 'time_ns') for arg in ast.walk(n)):
                    refs.add('<clock>')
                if aliases.get(name, name) in CLOCKS:
                    refs.add('<clock>')
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value.startswith('app.'):
                last = n.value.rsplit('.', 1)[-1]
                refs.update((last, '@' + last))
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and any(
                    term in n.value.lower() for term in ('current_date', 'current_timestamp', 'now()', 'clock_timestamp(')):
                refs.add('<clock>')
    return calls


def requests_in(parsed):
    """还原请求动词及路径段，保留 f-string 参数占位。无法解析的客户端走当日校验。"""
    parents = {child: n for n in ast.walk(parsed) for child in ast.iter_child_nodes(n)}
    requests = set()
    for n, parent in parents.items():
        if isinstance(n, ast.JoinedStr):
            url = ''.join(part.value if isinstance(part, ast.Constant) else '{}' for part in n.values)
        elif isinstance(n, ast.Constant) and isinstance(n.value, str) and not isinstance(parent, ast.JoinedStr):
            url = n.value
        else:
            continue
        if url.startswith('/api/'):
            method = getattr(parent.func, 'attr', '') if isinstance(parent, ast.Call) else ''
            verb = method if method in ('get', 'post', 'put', 'patch', 'delete') else ''
            requests.add((verb, url[5:].split('?')[0].strip('/')))
    return requests


def case_requests(stmt):
    """按所属函数收集可能执行的请求。未知方法或动态路径不能借用同文件其他请求的证明。"""
    urls = requests_in(ast.Module(body=[stmt], type_ignores=[]))
    for node in ast.walk(stmt):
        if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
            continue
        method = node.func.attr
        receiver = getattr(node.func.value, 'id', getattr(node.func.value, 'attr', ''))
        if not receiver.endswith('client') or method not in (
                'get', 'put', 'patch', 'post', 'delete', 'request', 'head', 'options', 'send'):
            continue
        arg = node.args[0] if node.args else None
        if isinstance(arg, ast.JoinedStr) and arg.values:
            arg = arg.values[0]
        if not isinstance(arg, ast.Constant) or not str(arg.value).startswith('/api/'):
            urls.add(('', ''))
    return urls


def optional_branch(old, new):
    """仅折叠新增的、默认 None 的关键字参数。旧入口的签名和整个函数体须逐节点一致。"""
    args = new.args
    if (len(args.kwonlyargs) != len(old.args.kwonlyargs) + 1 or args.kwarg
            or not isinstance(args.kw_defaults[-1], ast.Constant) or args.kw_defaults[-1].value is not None
            or args.kwonlyargs[-1].annotation is not None):
        return None
    param = args.kwonlyargs[-1].arg
    if any(isinstance(n, ast.Name) and n.id == param or isinstance(n, ast.Call)
           and getattr(n.func, 'id', '') in ('locals', 'vars', 'eval', 'exec') for n in ast.walk(old)):
        return None
    # 即使旧路径不执行，新增赋值也可能改变名字的局部绑定，yield 会改变整个函数类型。
    def stores(func):
        return {n.id for n in ast.walk(func) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}
    if stores(old) != stores(new) or any(isinstance(n, (
            ast.Yield, ast.YieldFrom, ast.Global, ast.Nonlocal, ast.Import, ast.ImportFrom,
            ast.ClassDef, ast.ExceptHandler, ast.Match, ast.Delete, ast.FunctionDef, ast.AsyncFunctionDef))
            for stmt in new.body for n in ast.walk(stmt)):
        return None
    reduced = ast.parse(ast.unparse(new)).body[0]
    reduced.args.kwonlyargs.pop()
    reduced.args.kw_defaults.pop()
    body = []
    for stmt in reduced.body:
        if isinstance(stmt, ast.If) and ast.unparse(stmt.test) in (param + ' is None', param + ' is not None'):
            branch = stmt.body if isinstance(stmt.test.ops[0], ast.Is) else stmt.orelse
            body.extend(branch)
            if branch and isinstance(branch[-1], ast.Return):
                break
        else:
            body.append(stmt)
    reduced.body = body
    return param if ast.dump(reduced) == ast.dump(old) else None


def stable_get_route(module, imports, before, after, bindings):
    """只放行已注册的 FastAPI GET 正文。路由、参数、依赖和响应契约必须原样保留。"""
    if (not before or type(before) is not type(after) or imports.get('APIRouter') != (0, 'fastapi')
            or len(after.decorator_list) != 1):
        return False
    decorator = after.decorator_list[0]
    if not (isinstance(decorator, ast.Call) and isinstance(decorator.func, ast.Attribute)
            and decorator.func.attr == 'get' and isinstance(decorator.func.value, ast.Name)
            and len(decorator.args) == 1 and isinstance(decorator.args[0], ast.Constant)
            and isinstance(decorator.args[0].value, str)):
        return False
    router = decorator.func.value.id
    assignments = [stmt for stmt in module.body if isinstance(stmt, ast.Assign)
                   and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name)
                   and stmt.targets[0].id == router]
    if len(assignments) != 1:
        return False
    # 拒绝路由器或构造器被重新绑定的模块，避免把自定义装饰器误当作 FastAPI。
    for node in ast.walk(module):
        if node is assignments[0].targets[0]:
            continue
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store) and node.id in {router, 'APIRouter'}:
            return False
        if isinstance(node, ast.alias) and (node.asname or node.name) in (router, '*'):
            return False
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name in {router, 'APIRouter'}:
            return False
    value = assignments[0].value
    if not (isinstance(value, ast.Call) and isinstance(value.func, ast.Name) and value.func.id == 'APIRouter'):
        return False

    def contract(node):
        return type(node)(**{**dict(ast.iter_fields(node)), 'body': []})

    signature = contract(after)
    return (ast.dump(contract(before)) == ast.dump(signature)
            and not any(isinstance(n, ast.Name) and n.id in bindings for n in ast.walk(signature)))


def changed_functions(before, after, *, routes=False):
    """只认可普通函数体变化。返回 None 表示文件仍须整体校验。"""
    def split(source):
        module, functions, imports = [], {}, {}
        parsed = ast.parse(source)
        for node in parsed.body:
            if isinstance(node, ast.ImportFrom) and all(
                    not a.asname and a.name != '*' for a in node.names):
                # 同一模块只增减导入符号时，仍核对所有未修改代码实际使用的绑定。
                external = node.module in ('collections.abc', 'sqlalchemy', 'sqlalchemy.orm',
                                           'sqlalchemy.dialects.postgresql') and not node.level
                if not external:
                    module.append((node.level, node.module))
                for alias in node.names:
                    if alias.name in imports:
                        raise ValueError('重复导入绑定')
                    imports[alias.name] = (node.level, node.module)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if node.name in functions:
                    raise ValueError('重复函数定义')
                functions[node.name] = node
            else:
                module.append(ast.dump(node))
        return parsed, module, functions, imports

    previous, old_module, old, old_imports = split(before)
    current, new_module, new, new_imports = split(after)
    if old_module != new_module or not old.keys() <= new.keys():
        return None
    changed = {name for name, node in new.items() if name not in old or ast.dump(old[name]) != ast.dump(node)}
    bindings = {name for name in old_imports.keys() | new_imports.keys()
                if old_imports.get(name) != new_imports.get(name)}
    for parsed in (previous, current):
        for stmt in parsed.body:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)) and stmt.name in changed:
                continue
            if bindings and any(isinstance(n, ast.Name) and n.id in bindings for n in ast.walk(stmt)):
                return None
    def stable_cache(parsed, imports, func):
        # functools.cache 只包装函数，不调用正文。拒绝同名重绑定、装饰器及签名变化。
        if imports.get('cache') != (0, 'functools') or len(func.decorator_list) != 1:
            return False
        if not isinstance(func.decorator_list[0], ast.Name) or func.decorator_list[0].id != 'cache':
            return False
        for stmt in parsed.body:
            if isinstance(stmt, ast.ImportFrom) and stmt.module == 'functools' and not stmt.level and any(
                    a.name == 'cache' and not a.asname for a in stmt.names):
                continue
            if any(isinstance(n, ast.Name) and n.id == 'cache' and not isinstance(n.ctx, ast.Load)
                   or isinstance(n, ast.alias) and (n.asname or n.name.split('.')[0]) in ('cache', '*')
                   or getattr(n, 'name', None) == 'cache' for n in ast.walk(stmt)):
                return False
        return True

    for name in changed:
        if routes and stable_get_route(current, new_imports, old.get(name), new[name], bindings):
            continue
        cached = (name in old and stable_cache(previous, old_imports, old[name])
                  and stable_cache(current, new_imports, new[name])
                  and ast.dump(old[name].args) == ast.dump(new[name].args))
        for node in (old.get(name), new[name]):
            if node is None:
                continue
            if (node.decorator_list and not cached) or any(isinstance(n, ast.Call) for param in (
                    *node.args.defaults, *node.args.kw_defaults, node.returns,
                    *(a.annotation for a in [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]))
                    if param for n in ast.walk(param)):
                return None
    for name in changed.copy() & old.keys():
        param = optional_branch(old[name], new[name])
        if param:
            changed.remove(name)
            changed.update(('!kw:' + name + ':' + param, '!escape:' + name))
    return changed, bindings


def method_changes(before, after):
    """只拆解普通类和数据类。字段、注册、描述符和特殊方法变化仍扩大复测。"""
    def methods(module):
        found = {}
        for cls in module.body:
            if not isinstance(cls, ast.ClassDef) or cls.bases or cls.keywords:
                continue
            if cls.decorator_list and [ast.unparse(d) for d in cls.decorator_list] != ['dataclass']:
                continue
            for node in cls.body:
                if (not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                        or node.decorator_list or node.name.startswith('__')):
                    continue
                key = cls.name, node.name
                if key in found:
                    raise ValueError('同名方法无法确定实际绑定')
                found[key] = node
        return found

    left, right = ast.parse(before), ast.parse(after)
    old, new = methods(left), methods(right)
    if old.keys() != new.keys():
        return None
    changed = set()
    for key, original in old.items():
        current = new[key]
        if ast.dump(original) == ast.dump(current):
            continue
        # 类名和方法名共同失效。只允许增加简单的、默认 None 的关键字参数。
        changed.update(key)
        args = current.args
        if len(args.kwonlyargs) == len(original.args.kwonlyargs) + 1:
            default = args.kw_defaults.pop()
            param = args.kwonlyargs.pop()
            if not isinstance(default, ast.Constant) or default.value is not None:
                return None
            if param.annotation and any(not isinstance(n, (
                    ast.Name, ast.Load, ast.Constant, ast.Tuple, ast.Subscript, ast.BinOp, ast.BitOr
            )) for n in ast.walk(param.annotation)):
                return None
        original.body = current.body = [ast.Pass()]
    if not changed:
        return None
    changes = changed_functions(ast.unparse(left), ast.unparse(right))
    return (changes[0] | changed, changes[1]) if changes else None


def permission_delta(before, after):
    """仅用于有轨迹的逐条回查。路由、依赖工厂及函数体须完全相同。"""
    def split(source):
        module = ast.parse(source)
        imports = {(node.module, alias.name) for node in module.body
                   if isinstance(node, ast.ImportFrom) and not node.level
                   for alias in node.names if not alias.asname}
        if not {('fastapi', 'APIRouter'), ('app.settings.auth.session', 'require_permissions')} <= imports:
            return ast.dump(module), {}
        prefix = None
        grants = {}
        for node in module.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and ast.unparse(node.targets[0]) == 'router':
                call = node.value
                if isinstance(call, ast.Call) and ast.unparse(call.func) == 'APIRouter':
                    prefix = next((k.value.value for k in call.keywords if k.arg == 'prefix'
                                   and isinstance(k.value, ast.Constant)), None)
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or len(node.decorator_list) != 1:
                continue
            dec = node.decorator_list[0]
            if not (isinstance(dec, ast.Call) and ast.unparse(dec.func) == 'router.post'
                    and len(dec.args) == 1 and isinstance(dec.args[0], ast.Constant)
                    and isinstance(dec.args[0].value, str) and isinstance(prefix, str) and prefix.startswith('/')):
                continue
            for default in node.args.defaults:
                if (isinstance(default, ast.Call) and ast.unparse(default.func) == 'require_permissions'
                        and default.args and not default.keywords and all(isinstance(a, ast.Constant)
                        and isinstance(a.value, str) and a.value for a in default.args)):
                    key = (node.name, 'route::/api' + prefix + dec.args[0].value)
                    if key in grants:
                        raise ValueError('重复授权依赖')
                    grants[key] = ast.dump(default)
                    default.args = []
        return ast.dump(module), grants

    left, old = split(before)
    right, new = split(after)
    if left == right and old.keys() == new.keys():
        changed = [key for key in new if old[key] != new[key]]
        if len(changed) == 1:
            return set(changed[0]), set()
    return None


def business_history(root, commit, origins=()):
    """队列可跨多次提交。只取历史业务与夹具对象，不回退其他运行输入。"""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, stderr=subprocess.DEVNULL,
                                       timeout=10, text=True)
    paths = ['backend/app', ':(glob)tests/backend/**/conftest.py']
    snapshots = []
    try:
        revisions = git('log', '--first-parent', f'-{EvidenceHistory.limit}', '--format=%H', commit, '--', *paths)
        bases = []
        for origin in sorted(set(origins)):
            if re.fullmatch('[0-9a-f]{40}', origin) and subprocess.run(
                    ['git', 'merge-base', '--is-ancestor', origin, commit], cwd=root,
                    stderr=subprocess.DEVNULL, timeout=10).returncode == 0:
                bases.append(origin)
        bases.extend(rev + '^' for rev in revisions.splitlines())
        for base in bases:
            diff = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', base, commit, '--', *paths)
            fields = diff.rstrip('\0').split('\0') if diff else []
            prior = {}
            for meta, path in zip(fields[::2], fields[1::2], strict=True):
                mode, current, old, _, status = meta.split()
                if (mode, current, status) != (':100644', '100644', 'M'):
                    prior.clear()  # 本次候选存在增删，无法确定导入解析。
                    break
                prior[path] = '100644 blob ' + old
            if prior and prior not in snapshots:
                snapshots.append(prior)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return snapshots


def fixture_delta(before, after):
    """只允许具名的普通 pytest 夹具正文变化。签名、注册、钩子及模块代码必须一致。"""
    def split(source):
        parsed = ast.parse(source)
        bodies = {}
        for node in parsed.body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or len(node.decorator_list) != 1:
                continue
            dec = node.decorator_list[0]
            if isinstance(dec, ast.Call):
                if dec.args or any(k.arg != 'scope' or not isinstance(k.value, ast.Constant) for k in dec.keywords):
                    continue
                dec = dec.func
            if ast.unparse(dec) != 'pytest.fixture' or node.name in bodies:
                continue
            bodies[node.name] = [ast.dump(stmt) for stmt in node.body]
            node.body = []
        return ast.dump(parsed), bodies
    old, left = split(before)
    new, right = split(after)
    if old != new or left.keys() != right.keys():
        return None
    return {name for name in left if left[name] != right[name]}, set()


ENUM_MODULE = 'backend/app/domain/enums.py'


def added_enum_members(before, after):
    """仅允许 StrEnum 追加同名字符串成员；改值、别名、删除和模块逻辑变动都不折抵。"""
    previous, current = ast.parse(before), ast.parse(after)
    if len(previous.body) != len(current.body):
        return {}
    names = {}
    for old, new in zip(previous.body, current.body):
        if ast.dump(old) == ast.dump(new):
            continue
        if not (isinstance(old, ast.ClassDef) and isinstance(new, ast.ClassDef)
                and [ast.unparse(base) for base in old.bases] == ['StrEnum'] and not old.decorator_list):
            return {}
        existing = {n.id for n in ast.walk(old) if isinstance(n, ast.Name)}
        stable = {stmt.targets[0].id for stmt in old.body if isinstance(stmt, ast.Assign)
                  and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name)
                  and isinstance(stmt.value, ast.Constant) and stmt.value.value == stmt.targets[0].id}
        # auto()、自定义构造或别名可能使新增成员改变旧值。
        if any(not (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant)
                    and isinstance(stmt.value.value, str)) and not (
                isinstance(stmt, ast.Assign) and len(stmt.targets) == 1
                and isinstance(stmt.targets[0], ast.Name) and stmt.targets[0].id in stable)
               for stmt in old.body):
            return {}
        retained = []
        for stmt in new.body:
            if (isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name)
                    and stmt.targets[0].id.isupper() and stmt.targets[0].id not in existing
                    and isinstance(stmt.value, ast.Constant) and stmt.value.value == stmt.targets[0].id):
                names[new.name] = stable
                existing.add(stmt.targets[0].id)
            else:
                retained.append(stmt)
        new.body = retained
        if ast.dump(old) != ast.dump(new):
            return {}
    return names


def uses_extended_enum(source, extensions):
    """只读取既有成员不受追加影响。枚举遍历、动态访问和整模块导入保留校验。"""
    parsed = ast.parse(source)
    bindings = dict(extensions)
    for node in ast.walk(parsed):
        if isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name in ('*', 'enums'):
                    return True
                if alias.name in extensions:
                    bindings[alias.asname or alias.name] = extensions[alias.name]
        if isinstance(node, ast.Import) and any(a.name == 'app.domain.enums' for a in node.names):
            return True
    direct = {node.value for node in ast.walk(parsed)
              if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name)
              and node.attr in bindings.get(node.value.id, ())}
    for node in ast.walk(parsed):
        if isinstance(node, ast.Name) and node.id in bindings and node not in direct:
            return True
        if isinstance(node, ast.Attribute) and node.attr in extensions:
            return True
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and any(
                name in node.value for name in extensions):
            return True
    return False


def nullable_columns(before, after):
    """仅识别现有普通模型的无默认值、无约束可空列。其他 AST 必须逐项相同。"""
    old, new = ast.parse(before), ast.parse(after)
    classes = {n.name: n for n in old.body if isinstance(n, ast.ClassDef)}
    columns = set()
    for cls in new.body:
        if not isinstance(cls, ast.ClassDef) or cls.name not in classes:
            continue
        previous = classes[cls.name]
        names = {n.target.id for n in previous.body if isinstance(n, ast.AnnAssign)
                 and isinstance(n.target, ast.Name)}
        table = next((n.value.value for n in previous.body if isinstance(n, ast.Assign)
                      and ast.unparse(n.targets[0]) == '__tablename__' and isinstance(n.value, ast.Constant)), None)
        if not isinstance(table, str) or cls.decorator_list:
            continue
        for field in cls.body[:]:
            if not isinstance(field, ast.AnnAssign) or not isinstance(field.target, ast.Name):
                continue
            name = field.target.id
            if name in names or name.startswith('_') or not isinstance(field.value, ast.Call):
                continue
            scalar = {'Mapped[date | None]': 'Date', 'Mapped[int | None]': 'Integer',
                      'Mapped[datetime | None]': 'DateTime', 'Mapped[bool | None]': 'Boolean'}.get(
                          ast.unparse(field.annotation))
            if scalar and ast.unparse(field.value) == f'mapped_column({scalar})':
                columns.add((cls.name, table, name))
                cls.body.remove(field)
    return columns if ast.dump(old) == ast.dump(new) else set()


def schema_baseline(root, commit, tree):
    """查找最近模型变更之前的单棵 Git 树。只给 ORM 建库用例提供旧键候选。"""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=10, stderr=subprocess.DEVNULL)
    try:
        rev = git('log', '-1', '--first-parent', '--format=%H', commit, '--', 'backend/app/domain/').decode().strip()
        if not rev:
            return None
        rows = git('ls-tree', '-rz', rev + '^').decode().split('\0')
        old = {p: meta for row in rows if row for meta, p in [row.split('\t', 1)]}
        changed = {p for p in tree.keys() | old.keys() if old.get(p) != tree.get(p)}
        models = {p for p in changed if p.startswith('backend/app/domain/')}
        if not models or any(p not in tree or p not in old or not p.endswith('.py') or
                             not tree[p].startswith('100644 blob ') or not old[p].startswith('100644 blob ')
                             for p in models):
            return None
        columns = set()
        for path in models:
            additions = nullable_columns(git('cat-file', 'blob', old[path].split()[2]), (root / path).read_bytes())
            if not additions:
                return None
            columns.update(additions)
        # 删除、包入口和应用启动变化会改变导入解析。新增叶模块仍按实际导入闭包核验。
        for path in changed:
            if path.startswith(('tests/backend/', 'backend/')) and (
                    path not in tree or path.endswith(('/conftest.py', '/__init__.py'))):
                return None
            if path.startswith('backend/app/') and (
                    path.startswith('backend/app/core/')
                    or path in ('backend/app/main.py', 'backend/app/api.py')
                    or path not in old and not tree[path].startswith('100644 blob ')):
                return None
        return old, changed, models, columns
    except (OSError, ValueError, IndexError, SyntaxError, subprocess.SubprocessError):
        return None


def proofs(root, tree, files, identity, neutral=None, reasons=None, *, parent=None, migrations=None, case_migrations=None, sources=None, calendar_cases=None, history=(), performance=(), migration_versions=(), checks=(), schema=None):
    full = identity[0] == '后端全量'
    runtime = runtime_digest(root, tree, identity)
    timeless = runtime_digest(root, tree, [identity[0], neutral, *identity[2:]]) if neutral else runtime
    calls = {}
    clients, routes, links = {}, {}, {}
    reexports = {}
    resolved_dynamic = set()
    agent_sources, agent_readers = set(), set()
    case_inputs = {}
    clock_symbols = set()

    foundation = {p for p in tree if p.startswith(('backend/app/core/', 'backend/app/domain/'))}
    server = {p for p in tree if p.startswith(('backend/', 'tests/backend/integration/shared/'))}

    if full:
        server.discard(RUNNER)

    # 独立巡检进程不由 pytest 启动。导入、扫描及直接读盘仍由下方依赖闭包校验。
    server.difference_update((PERFORMANCE_SERVER, PERFORMANCE_SEED))
    server = {p for p in server if not p.startswith(CHECKS)}
    check_inputs = checks or [{p: v for p, v in tree.items() if p.startswith(CHECKS)}]
    legacy_groups = {}
    server_key = digest({p: tree[p] for p in server})
    # 新增普通业务模块或前端源码可回查父树，但只有当前依赖图证明未触达新增文件的用例才迁移。
    # 删除文件及新增配置、夹具或包初始化仍保持原有保守边界。
    ancestors = [tree]
    added = tree.keys() - parent.keys() if parent else set()
    if (parent and parent.keys() <= tree.keys()
            and all(((p.startswith('backend/app/') and p.endswith('.py') and not p.endswith('/__init__.py'))
                     or (p.startswith(('frontend/src/', 'frontend/H5/'))
                         and p.endswith(('.ts', '.tsx', '.css'))))
                    and tree[p].startswith('100644 blob ') for p in added)):
        ancestors.append(parent)
    snapshots = [(snapshot, digest(snapshot), digest({p: snapshot[p] for p in server if p in snapshot}),
                  {p for p in tree if tree[p] != snapshot.get(p)}) for snapshot in ancestors] if migrations is not None else []
    # pytest 用 ORM 建测试库。未知服务端依赖仍绑定完整迁移入口。
    fixture_files = {p for p in server - {MIGRATION_ENV} if not p.startswith('backend/app/') or p.startswith((
        'backend/app/core/', 'backend/app/domain/', 'backend/app/settings/field_definitions/',
        'backend/app/settings/auth/', 'backend/app/api.py', 'backend/app/main.py'))}


    @lru_cache(None)
    def resolve(base, name):
        target = (base + '/' if base and base != '.' else '') + name.replace('.', '/')
        candidates = [target + '.py']
        while target:
            candidates.append(target + '/__init__.py')
            target = target.rpartition('/')[0]
        return {p for p in candidates if p in tree}

    @lru_cache(None)
    def imports(path):
        source = sources[path] if sources and path in sources else (root / path).read_bytes()
        if (b'AGENTS.md' if isinstance(source, bytes) else 'AGENTS.md') in source:
            agent_sources.add(path)
        parsed = ast.parse(source)
        if neutral:
            calls[path] = calendar_calls(parsed, path)
            if calendar_cases is not None and path.startswith('backend/app/'):
                clock_symbols.update(path + '::' + owner for owner, refs in calls[path].items()
                                     if '<clock>' in refs)
            if path.startswith('tests/') and Path(path).name != 'conftest.py':
                if any(isinstance(n, ast.arg) and n.arg in ('client', 'seeded_client', 'app')
                       or isinstance(n, ast.Call) and getattr(n.func, 'attr', '') == 'getfixturevalue'
                       and any(isinstance(a, ast.Constant) and a.value in ('app', 'client', 'seeded_client')
                               for a in n.args) for n in ast.walk(parsed)):
                    clients[path] = requests_in(parsed)
            if path.startswith('backend/app/'):
                prefixes = {}
                for stmt in parsed.body:
                    if (isinstance(stmt, ast.Assign) and isinstance(stmt.value, ast.Call)
                            and getattr(stmt.value.func, 'id', '') == 'APIRouter'):
                        prefixes[ast.unparse(stmt.targets[0])] = next((
                            k.value.value for k in stmt.value.keywords if k.arg == 'prefix'
                            and isinstance(k.value, ast.Constant)), '')
                for n in parsed.body:
                    for dec in getattr(n, 'decorator_list', ()):
                        if (isinstance(dec, ast.Call) and getattr(dec.func, 'attr', '') in
                                ('get', 'put', 'patch', 'post', 'delete') and dec.args
                                and isinstance(dec.args[0], ast.Constant)):
                            prefix = prefixes.get(ast.unparse(dec.func.value), '')
                            route = (prefix + dec.args[0].value).strip('/')
                            routes.setdefault((dec.func.attr, route), set()).add((path, n.name))
        found, resources = set(), set()
        links[path] = set()
        # 文本契约只读取脚本内容，不执行脚本内部的其他命令。
        reads = {child for call in ast.walk(parsed) if isinstance(call, ast.Call)
                 and isinstance(call.func, ast.Attribute) and call.func.attr in ('read_text', 'read_bytes')
                 for child in ast.walk(call.func.value) if isinstance(child, ast.Constant)}
        version_read = path == 'backend/app/version.py' and any(
            isinstance(stmt, ast.Assign) and ast.unparse(stmt) ==
            "_version_file = Path(__file__).resolve().parents[2] / 'VERSION'" for stmt in parsed.body)
        dynamic = database = False
        for node in ast.walk(parsed):
            if isinstance(node, ast.arg) and node.arg in ('client', 'app', 'seeded_client', 'db', 'seeded_db', 'v1_engine'):
                database = True
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                if node.value in tree:
                    (resources if node in reads else found).add(node.value)
                elif node.value.startswith(('app.', 'tests.backend.')):
                    parts = node.value.split('.')
                    for n in range(1, len(parts) + 1):
                        ref = ('backend/' if parts[0] == 'app' else '') + '/'.join(parts[:n]) + '.py'
                        if ref in tree:
                            found.add(ref)
            if isinstance(node, ast.Call):
                method = getattr(node.func, 'attr', getattr(node.func, 'id', ''))
                if method not in DYNAMIC:
                    continue
                # 区分协程、内存流和仓库读盘。只接受能静态定位的模块与文件。
                func = ast.unparse(node.func)
                resolved_dynamic.add(path)
                if func == 'asyncio.run' or (func == 'wave.open' and len(node.args) > 1
                                             and isinstance(node.args[1], ast.Constant) and node.args[1].value == 'wb'):
                    continue
                if method in ('import_module', '__import__') and node.args and isinstance(node.args[0], ast.Constant):
                    name = node.args[0].value
                    if name in ('time', 're') and not resolve('', name) and not resolve('backend', name):
                        continue
                    if isinstance(name, str) and name.startswith(('app.', 'tests.backend.')):
                        base = 'backend' if name.startswith('app.') else ''
                        target = (base + '/' if base else '') + name.replace('.', '/')
                        if target + '.py' in tree or target + '/__init__.py' in tree:
                            links[path].update(resolve(base, name))
                            continue
                if method in ('read_text', 'read_bytes') and isinstance(node.func, ast.Attribute):
                    value = node.func.value
                    if (isinstance(value, ast.BinOp) and isinstance(value.op, ast.Div)
                            and isinstance(value.left, ast.Name) and value.left.id == 'root'
                            and isinstance(value.right, ast.Constant) and value.right.value in tree):
                        resources.add(value.right.value)
                        continue
                    if (isinstance(value, ast.Call) and ast.unparse(value.func) == 'Path(__file__).with_name'
                            and len(value.args) == 1 and isinstance(value.args[0], ast.Constant)
                            and isinstance(value.args[0].value, str) and '/' not in value.args[0].value):
                        resource = str(Path(path).parent / value.args[0].value)
                        if resource in tree:
                            resources.add(resource)
                            continue
                if method in ('iterdir', 'glob', 'rglob') and func == 'tmp_path.' + method:
                    continue
                if method == 'getfixturevalue' and len(node.args) == 1 and isinstance(node.args[0], ast.Constant):
                    name = node.args[0].value
                    if name in ('app', 'client', 'seeded_client', 'seeded_db', 'db', 'v1_engine'):
                        database = True
                        continue
                if version_read and ast.unparse(node.func) == '_version_file.read_text' and 'VERSION' in tree:
                    resources.add('VERSION')
                    continue
                if method == 'open' and ast.unparse(node.func) in ('Image.open', 'wave.open') and node.args:
                    stream = node.args[0]
                    if isinstance(stream, ast.Call) and ast.unparse(stream.func) in ('io.BytesIO', 'BytesIO'):
                        continue
                if method == 'import_module' and node.args and isinstance(node.args[0], ast.JoinedStr):
                    parts = node.args[0].values
                    if len(parts) == 2 and isinstance(parts[0], ast.Constant) and parts[0].value == 'app.domain.':
                        # 公共输入已包含整个 domain，仍校验新加入的模块。
                        resources.update(p for p in tree if p.startswith('backend/app/domain/'))
                        continue
                if method == 'run' and node.args and isinstance(node.args[0], ast.List) and (
                        ast.unparse(node.args[0]) == "[sys.executable, '-m', 'alembic', *args]"
                        and path == 'tests/backend/integration/system/migrations/migration_support.py'):
                    database = True
                    continue
                if method == 'eval' and ast.unparse(node.func) == 'self._redis.eval':
                    continue
                dynamic = True
            if not isinstance(node, (ast.Import, ast.ImportFrom)):
                continue
            modules = [node.module or ''] if isinstance(node, ast.ImportFrom) else [a.name for a in node.names]
            if MIGRATION_ENV in tree and any(m.split('.')[0] == 'alembic' for m in modules):
                resources.add(MIGRATION_ENV)
            # run_regression 和测试工具把 tests/config 放到 sys.path，支持裸模块导入。
            bases = ['', 'backend', 'tests/backend', 'tests/config', str(Path(path).parent)]
            if isinstance(node, ast.ImportFrom):
                if node.level:
                    bases = [str(Path(path).parents[node.level - 1])]
                prefix = node.module or ''
                names = [prefix, *[(prefix + '.' + a.name).strip('.') for a in node.names]]
            else:
                names = [a.name for a in node.names]
            if isinstance(node, ast.ImportFrom):
                for base in bases:
                    for origin in resolve(base, prefix):
                        reexports.setdefault(origin, set()).update(a.name for a in node.names)
            for name in names:
                for base in bases:
                    links[path].update(resolve(base, name))
        found.update(links[path])
        return found, resources, dynamic, database

    @lru_cache(None)
    def broad(inventory_only=False):
        return digest(report_inventory(tree) if inventory_only else tree)

    @lru_cache(None)
    def delta(item, prior=None):
        fixture = item.startswith('tests/backend/') and item.endswith('/conftest.py')
        if not fixture and (not item.startswith('backend/app/') or not item.endswith('.py') or item in foundation):
            return None
        try:
            mode, kind, oid = (prior or parent[item]).split()
            if mode != '100644' or kind != 'blob' or not tree[item].startswith('100644 blob '):
                return None
            old = subprocess.check_output(['git', 'cat-file', 'blob', oid], cwd=root,
                                          stderr=subprocess.DEVNULL, timeout=5)
            current = (root / item).read_bytes()
            if fixture:
                return fixture_delta(old, current)
            changes = changed_functions(old, current, routes=bool(prior))
            return changes if changes is not None or not prior else (method_changes(old, current) or permission_delta(old, current))
        except (KeyError, OSError, SyntaxError, ValueError, subprocess.SubprocessError, RecursionError):
            return None

    def untouched(item, used, prior=None):
        changes = delta(item, prior)
        if changes is None:
            return False
        functions, bindings = changes
        # 同名第三方符号可能从别处直接导入，只有经当前模块访问时才算当前模块的依赖。
        published = reexports.get(item, set())
        return not ('*' in published or functions & used or bindings & published
                    or any('@' + name in used for name in bindings))

    def observed_changes(affected):
        # 新可选参数仍由调用点判定。普通函数变更与运行记录中的完整模块路径核对。
        return {('fixture' if item.endswith('/conftest.py') else item) + '::' + name
                for item in affected for name in delta(item)[0] if not name.startswith('!')}

    @lru_cache(None)
    def enum_extensions():
        if not parent or not parent.get(ENUM_MODULE, '').startswith('100644 blob '):
            return set()
        if tree.get(ENUM_MODULE) == parent[ENUM_MODULE] or not tree.get(ENUM_MODULE, '').startswith('100644 blob '):
            return set()
        try:
            original = subprocess.check_output(['git', 'cat-file', 'blob', parent[ENUM_MODULE].split()[2]],
                                               cwd=root, stderr=subprocess.DEVNULL, timeout=5)
            return added_enum_members(original, (root / ENUM_MODULE).read_bytes())
        except (OSError, ValueError, SyntaxError, subprocess.SubprocessError):
            return set()

    @lru_cache(None)
    def consumes_enum(item):
        if item == ENUM_MODULE or not item.endswith('.py'):
            return False
        source = (root / item).read_text()
        if not any(name in source for name in enum_extensions()) and 'enum' not in source and '*' not in source:
            return False
        return uses_extended_enum(source, enum_extensions())

    enum_aliases = {}

    @lru_cache(None)
    def schema_runtime(environment):
        old = schema[0]
        current = runtime_inputs(root, tree, identity)
        previous = runtime_inputs(root, old, identity)
        versions = ('backend/alembic/squashed_versions/', 'backend/alembic/versions/')
        if any(current.get(p) != previous.get(p) and not p.startswith(versions)
               for p in current.keys() | previous.keys()):
            return None
        return digest([[identity[0], identity[1] if environment == runtime else neutral, *identity[2:]], previous])

    @lru_cache(None)
    def reads_structure(item):
        source = (root / item).read_text()
        return any(token in source for token in (
            'import alembic', 'from alembic', 'migration_db', 'information_schema', 'pg_catalog', 'get_columns(',
            'metadata.tables', 'metadata.sorted_tables', 'get_table_names(', 'get_multi_columns(',
        )) or any(table in source or model in source for model, table, _ in schema[3])

    def add_schema_cases(path, static, extras, seen, environment):
        old, changed, models, columns = schema
        if path in changed or path in agent_readers or path.startswith(('tests/backend/unit/system/', 'tests/backend/integration/system/')):
            return
        footprint = static | extras
        if not footprint <= old.keys() or not schema_runtime(environment):
            return
        versions = ('backend/alembic/squashed_versions/', 'backend/alembic/versions/')
        if any(p.startswith(versions) for p in static):
            return
        affected = {p for p in changed & footprint if p not in models and not p.startswith(versions)}
        if any(not delta(p, old[p]) for p in affected):
            return
        # 公共 conftest 在每轮按元数据重建空库、重放种子，其源码仍须命中原摘要。
        consumers = (seen | (extras - fixture_files)) - foundation - {'tests/backend/conftest.py'}
        if any(reads_structure(p) for p in consumers if p.endswith('.py')):
            return
        previous = {'环境或运行配置': schema_runtime(environment),
                    '引用依赖': digest({p: old[p] for p in static})}
        if extras:
            previous['夹具与专项依赖'] = digest({p: old[p] for p in extras})
        blocked = {word for model, _, field in columns for word in (model, field)}
        veto = {'table::' + table for _, table, _ in columns}
        veto.update(name if name.startswith('route::') else p + '::' + name
                    for p in affected for name in delta(p, old[p])[0] if not name.startswith('!'))
        # 动态进入但未在静态闭包解析的业务模块也不能漏掉。
        veto.update('module::' + p for p in changed - affected if p.startswith('backend/app/'))
        # 先验原始摘要，再展开逐条 API、函数和夹具调用。历史轨迹只可否决命中。
        def allowed(*, across_days=False):
            return unaffected_cases(path, affected, prior=old, across_days=across_days, blocked=blocked)
        case_migrations.setdefault(path, []).append((previous, allowed, veto))

    def dependencies(path, used, environment):
        test = Path(path)
        scope = CONTRACTS.get(test.name) if test.parent.as_posix() == 'tests/backend/unit/system/release' else None
        if test.parent.as_posix() == 'tests/backend/unit/system/testing':
            scope = SCANS.get(test.name)
        if test.parent.as_posix() == 'tests/backend/unit/system/contracts':
            scope = SYSTEM_CONTRACTS.get(test.name)
        if path in SYSTEM_READERS:
            scope = SYSTEM_READERS[path]
        system = not scope and path.startswith('tests/backend/unit/system/')
        if system and path not in PURE_SYSTEM:
            return {'跨目录契约输入': broad(path in REPORT_INDEPENDENT)}
        extra = DYNAMIC_INPUTS.get(path.removeprefix('tests/backend/'))
        was_dynamic = False
        selected = {p for p in tree if p.startswith(scope)} if scope else set()
        pending = [path]
        for directory in test.parents:
            for name in ('conftest.py', '__init__.py'):
                fixture = str(directory / name)
                if fixture in tree:
                    if fixture == 'tests/backend/conftest.py':
                        # 公共夹具注册整个 API。使用数据库或客户端时扩大校验，其余只核对夹具及基础环境。
                        selected.add(fixture)
                        # 离线单测保留 core 和显式导入。数据库夹具、动态调用及契约仍核验完整模型。
                        selected.update(p for p in foundation if p.startswith('backend/app/core/') or p == ENUM_MODULE)
                    elif scope:
                        selected.add(fixture)
                    else:
                        pending.append(fixture)
        uses_server = False
        seen = set()
        while pending:
            item = pending.pop()
            if item in seen:
                continue
            seen.add(item)
            if not item.endswith('.py'):
                continue
            refs, resources, dynamic, database = imports(item)
            selected.update(resources)
            if database and not scope:
                uses_server = True
            if dynamic and not scope:
                if not extra:
                    return {'动态依赖范围': broad()}
                was_dynamic = True
            pending.extend(refs - seen)
        if seen & agent_sources:
            agent_readers.add(path)
        if (uses_server or (system and path not in PURE_SYSTEM) or scope or was_dynamic or not path.startswith('tests/backend/unit/')
                or any(p.startswith('backend/app/domain/') and p != ENUM_MODULE for p in seen)):
            if 'tests/backend/conftest.py' in selected:
                selected.update(foundation)
        static = (selected | seen) - {path}
        references = {p: tree[p] for p in static}
        result = {'引用依赖': digest(report_inventory(references) if path in REPORT_INDEPENDENT else references)}
        if (migrations is not None and 'tests/backend/conftest.py' in static and foundation - static
                and path.startswith('tests/backend/unit/') and not (scope or uses_server or was_dynamic)):
            # 旧离线键多记了整个 ORM，按当前源码重建，绝不回退显式引用。
            legacy_refs = {p: tree[p] for p in static | foundation}
            migrations.setdefault(path, []).append({'引用依赖': digest(legacy_refs)})
        if history and not (scope or system or was_dynamic):
            case_inputs[path] = {'引用依赖': static, '服务端及数据库夹具': server}
        # 仅回查公共枚举的旧对象。其余输入仍取当前树，数据库、整表遍历与未解析动态调用保留校验。
        if (migrations is not None and not uses_server and (not was_dynamic or extra)
                and ENUM_MODULE in static and enum_extensions()
                and not any(consumes_enum(item) for item in seen | (static - foundation))
                and not (extra and any(consumes_enum(p) for p in tree if p.startswith(extra)))):
            prior = {p: tree[p] for p in static}
            prior[ENUM_MODULE] = parent[ENUM_MODULE]
            enum_aliases[path] = digest(prior)
        if scope or (not uses_server and not system and not was_dynamic and migrations is None):
            return result
        if uses_server:
            result['服务端及数据库夹具'] = server_key
        fallback = {'动态依赖范围': broad()} if was_dynamic else result
        if not neutral:
            return fallback
        extra_inputs = {p for p in tree if p.startswith(extra)} if extra else set()
        def server_fallback(*, unresolved_requests=False):
            # 单条请求无法还原时只阻止该入口复用。旧证据仍必须完整匹配父树服务端和导入集合。
            if unresolved_requests and case_migrations is not None and not (system or was_dynamic):
                for snapshot, _, old_server, changed in snapshots:
                    if snapshot is not tree and added:
                        continue
                    affected = changed & (static | server)
                    if (not affected or affected & (fixture_files | selected)
                            or not all(delta(item) for item in affected)):
                        continue
                    allowed = unaffected_cases(path, affected)
                    if allowed:
                        previous = {'环境或运行配置': environment, '服务端及数据库夹具': old_server,
                                    '引用依赖': digest({p: snapshot[p] for p in static})}
                        case_migrations.setdefault(path, []).append((previous, allowed, observed_changes(affected)))
            # 请求无法定位时仍保留完整服务端和已登记的非 Python 输入。
            if migrations is not None and (was_dynamic or seen & resolved_dynamic):
                for snapshot, whole, _, changed in snapshots:
                    if snapshot is not tree and added:
                        continue
                    if not changed.intersection(static | extra_inputs | server | {path}):
                        migrations.setdefault(path, []).append({'动态依赖范围': whole})
            if not was_dynamic:
                return fallback
            return {**result, '动态依赖范围': digest({p: tree[p] for p in extra_inputs})}

        if uses_server:
            # 未知请求、跨应用入口和未解析的动态依赖继续绑定整个服务端。
            pending = [p for p in ('backend/app/settings/field_definitions/seeds.py',) if p in tree]
            for item in seen & clients.keys():
                urls = clients[item]
                if not urls or any(not endpoints(url) for url in urls):
                    return server_fallback(unresolved_requests=True)
                pending.extend(module for url in urls for module, _ in endpoints(url))
            expanded = set()
            while pending:
                item = pending.pop()
                if item in expanded or not item.endswith('.py'):
                    continue
                expanded.add(item)
                refs, resources, dynamic, _ = imports(item)
                if dynamic and item not in extra_inputs:
                    return server_fallback()
                extra_inputs.update(resources)
                pending.extend(refs - expanded)
            extra_inputs.update(expanded | fixture_files)
        if schema and case_migrations is not None and not (system or scope or was_dynamic):
            add_schema_cases(path, static, extra_inputs, seen, environment)
        if migrations is not None:
            for snapshot, whole, old_server, changed in snapshots:
                affected = changed.intersection(static) | changed.intersection(extra_inputs)
                # System contracts may scan the repository outside their static import graph.
                # A newly added file must never inherit their old whole-tree proof.
                if snapshot is not tree and (was_dynamic or (system and added)
                                             or affected - snapshot.keys()):
                    continue
                if path in changed and (case_migrations is None or not affected):
                    continue
                partial = None
                if affected:
                    fixed = {p for p in affected & selected if not p.endswith('/conftest.py')}
                    if system or was_dynamic or fixed:
                        continue
                    # 父树键仍逐项重建并核验；仅当每个变化都在未触达的普通函数内才允许迁移。
                    if path in changed or used is None or not all(untouched(item, used) for item in affected):
                        if case_migrations is None or not all(delta(item) for item in affected):
                            continue
                        partial = unaffected_cases(path, affected)
                        if not partial:
                            continue
                if not affected and not (system or was_dynamic) and seen & resolved_dynamic:
                    migrations.setdefault(path, []).append({'动态依赖范围': whole})
                if system or was_dynamic:
                    old = {'跨目录契约输入' if system else '动态依赖范围': whole}
                else:
                    old = {'引用依赖': digest({p: snapshot[p] for p in static})}
                    if uses_server:
                        old['服务端及数据库夹具'] = old_server
                    if partial is not None:
                        old.pop('服务端及数据库夹具', None)
                        if extra_inputs:
                            old['夹具与专项依赖'] = digest({p: snapshot[p] for p in extra_inputs})
                        case_migrations.setdefault(path, []).append((
                            {'环境或运行配置': environment, **old}, partial, observed_changes(affected)))
                        continue
                    if affected and extra_inputs:
                        migrations.setdefault(path, []).append({
                            '引用依赖': old['引用依赖'],
                            '夹具与专项依赖': digest({p: snapshot[p] for p in extra_inputs})})
                migrations.setdefault(path, []).append(old)
        if uses_server:
            result.pop('服务端及数据库夹具')
        if extra_inputs and path in case_inputs:
            case_inputs[path]['夹具与专项依赖'] = extra_inputs
        if extra_inputs:
            result['夹具与专项依赖'] = digest({p: tree[p] for p in extra_inputs})
        if uses_server and PERFORMANCE_SERVER not in extra_inputs:
            legacy_groups[path] = extra_inputs
        return result

    if neutral:
        for path in tree:
            if (path.startswith('backend/app/') and path.endswith('.py')
                    and b'APIRouter' in (root / path).read_bytes()):
                imports(path)

    @lru_cache(None)
    def endpoints(request):
        verb, url = request
        parts = url.split('/')
        return {(file, name) for (method, route), entries in routes.items()
                if (not verb or method == verb) and parts[0] and len(route.split('/')) == len(parts)
                and all(a == b or a.startswith('{') or b == '{}' for a, b in zip(route.split('/'), parts))
                for file, name in entries}

    @lru_cache(None)
    def edges(item, owner, fixtures):
        # 共享模块在多个测试之间只展开一次。测试夹具按目录隔离。
        targets = {item, *fixtures}
        if item != 'tests/backend/conftest.py' or owner not in ('', 'app'):
            targets.update(links[item])
        result = {(item, '')} if owner else set()
        for target in targets:
            if not target.endswith('.py'):
                continue
            imports(target)
            if not owner:
                result.add((target, ''))
            result.update((target, name) for name in calls[item][owner].intersection(calls[target]))
        return result

    @lru_cache(None)
    def request_owners(item):
        parsed = ast.parse((root / item).read_bytes())
        result = {}
        for stmt in parsed.body:
            owner = stmt.name if isinstance(stmt, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) else ''
            result.setdefault(owner, set()).update(case_requests(stmt))
        return result

    def trace(path, entry=None, requests=None):
        imports(path)
        reached = set()
        dated = requested = False
        pending = [(path, name) for name in (calls[path] if entry is None else entry)]
        fixtures = {str(parent / name) for parent in Path(path).parents
                    for name in ('conftest.py', '__init__.py')} & tree.keys()
        fixtures = tuple(sorted(fixtures))
        pending.extend((fixture, '') for fixture in fixtures)
        seen = set()
        while pending:
            item, owner = pending.pop()
            if (item, owner) in seen:
                continue
            seen.add((item, owner))
            imports(item)
            used = calls[item][owner]
            reached.update(used)
            reached.add(owner)
            if '<clock>' in used:
                dated = True
            if requests is not None and item.startswith('backend/app/') and imports(item)[2]:
                return True, None
            if requests is not None and item.startswith('tests/'):
                by_owner = requests if item == path else request_owners(item)
                for url in by_owner.get(owner, ()):
                    if not endpoints(url):
                        return True, None
                    requested = True
                    pending.extend(endpoints(url) - seen)
            elif not owner and item in clients:
                if not clients[item] or any(not endpoints(url) for url in clients[item]):
                    if reasons is not None:
                        reasons[path] = '接口日期依赖未确定'
                    return True, None
                for url in clients[item]:
                    pending.extend(endpoints(url) - seen)
            pending.extend(edges(item, owner, fixtures if item.startswith('tests/') else ()) - seen)
        if requests is not None and not requested and reached.intersection({'client', 'seeded_client'}):
            return True, None
        return dated, None if '<dynamic>' in reached else reached

    def unaffected_cases(path, affected, *, across_days=False, prior=None, blocked=None):
        # 只在父树的普通函数变更命中本文件时细分。保留模块、类、钩子和夹具入口。
        parsed = ast.parse((root / path).read_bytes())
        entries = {}
        refs = set().union(*calls[path].values())
        for group in [parsed, *(n for n in parsed.body if isinstance(n, ast.ClassDef))]:
            for node in group.body:
                if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue
                if not node.name.startswith('test') or node.name in refs:
                    continue
                owner = (group.name + '::' if group is not parsed else '') + node.name
                if owner in entries:
                    return set()
                entries[owner] = node
        # 重新计算各方法的引用，保留别名解析。原始调用图仍负责展开辅助函数。
        imports_only = [n for n in ast.walk(parsed) if isinstance(n, (ast.Import, ast.ImportFrom))]
        for owner, node in entries.items():
            node.name = ':' + owner
            if '::' in owner:
                parsed.body.append(node)
        for cls in [n for n in parsed.body if isinstance(n, ast.ClassDef)]:
            cls.body = [n for n in cls.body if not getattr(n, 'name', '').startswith(':')]
        split = calendar_calls(ast.Module(body=parsed.body + imports_only, type_ignores=[]), path)
        shared = {''}
        requests = {}
        for stmt in parsed.body:
            name = stmt.name if isinstance(stmt, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) else ''
            if name and not name.startswith(':'):
                # 类体、钩子和共享初始化仍会执行，普通辅助函数由调用边触达。
                if name.startswith(('setup', 'teardown', 'pytest_')) or isinstance(stmt, ast.ClassDef):
                    name = ':shared:' + name
            requests.setdefault(name, set()).update(case_requests(stmt))
        for name, symbols in split.items():
            if name == '':
                calls[path][''] = symbols
            elif name.startswith(':'):
                calls[path][name] = symbols
            elif name.startswith(('setup', 'teardown', 'pytest_')) or any(
                    isinstance(n, ast.ClassDef) and n.name == name for n in parsed.body):
                calls[path][':shared:' + name] = symbols
                shared.add(':shared:' + name)
        allowed = set()
        for owner in entries:
            dated, used = trace(path, shared | {':' + owner}, requests)
            if across_days and dated:
                continue
            if blocked and (used is None or blocked.intersection(used)):
                continue
            if used is not None and all(untouched(item, used, (prior or {}).get(item)) for item in affected):
                allowed.add(owner)
        return allowed

    def legacy_inputs(path, inputs, prior):
        group, field = legacy_groups.get(path), '夹具与专项依赖'
        if '服务端及数据库夹具' in inputs:
            group, field = server, '服务端及数据库夹具'
        # 显式登记的动态输入独立保留，只重建服务端组。整树动态兜底不能拆。
        if group is not None and ('动态依赖范围' not in inputs or group is server):
            snapshot = {p: prior.get(p, tree[p]) for p in group}
            if not any(p.startswith(CHECKS) for p in group):
                for scripts in check_inputs:
                    if scripts:
                        yield {**inputs, field: digest({**snapshot, **scripts})}
            if MIGRATION_ENV not in group:
                for oid in migration_versions:
                    yield {**inputs, field: digest({**snapshot, MIGRATION_ENV: oid})}
            if PERFORMANCE_SEED in tree and PERFORMANCE_SEED not in group:
                yield {**inputs, field: digest({**snapshot, PERFORMANCE_SEED: tree[PERFORMANCE_SEED]})}
            for oid in performance:
                yield {**inputs, field: digest({**snapshot, PERFORMANCE_SERVER: oid})}

    def add_history(path, inputs, environment):
        # 用当前依赖集合和旧对象逐组重建指纹。先匹配通过记录，再展开命中版本的调用图。
        groups = {k: files for k, files in case_inputs.pop(path, {}).items() if k in inputs}
        if not groups or '动态依赖范围' in inputs:
            return
        for prior in history:
            affected = {p for p in prior if any(p in group for group in groups.values())}
            if not affected or any(p not in tree or (p in fixture_files and not p.endswith('/conftest.py'))
                                   or not delta(p, prior[p]) for p in affected):
                continue
            previous = {'环境或运行配置': environment, **inputs}
            for label, group in groups.items():
                if not affected.isdisjoint(group):
                    previous[label] = digest({p: prior.get(p, tree[p]) for p in group})
            changes = {name if name.startswith('route::') else ('fixture' if p.endswith('/conftest.py') else p) + '::' + name
                       for p in affected for name in delta(p, prior[p])[0] if not name.startswith('!')}

            def allowed(*, across_days=False, affected=affected, prior=prior):
                return unaffected_cases(path, affected, prior=prior, across_days=across_days)

            for candidate in (previous, *legacy_inputs(path, previous, prior)):
                case_migrations.setdefault(path, []).append((candidate, allowed, changes))

    def independent_nodes(path, observed, allowed):
        if callable(allowed):
            safe = allowed(across_days=True)
        else:
            safe = unaffected_cases(path, (), across_days=True)
            if allowed is not None:
                safe &= allowed
        # 旧轨迹只能否决静态结论。补齐动态调用实际进入、但静态导入图未展开的模块。
        for symbol in observed:
            item = symbol.partition('::')[0]
            if item.startswith('backend/app/') and item.endswith('.py') and item in tree:
                imports(item)
        return safe, clock_symbols

    result = {}
    for path in sorted(files):
        dated, reached = trace(path) if neutral else (True, None)
        inputs = dependencies(path, reached, runtime if dated else timeless)
        # 延迟到旧记录精确匹配不同自然日时再做逐条追踪。同日命中不展开用例图。
        if calendar_cases is not None and neutral and dated and not (
                {'跨目录契约输入', '动态依赖范围'} & inputs.keys()):
            calendar_cases[path] = lambda observed, allowed=None, item=path: independent_nodes(item, observed, allowed)
        if path in agent_readers:
            inputs['协作规范'] = tree.get('AGENTS.md')
        if migrations is not None and (performance or migration_versions or check_inputs or PERFORMANCE_SEED in tree):
            for old in legacy_inputs(path, inputs, {}):
                migrations.setdefault(path, []).append(old)
                if case_migrations is not None:
                    case_migrations.setdefault(path, []).append((
                        {'环境或运行配置': runtime if dated else timeless, **old}, None, set()))
        if case_migrations is not None and path in case_inputs:
            add_history(path, inputs, runtime if dated else timeless)
        if path in enum_aliases and '引用依赖' in inputs:
            migrations.setdefault(path, []).append({**inputs, '引用依赖': enum_aliases[path]})
        result[path] = {'环境或运行配置': runtime if dated else timeless, '测试文件': tree[path], **inputs}
    return result


# 这些专项使用临时仓库的版本或仅检查部署、清单和文件头，不消费发布版本。
# 镜像保留和恢复演练使用临时版本，仍依赖本机发布入口的实际实现。
LOCAL_CONTRACTS = {'release/test_image_retention.py', 'release/test_release_backup_contract.py'}
RELEASE_CHECKS = LOCAL_CONTRACTS | {
    'release/test_backup_scripts.py', 'release/test_deploy_migration_contract.py',
    'release/test_deploy_script_contract.py', 'release/test_release_image_layers.py',
    'release/test_public_release_security.py', 'testing/test_manifest_parity.py',
    'testing/test_promise_declaration.py', 'testing/test_group_coverage.py', 'testing/test_db_channel.py',
}
VERSION_PATHS = {'VERSION', 'frontend/VERSION', 'frontend/H5/VERSION', 'docs/版本管理.md'}


def release_candidates(keys, changed=()):
    reviewed = RELEASE_CHECKS
    if 'scripts/ops/local_release.py' in changed:
        reviewed = reviewed - LOCAL_CONTRACTS
    return set(keys) & {'tests/backend/unit/system/' + name for name in reviewed}


# 仅审查过的预热实现、专项测试和说明文件。增删、改名、夹具及未知输入均停止回查。
WARM_INPUTS = EVIDENCE | {
    'scripts/ops/release/backend_cases.py', 'scripts/ops/release/web_evidence.py',
    'frontend/scripts/testing/shared-ui-impact.mjs', 'docs/testing/测试预热规范.md', 'docs/接口授权索引.md',
    'tests/backend/unit/system/release/test_release_gate_cache.py',
    'tests/backend/unit/system/release/test_release_local_contract.py',
}


def tooling_history(root, commit, origins=()):
    """只回查纯工具变更的完整祖先快照。历史文件仅供重建指纹，绝不执行。"""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, text=True, timeout=10, stderr=subprocess.DEVNULL)

    result = []
    try:
        bases = git('rev-list', '--first-parent', f'--max-count={EvidenceHistory.limit + 1}', commit).splitlines()[1:]
        for rev in sorted(set(origins) - set(bases) - {commit}):
            if re.fullmatch('[0-9a-f]{40}', rev) and git('merge-base', rev, commit).strip() == rev:
                bases.append(rev)
        for rev in bases:
            raw = git('diff', '--raw', '--no-abbrev', '--no-renames', '-z', rev, commit)
            fields = raw.rstrip('\0').split('\0') if raw else []
            prior = {}
            for meta, name in zip(fields[::2], fields[1::2], strict=True):
                mode, current, oid, _, status = meta.split()
                if name not in WARM_INPUTS or (mode, current, status) != (':100644', '100644', 'M'):
                    break
                prior[name] = '100644 blob ' + oid
            else:
                if prior and prior not in result:
                    result.append(prior)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return result


def add_tooling_cases(root, tree, keys, identity, snapshots, migrations):
    """只为已审查的读盘方式重建旧输入。用例仍须匹配原签名、运行环境和通过记录。"""
    documents = 'tests/backend/unit/system/contracts/test_document_contract.py'
    ocr = 'tests/backend/unit/settings/attachments/test_attachments_ocr.py'
    reviewed = {'tests/backend/unit/system/' + name for name in (
        'release/test_public_release_security.py', 'release/test_release_backup_contract.py',
        'testing/test_manifest_parity.py', 'test_settings.py', *('testing/' + name for name in SCANS))}
    reviewed = keys.keys() & (reviewed | {documents, ocr})
    if not reviewed:
        return
    # 读取本轮收集结果的测试不能仅凭旧源码复用，尤其是自动夹具修改后。
    collection_safe = {}
    for path in reviewed:
        if Path(path).name in SCANS:
            module = ast.parse((root / path).read_bytes())
            collection_safe[path] = {
                node.name for node in module.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                and not any(isinstance(item, ast.Attribute) and item.attr == 'session'
                            for item in ast.walk(node))}
    for prior in snapshots:
        if not prior.keys() <= WARM_INPUTS or not prior.keys() <= tree.keys():
            continue
        candidates = reviewed - prior.keys()
        snapshot = {**tree, **prior}
        try:
            sources = {}
            for name, meta in prior.items():
                if not name.endswith('.py'):
                    continue
                sources[name] = subprocess.check_output(
                    ['git', 'cat-file', 'blob', meta.split()[2]], cwd=root, timeout=5, stderr=subprocess.DEVNULL)
                if name.startswith('tests/'):
                    exclude_changed_scans(candidates, sources[name], (root / name).read_bytes())
            # 旧源码可能引用不同文件。按旧 AST 重建闭包，不用当前集合替换对象号。
            scans = {p for p in candidates if '引用依赖' in keys[p]}
            previous = proofs(root, snapshot, scans, identity, sources=sources) if scans else {}
        except (OSError, KeyError, ValueError, SyntaxError, RecursionError, subprocess.SubprocessError):
            continue
        whole = digest(snapshot)
        inventory = digest(report_inventory(snapshot))
        for path in candidates:
            inputs = {k: v for k, v in keys[path].items() if k != '测试文件'}
            allowed = collection_safe.get(path)
            if path in previous:
                inputs = {k: v for k, v in previous[path].items() if k != '测试文件'}
                inputs['环境或运行配置'] = keys[path]['环境或运行配置']
            elif path == ocr and '动态依赖范围' in inputs and len(inputs) == 2:
                # 私人图片由样本门禁另行核验，不能凭仓库版本证明未变。
                inputs['动态依赖范围'] = whole
                allowed = {n.name for n in ast.parse((root / path).read_bytes()).body
                           if isinstance(n, ast.FunctionDef) and n.name != 'test_local_payment_photos'}
            elif '跨目录契约输入' in inputs:
                inputs['跨目录契约输入'] = inventory if path in REPORT_INDEPENDENT else whole
                if path == documents:
                    allowed = {'test_documented_endpoints_are_registered', 'test_documented_role_permissions_match_backend',
                               'test_dictionary_matches_orm_tables_and_columns', 'test_dictionary_tracks_active_migration_chain',
                               'test_review_and_pr_follow_migration_and_permission_contracts'}
            else:
                continue
            migrations.setdefault(path, []).append((inputs, allowed, set()))


def scan_inputs(source):
    """承诺守卫读取文件头，数据库守卫读取 db 标记和自建连接调用。"""
    parsed = ast.parse(source)
    markers, calls = [], set()
    for node in ast.walk(parsed):
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if any(isinstance(t, ast.Name) and t.id == 'pytestmark' for t in targets):
                markers.append(ast.dump(node))
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            markers.extend(ast.dump(d) for d in node.decorator_list if 'pytest.mark.db' in ast.unparse(d))
        if isinstance(node, ast.Call):
            name = getattr(node.func, 'attr', getattr(node.func, 'id', ''))
            if name in ('create_engine', 'connect'):
                calls.add(name)
    return ast.get_docstring(parsed), (markers, calls)


def exclude_changed_scans(candidates, old, new):
    guards = ('test_promise_declaration.py', 'test_db_channel.py')
    for guard, before, after in zip(guards, scan_inputs(old), scan_inputs(new), strict=True):
        if before != after:
            candidates.discard('tests/backend/unit/system/testing/' + guard)


SPECIAL_COMMAND = {'cwd': '<ROOT>', 'args': ['bash', 'scripts/ops/test-local.sh', '-q']}


def offline_keys(root, tree, keys, identity, neutral, offline):
    """只收窄已审查的离线脚本契约。部署脚本、测试夹具和导入闭包仍由文件证据核验。"""
    if not offline or identity[0] != '后端选测' or identity[3] != SPECIAL_COMMAND:
        return keys
    inputs = runtime_inputs(root, tree, identity)
    for name in EVIDENCE | {'VERSION', RUNNER}:
        inputs.pop(name, None)
    inputs.update({p: tree[p] for p in tree if p.endswith('/conftest.py') and p.startswith('tests/backend/')})
    current = runtime_digest(root, tree, identity)
    result = dict(keys)
    registered = {'tests/backend/unit/system/release/' + name for name in CONTRACTS}
    for path, row in keys.items():
        if path not in registered:
            continue
        day = 'neutral' if neutral and row['环境或运行配置'] != current else 'day'
        result[path] = {**row, '环境或运行配置': digest(['offline-contract-v1', offline[day], identity[3], inputs])}
    return result


def full_contract_hits(root, tree, commit, keys, identity, neutral, module):
    """仅从同环境的已核验全量阶段提取未受影响的专项。缺少文件凭据或存在更新尝试时补测。"""
    if identity[0] != '后端选测' or identity[3] != SPECIAL_COMMAND or not neutral:
        return set()
    candidates = release_candidates(keys)
    if not candidates:
        return set()

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=15, stderr=subprocess.DEVNULL).decode()

    try:
        cache = module.shared_directory()
        for rev in git('rev-list', '--first-parent', '--max-count=24', commit).splitlines()[1:]:
            receipt = module.warm_receipt(rev)
            if not receipt.is_file():
                continue
            saved = json.loads(receipt.read_text())
            if '后端选测' in saved['stages']:
                break
            ref = saved['stages'].get('后端全量')
            if not ref:
                continue
            if not isinstance(ref, dict) or not re.fullmatch('[0-9a-f]{64}', ref['key']):
                break
            proof = json.loads((cache / 'entries' / (ref['key'] + '.json')).read_text())
            command = {'cwd': '<ROOT>/backend', 'args': [sys.executable, 'run_regression.py', 'ci',
                                                          '--backend-only', '--parallel']}
            if (proof['key'] != ref['key'] or proof['stage'] != '后端全量' or proof['command'] != command or 'warm_source' in proof
                    or proof['context']['commit'] != rev or saved['commit'] != rev
                    or proof['context']['environment'] != identity[1] or module.digest(proof) != ref['digest']):
                break
            old = {p: meta for row in git('ls-tree', '-rz', rev).split('\0') if row
                   for meta, p in [row.split('\t', 1)]}
            changed = {p for p in old.keys() | tree.keys() if old.get(p) != tree.get(p)}
            gate_test = 'tests/backend/unit/system/release/test_release_gate_cache.py'
            allowed = VERSION_PATHS | EVIDENCE | {gate_test, 'scripts/ops/release/web_evidence.py',
                                                   'docs/testing/测试预热规范.md', 'docs/testing/测试用例库.csv',
                                                   'docs/testing/测试用例库.md'}
            if not changed <= allowed or any(not t.get(p, '').startswith('100644 blob ')
                                              for p in changed for t in (old, tree)):
                break
            module.validate_evidence(proof, root, rev, saved['version'], saved['plan'])
            sources = {p: git('show', f'{rev}:{p}') for p in changed if p.endswith('.py')}
            if gate_test in changed:
                exclude_changed_scans(candidates, sources[gate_test], (root / gate_test).read_bytes())
            full_identity = ['后端全量', identity[1], saved['version'], command]
            original = proofs(root, old, candidates, full_identity, neutral, sources=sources)
            aliases = runtime_aliases(root, old, rev, full_identity, neutral,
                                      performance=performance_versions(root, old, rev))
            hits = set()
            for path, expected in original.items():
                file = cache / 'backend-full-v1' / (digest(path) + '.json')
                if not file.is_file():
                    continue
                data = json.loads(file.read_text())
                recorded = data.get('inputs')
                if not isinstance(recorded, dict) or data.get('digest') != digest([path, recorded]):
                    continue
                runtime = recorded.get('环境或运行配置')
                if recorded == expected or (
                        runtime in aliases.get(expected['环境或运行配置'], ())
                        and recorded == {**expected, '环境或运行配置': runtime}):
                    hits.add(path)
            if hits:
                print(f'后端专项复用全量来源 {rev[:9]}，逐文件核验通过 {len(hits)} 个', flush=True)
            return hits
    except (OSError, KeyError, TypeError, ValueError, SyntaxError, subprocess.SubprocessError):
        return set()
    return set()


def release_aliases(root, tree, commit, keys, identity, neutral, receipt, *, release_sha=None, offline=None):
    """仅用祖先树重建旧通过键。环境、命令、文件集合及未审查的输入须保持一致。"""
    candidates = release_candidates(keys)
    if not candidates or identity[0] != '后端选测' or not (root / '.git').exists():
        return {}

    def git(*args):
        return subprocess.check_output(['git', *args], cwd=root, timeout=15, stderr=subprocess.DEVNULL).decode()

    aliases = {}
    try:
        for rev in git('rev-list', '--first-parent', '--max-count=24', commit).splitlines()[1:]:
            if not receipt(rev).is_file() or '后端选测' not in json.loads(receipt(rev).read_text())['stages']:
                continue
            old = {p: meta for row in git('ls-tree', '-rz', rev).split('\0') if row
                   for meta, p in [row.split('\t', 1)]}
            if old.keys() != tree.keys():
                break
            changed = {p for p in tree if old[p] != tree[p]}
            # 未改动测试和执行依赖时，允许发布调度、文档及独立浏览器测试演进。
            other = changed - VERSION_PATHS - EVIDENCE
            other -= {'scripts/ops/local_release.py', 'scripts/ops/release/gate_cache.py',
                      'scripts/ops/release/web_evidence.py'}
            tests = {p for p in other if p.startswith('tests/backend/unit/system/') and Path(p).match('test_*.py')}
            if any(not old[p].startswith('100644 blob ') or not tree[p].startswith('100644 blob ') for p in changed):
                break
            other -= {'docs/testing/测试用例库.csv', 'docs/testing/测试用例库.md', 'docs/testing/测试预热规范.md'}
            if any(not (p.startswith('tests/e2e/') and p.endswith('.spec.ts')) for p in other - tests):
                break
            eligible = release_candidates(candidates, changed) - changed
            guards = 'tests/backend/unit/system/testing/'
            if release_sha:
                eligible.discard(guards + 'test_group_coverage.py')
            sources = {p: git('show', f'{rev}:{p}') for p in changed if p.endswith('.py')}
            for path in tests:
                exclude_changed_scans(eligible, sources[path], (root / path).read_bytes())
            if not eligible:
                break
            prior = [*identity]
            prior[2] = git('show', f'{rev}:VERSION').strip()
            # 重新生成旧文件证据，不信任历史进程环境，也不放宽日期敏感测试的日期。
            original = proofs(root, old, eligible, prior, sources=sources)
            old_runtime = {runtime_digest(root, old, prior)}
            if neutral:
                stable = runtime_digest(root, old, [prior[0], neutral, *prior[2:]])
                old_runtime.add(stable)
                current = runtime_digest(root, tree, [identity[0], neutral, *identity[2:]])
                for path in eligible:
                    if keys[path]['环境或运行配置'] == current:
                        original[path]['环境或运行配置'] = stable
            fields = sorted(changed & runtime_inputs(root, tree, identity).keys())
            if prior[2] != identity[2]:
                fields.insert(0, f'项目版本 {prior[2]} → {identity[2]}')
            if fields:
                aliases['runtime'] = (old_runtime, '、'.join(fields))
            aliases.update(original)
            if offline:
                aliases['offline'] = offline_keys(root, old, original, prior, neutral, offline)
            break
    except (OSError, ValueError, KeyError, TypeError, SyntaxError, subprocess.SubprocessError):
        return {}
    return aliases


def lookup(folder, keys, legacy_runtimes=(), *, neutral_runtime=None, past=(), day_reasons=None, migrations=None, misses=None, aliases=None, runtime_aliases=None, recover=None):
    hits, reasons, pending = {}, Counter(), {}
    restored = 0
    for name, key in keys.items():
        path = folder / (digest(name) + '.json')
        reason = '无通过记录'
        try:
            data = json.loads(path.read_text())
            previous = data['inputs']
            if not isinstance(previous, dict) or data['digest'] != digest([name, previous]):
                raise ValueError()
            history = EvidenceHistory('pytest-file', data)
            match = history.match(name, key, previous)
            if match:
                restored += int(match == 'history')
                hits[name] = key
                continue
            if callable(aliases):
                aliases = aliases()
            candidates = (aliases or {}, (aliases or {}).get('offline', {}))
            prior = next((row[name] for row in candidates
                          if name in row and history.match(name, row[name], previous)), None)
            if prior is not None:
                hits[name] = prior
                print(f'后端专项复用 {name} 已核验旧版本、运行配置和专项依赖', flush=True)
                continue
            runtime = previous.get('环境或运行配置')
            # 同一测试在不同运行环境交替预热时，按本轮运行指纹查回相应记录。
            target = key['环境或运行配置']
            if runtime != target:
                archived = folder / 'previous-runtime' / path.name
                if archived.is_file():
                    saved = json.loads(archived.read_text())
                    inputs = saved['inputs']
                    if (isinstance(inputs, dict) and inputs.get('环境或运行配置') == target
                            and saved['digest'] == digest([name, inputs])):
                        previous, runtime = inputs, target
            compatible = runtime in legacy_runtimes or runtime in (runtime_aliases or {}).get(target, ())
            if runtime in past:
                if key['环境或运行配置'] == neutral_runtime:
                    compatible = True
                elif not compatible:
                    reason = (day_reasons or {}).get(name, '日期敏感')
            migrated = compatible and previous == {**key, '环境或运行配置': runtime}
            if (compatible or runtime == key['环境或运行配置']) and migrations:
                migrated |= any(previous == {'环境或运行配置': runtime, '测试文件': key['测试文件'], **old}
                                for old in migrations.get(name, ()))
            if previous == key or migrated:
                hits[name] = previous
                continue
            if compatible or runtime in past:
                previous = {**previous, '环境或运行配置': key['环境或运行配置']}
            changed_inputs = _store['changed_fields'](previous, key)
            if changed_inputs:
                reason = '、'.join(changed_inputs) + '变化'
            if aliases and 'runtime' in aliases and runtime in aliases['runtime'][0]:
                changes = [label for label in key if label != '环境或运行配置' and previous.get(label) != key[label]]
                reason = '、'.join(changes or ['版本相关输入']) + '变化（' + aliases['runtime'][1] + '）'
        except FileNotFoundError:
            pass
        except (ValueError, KeyError, TypeError, OSError, StopIteration):
            reason = '记录损坏'
        pending[name] = reason
    if recover and pending:
        for name in recover(pending):
            if name in pending:
                hits[name] = keys[name]
                del pending[name]
    for name, reason in pending.items():
        if misses is not None:
            misses[name] = reason
        reasons[reason] += 1
        print(f'后端补测文件 {name} {reason}', flush=True)
    missing = reasons['无通过记录'] + reasons['记录损坏']
    if restored:
        print(f'后端历史找回 {restored} 个文件', flush=True)
    print(f'后端交接核对：范围内有记录 {len(keys)-missing}，复用 {len(hits)}，失效 {len(keys)-missing-len(hits)}，无有效记录 {missing}', flush=True)
    if reasons:
        print('后端补测原因 ' + '，'.join(f'{k} {n}' for k, n in reasons.items()), flush=True)
    return hits


def save(module, folder, keys, passed):
    for name in passed:
        path = folder / (digest(name) + '.json')
        with locked(path):
            history = EvidenceHistory('pytest-file', {})
            try:
                old = json.loads(path.read_text())
                inputs = old['inputs']
                if isinstance(inputs, dict) and old['digest'] == digest([name, inputs]):
                    history = EvidenceHistory('pytest-file', old)
                    if inputs != keys[name]:
                        history.put(name, inputs, inputs)
            except (OSError, ValueError, TypeError, KeyError):
                pass
            module.atomic_json(path, history.attach({'inputs': keys[name], 'digest': digest([name, keys[name]])}))
