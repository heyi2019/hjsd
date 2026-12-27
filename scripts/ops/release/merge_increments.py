"""Replay only recorded source commits in an isolated Git index before release."""
import json
import os
import re
import runpy
import subprocess
import sys
import tempfile
from pathlib import Path


def reconcile(root, state, candidate="HEAD", *, stage=False):
    env = dict(os.environ)
    def git(*args, data=None, check=True, isolated=False):
        return subprocess.run(["git", *args], cwd=root, input=data, capture_output=True,
                              env=env if isolated else None, check=check)

    head = git("rev-parse", "--verify", "--end-of-options", candidate + "^{commit}").stdout.decode().strip()
    included, pending = [], []
    with tempfile.TemporaryDirectory(prefix="erp-increment-") as tmp:
        env["GIT_INDEX_FILE"] = str(Path(tmp) / "index")
        objects = Path(tmp) / "objects"
        objects.mkdir()
        original = git("rev-parse", "--path-format=absolute", "--git-path", "objects").stdout.decode().strip()
        env["GIT_OBJECT_DIRECTORY"] = str(objects)
        env["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = original
        git("read-tree", head, isolated=True)
        for commit in state["commits"]:
            if not re.fullmatch("[0-9a-f]{40}", commit) or git("cat-file", "-e", commit + "^{commit}", check=False).returncode:
                raise ValueError(f"无法定位增量源码提交 {commit}")
            ancestor = not git("merge-base", "--is-ancestor", commit, head, check=False).returncode
            parents = git("rev-list", "--parents", "-1", commit).stdout.split()
            if ancestor and len(parents) != 2:
                included.append(commit)
                continue
            if len(parents) != 2:
                raise ValueError(f"无法自动重放合并提交或根提交 {commit}")
            patch = git("diff", "--binary", "--full-index", "--no-renames", parents[1], commit).stdout
            if ancestor and patch and not git("apply", "--cached", "--check", data=patch,
                                             isolated=True, check=False).returncode:
                raise ValueError(f"增量 {commit} 在候选中疑似已撤销，请核对后再发布")
            if ancestor or not patch or not git("apply", "--cached", "--reverse", "--check", data=patch,
                                    isolated=True, check=False).returncode:
                included.append(commit)
                continue
            if runpy.run_path(str(Path(__file__).with_name("finder_delta.py")))["equivalent_replay"](
                    git, parents[1].decode(), commit, head):
                included.append(commit)
                continue
            result = git("apply", "--cached", "--3way", data=patch, isolated=True, check=False)
            if result.returncode:
                raise ValueError(f"增量冲突 {commit}，未写入工作区：{result.stderr.decode(errors='replace')[:500]}")
            pending.append(commit)
        delta = git("diff", "--cached", "--binary", "--full-index", "--no-renames", head, isolated=True).stdout
        if delta and stage:
            if (git("branch", "--show-current").stdout.strip() != b"dev"
                    or git("rev-parse", "HEAD").stdout.strip().decode() != head
                    or git("status", "--porcelain").stdout):
                raise ValueError("合并增量前需确认 dev 工作区干净且候选未变化")
            git("apply", "--index", data=delta)
            raise ValueError("已合并并暂存增量，请审查、提交并同步 origin/dev 后重新准备发布：" + ", ".join(pending))
    return {"included": included, "missing": pending if delta else []}


if __name__ == "__main__":
    result = reconcile(Path.cwd(), json.load(sys.stdin))
    if result["missing"]:
        raise SystemExit("发布提交缺少增量，须重新准备候选：" + str(result["missing"]))
