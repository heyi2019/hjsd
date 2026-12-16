#!/usr/bin/env python3
"""检查临时文件名、后端 Python 命名和可明确判断的测试目录。"""
from __future__ import annotations

import argparse
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE_DIRS = ("backend/app", "frontend/src", "frontend/H5", "tests/backend", "tests/frontend", "tests/e2e")
EXTENSIONS = {".py", ".ts", ".tsx", ".css"}
VAGUE_NAMES = {"misc", "temp", "new", "final"}
PYTHON_STEM = re.compile(r"[a-z_][a-z0-9_]*\Z")


def invalid_names(root: Path) -> list[Path]:
    return sorted(
        path.relative_to(root)
        for directory in SOURCE_DIRS
        for path in (root / directory).rglob("*")
        if path.is_file() and path.suffix.lower() in EXTENSIONS and (
            path.stem.lower() in VAGUE_NAMES
            or (directory in {"backend/app", "tests/backend"} and path.suffix == ".py"
                and not PYTHON_STEM.fullmatch(path.stem))
        )
    )


def misplaced_tests(root: Path) -> list[Path]:
    backend = root / "tests/backend"
    # 仅仓库定位和跨测试层的 pytest 配置留在根目录。
    allowed = {"_repo.py", "conftest.py", "__init__.py"}
    invalid = [p.relative_to(root) for p in backend.glob("*.py") if p.name not in allowed]
    frontend = root / "tests/frontend"
    for domain in ("business", "customers", "finance", "operations", "settings", "workbench"):
        modules: dict[str, set[Path]] = {}
        for source in (root / "frontend/src" / domain).rglob("*.tsx"):
            modules.setdefault(source.stem, set()).add(source.parent)
        for test in frontend.glob(f"*/{domain}/*.test.tsx"):
            parents = modules.get(test.name.split(".", 1)[0], set())
            if len(parents) == 1 and next(iter(parents)) != root / "frontend/src" / domain:
                invalid.append(test.relative_to(root))
    return sorted(invalid)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT, help="仓库根目录")
    root = parser.parse_args().root.resolve()
    missing = [directory for directory in SOURCE_DIRS if not (root / directory).is_dir()]
    if missing:
        print("文件命名检查目录不存在：")
        for directory in missing:
            print(f"  {directory}")
        return 1
    invalid = invalid_names(root)
    if invalid:
        print("文件名不符合规范：")
        for path in invalid:
            print(f"  {path.as_posix()}")
    misplaced = misplaced_tests(root)
    if misplaced:
        print("测试文件应归入对应模块或测试层的共享目录：")
        for path in misplaced:
            print(f"  {path.as_posix()}")
    if invalid or misplaced:
        return 1
    print("文件命名与测试目录检查通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
