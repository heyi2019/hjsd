"""后端全量与选测的单文件通过记录。只在隔离的候选检出目录中解析依赖。"""
import ast
from collections import Counter
from functools import lru_cache
import hashlib
import json
import subprocess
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


def function_calls(parsed):
    nodes = parsed.body
    aliases = {a.asname: a.name for stmt in ast.walk(parsed) if isinstance(stmt, ast.ImportFrom)
               for a in stmt.names if a.asname}
    # 对已知 ORM 模型取列不等同于反射调用模块函数。
    module_aliases = {a.asname or a.name.split('.')[0] for stmt in ast.walk(parsed)
                      if isinstance(stmt, (ast.Import, ast.ImportFrom))
                      if not (isinstance(stmt, ast.ImportFrom) and (stmt.module or '').startswith('app.domain.'))
                      for a in stmt.names}
    calls = {'': set()}
    for stmt in nodes:
        if isinstance(stmt, ast.If) and ast.unparse(stmt.test) == "__name__ == '__main__'":
            continue
        owner = stmt.name if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) else ''
        refs = calls.setdefault(owner, set())
        if owner and any('autouse=True' in ast.unparse(dec) for dec in stmt.decorator_list):
            calls[''].add(owner)
        for n in ast.walk(stmt):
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
            if isinstance(n, ast.Call):
                name = getattr(n.func, 'attr', getattr(n.func, 'id', ''))
                if name == '__import__' and n.args and isinstance(n.args[0], ast.Constant) and n.args[0].value == 'time':
                    continue
                if name == 'eval' and ast.unparse(n.func) == 'self._redis.eval':
                    continue
                if name in ('globals', 'eval', 'exec', '__import__', 'import_module'):
                    refs.add('<dynamic>')
                if name in ('getattr', 'setattr', 'hasattr', 'delattr') and len(n.args) >= 2:
                    attr = n.args[1]
                    if isinstance(attr, ast.Constant) and isinstance(attr.value, str):
                        refs.update((attr.value, '@' + attr.value))
                    elif isinstance(n.args[0], ast.Name) and n.args[0].id in module_aliases:
                        refs.add('<dynamic>')
            if isinstance(n, ast.Constant) and isinstance(n.value, str) and n.value.startswith('app.'):
                last = n.value.rsplit('.', 1)[-1]
                refs.update((last, '@' + last))
    return calls


def requests_in(parsed):
    """还原请求动词及路径段，保留 f-string 参数占位。"""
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


def changed_functions(before, after):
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
    for name in changed:
        for node in (old.get(name), new[name]):
            if node is None:
                continue
            if node.decorator_list or any(isinstance(n, ast.Call) for param in (
                    *node.args.defaults, *node.args.kw_defaults, node.returns,
                    *(a.annotation for a in [*node.args.posonlyargs, *node.args.args, *node.args.kwonlyargs]))
                    if param for n in ast.walk(param)):
                return None
    return changed, bindings


def proofs(root, tree, files, identity, *, parent=None, migrations=None):
    changed = {p for p in tree if tree[p] != parent[p]} if (
        parent and migrations is not None and tree.keys() == parent.keys()) else set()
    calls, clients, routes, links, reexports = {}, {}, {}, {}, {}
    full = identity[0] == '后端全量'
    runtime = runtime_digest(root, tree, identity)

    foundation = {p for p in tree if p.startswith(('backend/app/core/', 'backend/app/domain/'))}
    server = {p for p in tree if p.startswith(('backend/', 'tests/backend/integration/shared/'))}

    if full:
        server.discard(RUNNER)

    server_key = digest({p: tree[p] for p in server})
    prior_server = digest({p: parent[p] for p in server}) if changed else None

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
        if changed:
            calls[path] = function_calls(parsed)
            if path.startswith('tests/') and Path(path).name != 'conftest.py':
                if any(isinstance(n, ast.arg) and n.arg in ('client', 'seeded_client', 'app')
                       for n in ast.walk(parsed)):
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
    def broad():
        return digest(tree)

    @lru_cache(None)
    def delta(item):
        if not item.startswith('backend/app/') or not item.endswith('.py') or item in foundation:
            return None
        try:
            mode, kind, oid = parent[item].split()
            if mode != '100644' or kind != 'blob' or not tree[item].startswith('100644 blob '):
                return None
            old = subprocess.check_output(['git', 'cat-file', 'blob', oid], cwd=root,
                                          stderr=subprocess.DEVNULL, timeout=5)
            return changed_functions(old, (root / item).read_bytes())
        except (KeyError, OSError, SyntaxError, ValueError, subprocess.SubprocessError, RecursionError):
            return None

    def untouched(item, used):
        changes = delta(item)
        if changes is None:
            return False
        functions, bindings = changes
        # 同名第三方符号可能从别处直接导入，只有经当前模块访问时才算当前模块的依赖。
        published = reexports.get(item, set())
        return not ('*' in published or functions & used or bindings & published
                    or any('@' + name in used for name in bindings))

    def dependencies(path):
        test = Path(path)
        scope = CONTRACTS.get(test.name) if test.parent.as_posix() == 'tests/backend/unit/system/release' else None
        if test.parent.as_posix() == 'tests/backend/unit/system/testing':
            scope = SCANS.get(test.name)
        if not scope and path.startswith('tests/backend/unit/system/'):
            return {'跨目录契约输入': broad()}
        selected = {p for p in tree if p.startswith(scope)} if scope else set()
        pending = [path]
        for directory in test.parents:
            for name in ('conftest.py', '__init__.py'):
                fixture = str(directory / name)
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
        static = (selected | seen) - {path}
        affected = changed.intersection(static)
        if affected and not scope and path not in changed and not affected.intersection(selected):
            # 仍保留原服务端指纹。仅在公共依赖变化时，沿测试和路由补齐间接调用。
            used, modules = trace(path)
            if uses_server:
                for item in changed.intersection(server):
                    if item in modules or not item.startswith('backend/app/') or item.startswith((
                            'backend/app/settings/', 'backend/app/core/', 'backend/app/domain/')) or (
                            item.count('/') == 2 or not item.endswith('.py')):
                        affected.add(item)
            if used is not None and all(untouched(item, used) for item in affected):
                old = {'引用依赖': digest({p: parent[p] for p in static})}
                if uses_server:
                    old['服务端及数据库夹具'] = prior_server
                migrations[path] = old
        result = {'引用依赖': digest({p: tree[p] for p in static})}
        if uses_server:
            result['服务端及数据库夹具'] = server_key
        return result

    if changed:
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

    def trace(path):
        imports(path)
        reached = set()
        pending = [(path, name) for name in calls[path]]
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
            if not owner and item in clients:
                if not clients[item] or any(not endpoints(url) for url in clients[item]):
                    return None, set()
                for url in clients[item]:
                    pending.extend(endpoints(url) - seen)
            pending.extend(edges(item, owner, fixtures if item.startswith('tests/') else ()) - seen)
        return (None if '<dynamic>' in reached else reached), {item for item, _ in seen}

    return {p: {'环境或运行配置': runtime, '测试文件': tree[p], **dependencies(p)}
            for p in sorted(files)}


def lookup(folder, keys, legacy_runtime=None, *, migrations=None):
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
            if migrations and name in migrations:
                runtime = previous.get('环境或运行配置')
                if runtime and runtime in (key['环境或运行配置'], legacy_runtime):
                    migrated = previous == {'环境或运行配置': runtime, '测试文件': key['测试文件'], **migrations[name]}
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
