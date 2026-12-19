#!/usr/bin/env python3
"""推送固定的干净 dev 候选，提供大包上传进度、超时及最多一次安全重试。"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import signal
import subprocess

ROOT = Path(__file__).resolve().parents[2]
TRANSPORT = ["git", "-c", "http.version=HTTP/1.1", "-c", "http.lowSpeedLimit=1024", "-c", "http.lowSpeedTime=60"]


def read_git(root: Path, *args: str) -> str:
    return subprocess.check_output(
        [*TRANSPORT, *args], cwd=root, text=True, timeout=45,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
    ).strip()


def remote_commit(root: Path) -> str:
    rows = read_git(root, "ls-remote", "--exit-code", "origin", "refs/heads/dev").split()
    if len(rows) != 2 or rows[1] != "refs/heads/dev":
        raise ValueError("无法核对远端 dev")
    return rows[0]


def push_command(commit: str, dry_run: bool) -> list[str]:
    return [*TRANSPORT, "push", "--progress", *(["--dry-run"] if dry_run else []),
            "origin", f"{commit}:refs/heads/dev"]


def run_push(root: Path, commit: str, dry_run: bool) -> int:
    process = subprocess.Popen(push_command(commit, dry_run), cwd=root, start_new_session=True,
                               env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    try:
        return process.wait(timeout=600)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
        raise


def validate_snapshot(root: Path, commit: str) -> None:
    if (read_git(root, "branch", "--show-current") != "dev"
            or read_git(root, "rev-parse", "HEAD") != commit
            or read_git(root, "status", "--porcelain", "--untracked-files=normal")):
        raise ValueError("上传期间候选提交或工作区变化，已停止")


def push_dev(root: Path = ROOT, *, dry_run: bool = False) -> int:
    if read_git(root, "branch", "--show-current") != "dev":
        raise ValueError("只允许从 dev 推送发布候选")
    if read_git(root, "status", "--porcelain", "--untracked-files=normal"):
        raise ValueError("存在未提交文件，请先隔离并提交获准范围")
    commit, baseline = read_git(root, "rev-parse", "HEAD"), remote_commit(root)
    if baseline == commit:
        print(f"远端 dev 已是候选 {commit[:12]}", flush=True)
        return 0
    read_git(root, "merge-base", "--is-ancestor", baseline, commit)
    for attempt in range(2):
        validate_snapshot(root, commit)
        print(f"上传固定候选 {commit[:12]}，第 {attempt + 1}/2 次（HTTP/1.1，最多10分钟，低速60秒中止）", flush=True)
        try:
            code = run_push(root, commit, dry_run)
        except subprocess.TimeoutExpired:
            code = 1
        current = remote_commit(root)
        validate_snapshot(root, commit)
        if current == commit or (dry_run and code == 0):
            return 0
        if current != baseline:
            raise ValueError("远端 dev 已变化，停止重试；不会强推")
        if code == 0:
            raise ValueError("上传返回成功，但远端提交未匹配")
    raise RuntimeError("上传连续失败，候选已保留；修复网络后可重新执行")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="只读验证推送计划，不更新远端")
    arguments = parser.parse_args()
    try:
        raise SystemExit(push_dev(dry_run=arguments.dry_run))
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
        parser.exit(1, f"候选上传中止：{exc}\n")
