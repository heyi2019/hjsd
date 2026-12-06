#!/usr/bin/env python3
"""检查临时文件名和后端 Python 文件命名。"""
from __future__ import annotations

import argparse
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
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
        return 1
    print("文件命名检查通过")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
