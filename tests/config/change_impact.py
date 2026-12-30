"""按业务目录、功能台账和 Python 反向依赖关联已登记的回归文件。"""
import ast
import csv
from collections import defaultdict
from pathlib import Path

from catalog import BACKEND_FILE_TO_FUNC, CROSS_MODULE_FILES


def consumers(root, sources, tests):
    """只解析源码，不加载应用。包导入同时考虑子模块和包本身。"""
    reverse = defaultdict(set)
    files = [p.relative_to(root).as_posix() for p in (root / "backend/app").rglob("*.py")]
    for path in files + tests:
        package = Path(path).parent.parts[1:]
        code = (root / path).read_text(encoding="utf-8-sig")
        for node in ast.walk(ast.parse(code, filename=path)):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    reverse[alias.name].add(path)
            elif isinstance(node, ast.ImportFrom):
                prefix = package[:len(package) - node.level + 1] if node.level else ()
                module = ".".join((*prefix, node.module) if node.module else prefix)
                reverse[module].add(path)
                for alias in node.names:
                    reverse[f"{module}.{alias.name}"].add(path)

    seen = set(sources)
    pending = list(sources)
    while pending:
        path = pending.pop()
        if path.startswith("backend/app/"):
            module = ".".join(Path(path).with_suffix("").parts[1:]).removesuffix(".__init__")
            for caller in reverse[module] - seen:
                # 应用工厂统一挂载所有路由，不能由此推断所有启动测试都依赖当前功能。
                if caller in {"backend/app/api.py", "backend/app/main.py"}:
                    continue
                seen.add(caller)
                pending.append(caller)
    return seen


def _rows(root, name):
    with (root / "docs/testing" / name).open(encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def _scope(path):
    parts = Path(path).parts
    if len(parts) >= 5 and "shared" not in parts and not parts[3].startswith("_"):
        return parts[2:4]
    return None


def related_tests(root, sources, tests):
    """缺少对应目录、功能证据或完整依赖时保留原分组。"""
    if not sources or any(not p.endswith(".py") or not _scope(p) or p.endswith("/__init__.py")
                          for p in sources):
        return None
    mirrored = defaultdict(set)
    features = defaultdict(set)
    for test in tests:
        mirrored[Path(test).parts[3:5]].add(test)
        feature = BACKEND_FILE_TO_FUNC.get(Path(test).name)
        if feature:
            features[test].add(feature)
    if any(not mirrored[_scope(p)] for p in sources):
        return None

    try:
        for row in _rows(root, "测试用例库.csv"):
            test = row["自动化测试文件及函数"].split("::")[0]
            if test.startswith("tests/backend/") and row["功能编号"]:
                features[test].add(row["功能编号"])
        ledger = [row for row in _rows(root, "测试元数据台账.csv") if row["记录类型"] == "FEATURE"]
        affected = consumers(root, sources, tests)
    except (OSError, SyntaxError, UnicodeError, csv.Error, KeyError):
        return None

    selected = set()
    ids = set()
    for path in affected:
        if not path.startswith("backend/app/"):
            continue
        scope = _scope(path)
        if not scope and path.endswith("/router.py"):
            continue
        if not mirrored[scope]:
            return None
        selected.update(mirrored[scope])
        for row in ledger:
            for entry in row["代码域/路由"].split(";"):
                prefix = entry.strip().rstrip("/")
                if len(Path(prefix).parts) >= 4 and (path == prefix or path.startswith(prefix + "/")):
                    ids.add(row["功能编号"])
    for test in selected:
        ids.update(features[test])
    if not ids or any(not features[test] for test in selected):
        return None
    modules = {row["模块"] for row in ledger if row["功能编号"] in ids}
    if not modules:
        return None
    for test in tests:
        if features[test] & ids or CROSS_MODULE_FILES.get(Path(test).name, set()) & modules:
            selected.add(test)
    # 直接引用者单独补入，避免应用工厂的测试反向展开整个系统模块。
    selected.update(affected.intersection(tests))
    return sorted(ids), [test for test in tests if test in selected]
