"""已核对的局部影响映射；未知源码和非纯注册变更继续交给全量兜底。"""
from __future__ import annotations

import ast
import json
import subprocess
from pathlib import Path

# 高风险用例仍为 P0；这里只描述实现和依赖的可验证边界。
IMPORT_PREFIXES = ('backend/app/finance/studio_import/',)
IMPORT_FILES = {'backend/app/finance/payroll/importing.py', 'backend/app/finance/payroll/import_router.py', 'backend/app/finance/payroll/import_workbook.py'}
IMPORT_APIS = {'frontend/src/shared/api/studioImport.api.ts', 'frontend/src/shared/api/payrollImport.api.ts'}
IMPORT_ROUTERS = {'app.finance.studio_import.router', 'app.finance.payroll.import_router'}
IMPORT_SPECS = ('tests/e2e/settings/modal-settings.spec.ts', 'tests/e2e/finance/other-integration.spec.ts')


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
CROSS_FINANCE_PREFIXES = ('backend/app/finance/payroll/writes', 'backend/app/finance/payroll/order_locks',
                         'backend/app/finance/payroll/commission_orders')


def local_finance(path: str) -> bool:
    return path.startswith(LOCAL_FINANCE_PREFIXES) and not path.startswith(CROSS_FINANCE_PREFIXES)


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


def shared_ui_scope(root: Path, paths: list[str]) -> dict | None:
    """组件测试与浏览器规格使用同一份 TypeScript 引用图。任一文件缺少证据均不选测。"""
    if not paths:
        return {'consumers': [], 'tests': []}
    try:
        result = subprocess.run(
            ['node', str(root / 'frontend/scripts/testing/shared-ui-impact.mjs'), str(root), *paths],
            cwd=root, capture_output=True, text=True, check=True, timeout=30,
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
