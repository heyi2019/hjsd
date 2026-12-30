"""后端全量与选测的单文件通过记录。只在隔离的候选检出目录中解析依赖。"""
import ast
from collections import Counter
from functools import lru_cache
import hashlib
import json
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
SCANS = {
    'test_db_channel.py': ('tests/backend/',),
    'test_promise_declaration.py': ('tests/', 'docs/testing/', 'frontend/', 'backend/'),
    'test_group_coverage.py': ('tests/', 'docs/', 'backend/', 'frontend/', 'scripts/', '.github/'),
}
RUNTIME = ('backend/requirements', 'backend/alembic', 'backend/migrations/', 'backend/scripts/',
           'backend/run_regression.py', 'scripts/ops/test-local', 'scripts/ops/release/backend_evidence.py',
           'scripts/ops/release/file_evidence.py', 'tests/manifest.json')
DYNAMIC = {'run_path', 'run_module', 'open', 'read_text', 'read_bytes', 'glob', 'rglob', 'iterdir',
           'import_module', '__import__', 'spec_from_file_location', 'exec', 'eval', 'run', 'Popen',
           'check_call', 'check_output', 'getfixturevalue'}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


RUNNER = 'backend/run_regression.py'
EVIDENCE = {'scripts/ops/release/backend_evidence.py', 'scripts/ops/release/file_evidence.py'}


def ci_contract(source):
    """仅剔除 ci 不执行的 changed 分支及其专用声明，保留收集、参数和实际执行逻辑。"""
    tree = ast.parse(source)
    body = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef):
            if node.name in {'_is_document', 'is_structural_change'} and not node.decorator_list:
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
    reserved = {'_is_document', 'is_structural_change', 'PR_TEMPLATE', 'DOCUMENT_CONTRACT', 'NON_STRUCTURAL_FILES'}
    if any(isinstance(node, ast.Name) and node.id in reserved for node in ast.walk(tree)):
        return ast.dump(ast.parse(source))
    return ast.dump(tree)


def runtime_digest(root, tree, identity):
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
    return digest([identity, common])


def proofs(root, tree, files, identity):
    full = identity[0] == '后端全量'
    runtime = runtime_digest(root, tree, identity)

    foundation = {p for p in tree if p.startswith(('backend/app/core/', 'backend/app/domain/'))}
    server = {p for p in tree if p.startswith(('backend/', 'tests/backend/integration/shared/'))}

    if full:
        server.discard(RUNNER)

    server_key = digest({p: tree[p] for p in server})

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
        parsed = ast.parse((root / path).read_bytes())
        found, resources = set(), set()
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
            bases = ['', 'backend', 'tests/backend', str(Path(path).parent)]
            if isinstance(node, ast.ImportFrom):
                if node.level:
                    bases = [str(Path(path).parents[node.level - 1])]
                prefix = node.module or ''
                names = [prefix, *[(prefix + '.' + a.name).strip('.') for a in node.names]]
            else:
                names = [a.name for a in node.names]
            for name in names:
                for base in bases:
                    found.update(resolve(base, name))
        return found, resources, dynamic, database

    @lru_cache(None)
    def broad():
        return digest(tree)

    def dependencies(path):
        test = Path(path)
        scope = CONTRACTS.get(test.name) if test.parent.as_posix() == 'tests/backend/unit/system/release' else None
        if test.parent.as_posix() == 'tests/backend/unit/system/testing':
            scope = SCANS.get(test.name)
        if not scope and path.startswith('tests/backend/unit/system/'):
            return {'跨目录契约输入': broad()}
        selected = {p for p in tree if p.startswith(scope)} if scope else set()
        pending = [path]
        for parent in test.parents:
            for name in ('conftest.py', '__init__.py'):
                fixture = str(parent / name)
                if fixture in tree:
                    if fixture == 'tests/backend/conftest.py':
                        # 公共夹具注册整个 API。使用数据库或客户端时扩大校验，其余只核对夹具及基础环境。
                        selected.add(fixture)
                        selected.update(foundation)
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
                return {'动态依赖范围': broad()}
            pending.extend(refs - seen)
        result = {'引用依赖': digest({p: tree[p] for p in selected | seen if p != path})}
        if uses_server:
            result['服务端及数据库夹具'] = server_key
        return result

    return {p: {'环境或运行配置': runtime, '测试文件': tree[p], **dependencies(p)}
            for p in sorted(files)}


def lookup(folder, keys, legacy_runtime=None):
    hits, reasons = {}, Counter()
    for name, key in keys.items():
        path = folder / (digest(name) + '.json')
        reason = '无通过记录'
        try:
            data = json.loads(path.read_text())
            previous = data['inputs']
            if not isinstance(previous, dict) or data['digest'] != digest([name, previous]):
                raise ValueError()
            migrated = legacy_runtime and previous == {**key, '环境或运行配置': legacy_runtime}
            if previous == key or migrated:
                hits[name] = previous
                continue
            reason = next(label + '变化' for label in key if previous.get(label) != key[label])
        except FileNotFoundError:
            pass
        except (ValueError, KeyError, TypeError, OSError, StopIteration):
            reason = '记录损坏'
        reasons[reason] += 1
        print(f'后端补测文件 {name} {reason}', flush=True)
    if reasons:
        print('后端补测原因 ' + '，'.join(f'{k} {n}' for k, n in reasons.items()), flush=True)
    return hits


def save(module, folder, keys, passed):
    for name in passed:
        module.atomic_json(folder / (digest(name) + '.json'),
                           {'inputs': keys[name], 'digest': digest([name, keys[name]])})
