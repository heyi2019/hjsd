"""本地发布与 CI 共用的后端静态检查清单。"""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import time


STATIC_GATES = {
    "后端静态检查": ("python", "run_regression.py", "lint"),
    "导入分层": ("lint-imports",),
    "共享层检查": ("python", "scripts/checks/check_shared_layer.py"),
    "全局无环": ("python", "scripts/checks/check_no_cycles.py"),
    "中文文案": ("python", "scripts/checks/check_labels.py"),
    "数据库治理": ("python", "../scripts/ops/database_governance.py", "--all"),
    "文件命名": ("python", "scripts/checks/check_file_names.py"),
}


def static_commands(backend: Path, python: Path) -> list[tuple[str, Path, list[str]]]:
    commands = []
    for title, (tool, *args) in STATIC_GATES.items():
        executable = python if tool == "python" else python.with_name(tool)
        commands.append((title, backend, [str(executable), *args]))
    return commands


def main() -> int:
    backend = Path(__file__).resolve().parents[2]
    summary = ["## 静态检查", "| 检查 | 结果 | 耗时（秒） |", "| --- | --- | ---: |"]
    failed = False
    for title, cwd, args in static_commands(backend, Path(sys.executable)):
        print(f"==> {title}", flush=True)
        start = time.monotonic()
        try:
            code = subprocess.run(args, cwd=cwd).returncode
        except OSError as exc:
            print(f"{title} 无法启动，{exc}", file=sys.stderr)
            code = 1
        failed |= bool(code)
        row = f"| {title} | {'失败' if code else '通过'} | {time.monotonic() - start:.1f} |"
        print(row, flush=True)
        summary.append(row)
    if output := os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(output, "a", encoding="utf-8") as stream:
            print(*summary, sep="\n", file=stream)
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
