#!/usr/bin/env python3
"""对应用源码的文件和各级包依赖分别运行 Tarjan 环检测。

AST 覆盖绝对与相对导入、包入口及函数内延迟导入。文件之间即使没有直接
闭环，同一业务域的多个文件也可能共同形成跨域循环。仅解析源码，不加载应用。
"""
from __future__ import annotations

import ast
import sys
from importlib.util import resolve_name
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "app"


def _module_name(path: Path) -> str:
    target = path.parent if path.name == "__init__.py" else path.with_suffix("")
    return ".".join(target.relative_to(APP.parent).parts)


def _import_targets(path: Path, modules: dict[str, Path]) -> set[Path]:
    """读取所有静态导入，兼顾包本身及 from 包 import 子模块。"""
    package = ".".join(path.parent.relative_to(APP.parent).parts)
    tree = ast.parse(path.read_bytes(), filename=str(path))
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            required = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            base = resolve_name("." * node.level + (node.module or ""), package)
            required = [base]
            # from 后的成员既可能是子模块，也可能是包内定义的属性。
            names.update(f"{base}.{alias.name}" for alias in node.names)
        else:
            continue
        for name in required:
            if name.partition(".")[0] == APP.name and name not in modules:
                raise ImportError(f"{path}:{node.lineno} 找不到内部模块 {name}")
            names.add(name)
    return {modules[name] for name in names if name in modules and modules[name] != path}


def _cycles(graph: dict[Path, set[Path]]) -> list[list[Path]]:
    """返回互相可达的循环分量，分量内的排序不代表实际调用顺序。"""
    index = 0
    stack: list[Path] = []
    on_stack: set[Path] = set()
    ids: dict[Path, int] = {}
    low: dict[Path, int] = {}
    components: list[list[Path]] = []

    def strongconnect(vertex: Path) -> None:
        nonlocal index
        ids[vertex] = low[vertex] = index
        index += 1
        stack.append(vertex)
        on_stack.add(vertex)
        for neighbour in graph[vertex]:
            if neighbour not in ids:
                strongconnect(neighbour)
                low[vertex] = min(low[vertex], low[neighbour])
            elif neighbour in on_stack:
                low[vertex] = min(low[vertex], ids[neighbour])
        if low[vertex] == ids[vertex]:
            component: list[Path] = []
            while True:
                item = stack.pop()
                on_stack.discard(item)
                component.append(item)
                if item == vertex:
                    break
            if len(component) > 1:
                components.append(component)

    for path in graph:
        if path not in ids:
            strongconnect(path)

    return components


def _group_dependencies(graph: dict[Path, set[Path]], depth: int) -> dict[Path, set[Path]]:
    """按 app 下的路径层级合并模块，保留域根单文件功能，忽略组内边。"""
    owners = {path: APP.joinpath(*path.relative_to(APP).parts[:depth]) for path in graph}
    grouped: dict[Path, set[Path]] = {}
    for path, targets in graph.items():
        owner = owners[path]
        grouped.setdefault(owner, set()).update(owners[t] for t in targets if owners[t] != owner)
    return grouped


def main() -> int:
    modules: dict[str, Path] = {}
    try:
        for path in APP.rglob("*.py"):
            name = _module_name(path)
            if name in modules:
                raise ValueError(f"模块 {name} 重名：{modules[name]}、{path}")
            modules[name] = path
        graph = {path: _import_targets(path, modules) for path in modules.values()}
    except (OSError, SyntaxError, ImportError, ValueError) as exc:
        print(f"全局无环门禁无法完整解析：{exc}")
        return 1
    edges = sum(map(len, graph.values()))
    if not edges:
        print(f"全局无环门禁未检测到内部依赖，请检查扫描范围：{APP}（{len(graph)} 个文件）")
        return 1

    failed = False
    max_depth = max(len(path.relative_to(APP).parts) for path in graph) - 1
    for depth in range(max_depth + 1):
        label = f"第 {depth} 级包" if depth else "文件"
        dependencies = _group_dependencies(graph, depth) if depth else graph
        for component in _cycles(dependencies):
            names = "、".join(str(path.relative_to(APP)) for path in sorted(component))
            print(f"全局无环门禁失败：{label}循环依赖：{names}")
            failed = True
    if failed:
        return 1
    print(f"全局无环门禁通过：{len(graph)} 个文件，{edges} 条内部依赖，文件与 {max_depth} 层包均无环")
    return 0


if __name__ == "__main__":
    sys.exit(main())
