"""隔离、升版和耗时检查前，只读核对指定提交与线上基准。"""
from __future__ import annotations

from pathlib import Path
import re
import subprocess


def _git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, timeout=15)
    except subprocess.TimeoutExpired as exc:
        raise ValueError("发布基准核对超时，请检查本地 Git 状态") from exc


def _relation(root: Path, base: str, commit: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{40}", base or ""):
        return "unknown"
    if _git(root, "cat-file", "-e", f"{base}^{{commit}}").returncode:
        return "unknown"
    result = _git(root, "merge-base", "--is-ancestor", base, commit)
    return {0: "ancestor", 1: "diverged"}.get(result.returncode, "unknown")


def require_production_base(root: Path, production: dict, commit: str) -> None:
    """已知线上提交不能被旧候选遗漏；未知线上提交仍由原选测逻辑回退全量。"""
    base = production.get("commit", "")
    if not base:
        return
    relation = _relation(root, base, commit)
    if relation == "unknown":
        raise ValueError("线上提交对象不可核验，请先获取发布基准；尚未运行测试或构建")
    if relation == "diverged":
        raise ValueError("候选未包含线上提交，请在核对基准后仅叠加本次改动；尚未运行测试或构建")


def inspect_candidate(root: Path, source: str, remote: str, production: dict) -> dict:
    if not re.fullmatch(r"[0-9a-f]{40}", remote):
        raise ValueError("远端 dev 提交格式无效，无法核对发布基准")
    resolved = _git(root, "rev-parse", "--verify", "--end-of-options", f"{source}^{{commit}}")
    if resolved.returncode or not re.fullmatch(r"[0-9a-f]{40}", resolved.stdout.strip()):
        raise ValueError("指定提交不存在，无法准备发布计划")
    commit = resolved.stdout.strip()
    source_relation = _relation(root, production.get("commit", ""), commit)
    remote_relation = _relation(root, remote, commit)
    remote_production = _relation(root, production.get("commit", ""), remote) if _git(
        root, "cat-file", "-e", f"{remote}^{{commit}}"
    ).returncode == 0 else "unknown"
    if not production.get("commit"):
        recommendation = "线上提交无法确认，准备时回退全量；先核对远端和本次范围"
    elif "unknown" in (source_relation, remote_relation, remote_production):
        recommendation = "先获取缺失基准并核对；不要创建发布目录或运行测试"
    elif remote_production != "ancestor":
        recommendation = "远端 dev 未包含线上提交，先处理基准分叉"
    elif source_relation != "ancestor" or remote_relation != "ancestor":
        recommendation = "在已核对的 origin/dev 上仅重放指定提交，再准备版本"
    else:
        recommendation = "可沿用该候选准备版本，无需重建隔离目录"
    version = production.get("version", "")
    next_version = None
    if re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version):
        major, minor, patch = map(int, version.split("."))
        next_version = f"{major}.{minor}.{patch + 1}"
    return {
        "source_commit": commit, "production_version": version,
        "production_commit": production.get("commit", ""), "remote_dev": remote,
        "production_in_source": source_relation, "remote_in_source": remote_relation,
        "production_in_remote": remote_production, "suggested_patch_version": next_version,
        "recommendation": recommendation,
    }
