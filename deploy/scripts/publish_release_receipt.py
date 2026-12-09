#!/usr/bin/env python3
"""部署核验成功后写入只含版本和发布时间的公开凭据。"""
from __future__ import annotations

import argparse
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path


def validate_time(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(
        r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})", value
    ):
        raise ValueError("发布时间必须包含日期、时间和时区")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("发布时间无效") from exc
    if parsed.utcoffset() is None:
        raise ValueError("发布时间必须包含时区")
    return value


def write_release_receipt(version: str, published_at: str, directory: Path) -> str:
    if not re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", version):
        raise ValueError("版本号无效")
    validate_time(published_at)
    if directory.is_symlink():
        raise ValueError("凭据目录不能是符号链接")
    directory.mkdir(mode=0o755, parents=True, exist_ok=True)
    target = directory / f"{version}.json"
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            os.fchmod(stream.fileno(), 0o644)
            json.dump({"version": version, "published_at": published_at}, stream, ensure_ascii=False)
            stream.write("\n")
        except Exception:
            temporary.unlink(missing_ok=True)
            raise
    try:
        try:
            os.link(temporary, target)
            return published_at
        except FileExistsError:
            if target.is_symlink() or not target.is_file():
                raise ValueError("已有发布凭据不安全")
            existing = json.loads(target.read_text(encoding="utf-8"))
            if not isinstance(existing, dict) or existing.keys() != {"version", "published_at"} or existing["version"] != version:
                raise ValueError("已有发布凭据无效")
            return validate_time(existing["published_at"])
    finally:
        temporary.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("version")
    parser.add_argument("published_at", nargs="?", default=None)
    args = parser.parse_args()
    published_at = args.published_at or datetime.now(timezone.utc).isoformat()
    directory = Path(__file__).resolve().parents[2] / "release-info"
    print(write_release_receipt(args.version, published_at, directory))


if __name__ == "__main__":
    main()
