"""本地浏览器按变更分级运行。共享发布规则，不读取生产环境。"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"
MOCK = "mock-ui"


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=ROOT, timeout=30).decode()


def plan_for_worktree(ref: str) -> dict:
    full = {"severity": "P0", "mode": "full", "reason": "基准或影响范围无法确认"}
    try:
        base = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").strip()
        git("merge-base", "--is-ancestor", base, "HEAD")
        tracked = git("diff", "--no-renames", "--name-only", "-z", base, "--")
        added = git("ls-files", "--others", "--exclude-standard", "-z")
        paths = sorted(set((tracked + added).split("\0")) - {""})
        if not paths or any(not (ROOT / path).is_file() or (ROOT / path).is_symlink() for path in paths):
            return full
        classify = runpy.run_path(str(ROOT / "scripts/ops/local_release.py"))["classify_test_paths"]
        plan = classify(base, None, paths, browser_only=True)
    except (OSError, UnicodeError, subprocess.SubprocessError, ValueError, SyntaxError):
        return full
    if plan["severity"] == "P0":
        return {**full, "reason": plan.get("reason", "关键业务变更")}
    return plan


def specs(suites: list[dict]):
    for suite in suites:
        yield from suite.get("specs", [])
        yield from specs(suite.get("suites", []))


def commands(plan: dict) -> list[list[str]]:
    if plan["mode"] in ("unit", "static") or plan.get("e2e_mode") == "none":
        return []
    pattern = plan.get("e2e_grep")
    args = ["--grep", pattern] if pattern else []
    # 只收集，不启动后端。使用与执行相同的 Playwright 标题与标签匹配规则。
    output = subprocess.check_output([
        str(ROOT / "node_modules/.bin/playwright"), "test", "--config", "playwright.mock.config.ts",
        "--list", "--reporter=json", *args,
    ], cwd=FRONTEND, env={**os.environ, "ERP_E2E_INVENTORY": "1"})
    report = json.loads(output)
    selected = list(specs(report["suites"]))
    if report.get("errors") or not selected:
        raise RuntimeError("浏览器用例收集异常，不能按空集通过")
    # Playwright JSON 报告中的标签没有 @，命令行 grep 匹配带 @ 的标题。
    mocked = sum(any(tag.lstrip("@") == MOCK for tag in spec["tags"]) for spec in selected)
    print(f"Mock {mocked} 条，隔离联调 {len(selected) - mocked} 条", flush=True)
    jobs = []
    if mocked:
        jobs.append(["npm", "run", "test:e2e:mock", "--", *args, "--output=../outputs/e2e-mock-results"])
    if mocked < len(selected):
        jobs.append(["npm", "run", "test:e2e:full", "--", "--grep-invert", r"@mock-ui\b", *args])
    return jobs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="HEAD", help="工作区比较基准，默认 HEAD")
    parser.add_argument("--list", action="store_true", help="预览计划，不构建、不连接数据库")
    args = parser.parse_args()
    plan = plan_for_worktree(args.base)
    print(plan["severity"], plan["mode"], plan.get("reason", ""), flush=True)
    jobs = commands(plan)
    if not jobs:
        print("本次只需非浏览器检查")
    failed = False
    for job in jobs:
        print(json.dumps(job, ensure_ascii=False), flush=True)
        if not args.list:
            failed |= subprocess.run(job, cwd=FRONTEND).returncode != 0
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
