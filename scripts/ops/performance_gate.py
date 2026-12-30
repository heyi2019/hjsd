"""按本地工作区或 Git 实际提交树选择双端性能巡检。"""
import argparse
import json
import os
import signal
import shlex
import shutil
import statistics
import subprocess
import sys
import tempfile
from collections import defaultdict
from math import isfinite
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CENTERS = {"business": "业务", "customers": "客户", "funds": "资金", "operations": "经营",
           "settings": "设置", "workbench": "工作台"}
INPUTS = ["frontend", "desktop/workbench", "backend/app", "backend/scripts/performance_server.py", "backend/alembic",
          "backend/requirements.txt", "backend/requirements.lock.txt", "VERSION", "docs/版本管理.md",
          "package.json", "package-lock.json", "patches"]
AUDIT = "frontend/scripts/testing/performance/audit.mjs"


def git(*args, env=None, data=None):
    return subprocess.check_output(["git", *args], cwd=ROOT, env=env, input=data).decode().rstrip("\n")


def affected(paths):
    targets = set()
    for path in paths:
        if path.startswith(("frontend/playwright.", "frontend/vitest.")) or path in {
            "VERSION", "frontend/VERSION", "frontend/H5/VERSION", "docs/版本管理.md",
        }:
            continue
        if path.startswith("frontend/scripts/") and not path.endswith("Plugin.ts"):
            if not path.startswith("frontend/scripts/testing/performance/"):
                continue
        if path == "frontend/package.json":
            # scripts 和开发依赖不改变运行时。运行依赖变更由锁文件及下方清单比较覆盖。
            continue
        if not any(path == p or path.startswith(p + "/") for p in INPUTS):
            continue
        if path.startswith("desktop/workbench/"):
            targets.add("workbench")
            continue
        if path.startswith(("frontend/src/", "frontend/H5/", "backend/app/")):
            domain = path.split("/")[2]
            center = "funds" if domain == "finance" else domain
            if center in CENTERS:
                targets.add(center)
                if center == "business" and "/shared/order_detail/" in path:
                    targets.update(["funds", "customers", "operations"])
                continue
        return list(CENTERS)
    return [key for key in CENTERS if key in targets]


def changes(staged):
    args = ["diff", "--no-renames", "--name-only", "-z"]
    if staged:
        args.append("--cached")
    paths = set(git(*args, "HEAD").split("\0"))
    if not staged:
        paths.update(git("ls-files", "-o", "--exclude-standard", "-z", "--", *INPUTS).split("\0"))
    package = "frontend/package.json"
    if package in paths:
        old = json.loads(git("show", "HEAD:" + package))
        new = json.loads(git("show", ":" + package) if staged else (ROOT / package).read_text())
        if any(old.get(k) != new.get(k) for k in old.keys() | new.keys() if k not in {"scripts", "devDependencies"}):
            paths.add("package-lock.json")
    return affected(paths)


def snapshot(folder, tree):
    if tree:
        env = {**os.environ, "GIT_INDEX_FILE": str(folder.parent / (folder.name + ".index"))}
        git("read-tree", tree, env=env)
        files = git("ls-files", "-z", "--", *INPUTS, env=env)
        git("checkout-index", "-z", "--stdin", "--prefix=" + str(folder) + "/", data=files.encode(), env=env)
    else:
        for name in git("ls-files", "-co", "--exclude-standard", "-z", "--", *INPUTS).split("\0"):
            if name and (ROOT / name).is_file():
                dest = folder / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / name, dest)
    for dep in ("node_modules", "frontend/node_modules", "dependencies/python313-runtime"):
        if (ROOT / dep).is_dir():
            (folder / dep).parent.mkdir(parents=True, exist_ok=True)
            (folder / dep).symlink_to(ROOT / dep, target_is_directory=True)


def sample(folder, targets, rounds, out, baseline=None):
    args = ["node", AUDIT, "--centers", ",".join(targets), "--rounds", str(rounds), "--out", str(out)]
    if baseline:
        args.extend(["--baseline", str(baseline)])
    env = {**os.environ, "ERP_PERFORMANCE_GATE": "1", "ERP_ENV_FILE": str(ROOT / ".env")}
    print(f"{folder.name} · {rounds} 轮 · {out}", flush=True)
    with subprocess.Popen(args, cwd=folder, env=env, start_new_session=True) as child:
        try:
            code = child.wait(timeout=240 + 100 * len(targets) * rounds)
        except (subprocess.TimeoutExpired, KeyboardInterrupt) as exc:
            os.killpg(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
            raise ValueError("采样超时或取消，未通过") from exc
        if code:
            raise ValueError(f"{folder.name} 巡检失败，检查 {out} 和上方错误")
    return json.loads((out / "audit.json").read_text())["rows"]


def measurements(rows, targets, rounds):
    values = defaultdict(list)
    coverage = defaultdict(set)
    expected = {(d, CENTERS[t], r) for d in ("PC", "H5") for t in targets for r in range(1, rounds + 1)}
    for row in rows:
        key = (row["device"], row["center"], row["label"], row["phase"])
        coverage[key].add(row["round"])
        if row["phase"] == "进入":
            expected.discard((key[0], key[1], row["round"]))
        value = row.get("ready" if key[3].startswith("弹窗") else "data")
        missing_shell = key[3] != "冷启动" and row.get("shell") is None
        if row["errors"] or missing_shell or value is None or not isfinite(value) or any(
            q.get("failed") or q.get("status") != 200 for q in row["requests"]
        ):
            raise ValueError("失败或缺测：" + "/".join(key))
        values[key].append(value)
    if expected:
        raise ValueError(f"缺少双端入口 {sorted(expected)}")
    incomplete = [key for key, seen in coverage.items() if len(seen) != rounds]
    if incomplete:
        raise ValueError(f"部分轮次缺测 {incomplete}")
    return values


def findings(before, after):
    missing = before.keys() - after.keys()
    if missing:
        raise ValueError(f"基线入口消失，需核对覆盖 {sorted(missing)}")
    issues = {}
    for key, samples in after.items():
        phase = key[-1]
        limit = 300 if phase.startswith("弹窗") else 200 if phase == "回访" else 500
        if phase == "冷启动":
            limit = 800 if key[0] == "PC" else 1200
        now = statistics.median(samples)
        prior = statistics.median(before[key]) if key in before else None
        reasons = []
        if now > limit:
            reasons.append("既有超标" if prior is not None and prior > limit else "新增超标")
        if prior is not None and now > prior * 1.1 and now > prior + 20:
            reasons.append("回退")
        if reasons:
            issues["/".join(key)] = dict(before=prior, after=now, limit=limit, reasons=reasons)
    return issues


def install():
    path = Path(git("rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"))
    if subprocess.run(["git", "config", "--get", "core.hooksPath"], cwd=ROOT, stdout=subprocess.DEVNULL).returncode != 1:
        raise ValueError("保留已有自定义 hooksPath，请在现有 pre-commit 中串联性能检查")
    content = "#!/bin/sh\n# heijin performance gate\n" + (
        'test -f scripts/ops/performance_gate.py || exit 0\n'
        f'export PATH={shlex.quote(str(Path(shutil.which("node")).parent))}:"$PATH"\n'
        f'exec {shlex.quote(sys.executable)} scripts/ops/performance_gate.py --staged\n')
    if path.is_symlink() or (path.exists() and path.read_text() != content):
        raise ValueError("已有其他 pre-commit，未覆盖")
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        with path.open("x") as f:
            f.write(content)
    path.chmod(0o755)
    print("已启用", path)


def main():
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    for flag in ("install", "staged", "postcheck"):
        mode.add_argument("--" + flag, action="store_true")
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--formal", action="store_true")
    args = parser.parse_args()
    if args.install:
        return install()
    if args.postcheck and (os.getenv("CI") in ("1", "true") or os.getenv("ERP_RELEASE_GATE") == "1"
                           or os.getenv("HEIJIN_LOCAL_RELEASE") == "1" or not (ROOT / ".git").exists()):
        print("CI/发布环境不连接本机开发库")
        return
    targets = changes(args.staged)
    print("性能巡检范围", ",".join(targets) or "无运行时代码变更", flush=True)
    if args.list or not targets:
        return
    base = git("rev-parse", "HEAD")
    candidate = git("write-tree") if args.staged else None
    parent = ROOT / "outputs/performance"
    parent.mkdir(parents=True, exist_ok=True)
    out = Path(tempfile.mkdtemp(prefix="gate-", dir=parent))
    print("性能证据", out, flush=True)
    with tempfile.TemporaryDirectory(prefix="erp-gate-") as temp:
        old, new = Path(temp) / "before", Path(temp) / "after"
        snapshot(old, base)
        snapshot(new, candidate)
        # 前后版本共用同一套测量工具，避免采集口径变化被误判为业务变慢。
        shutil.copytree((new / AUDIT).parent, (old / AUDIT).parent, dirs_exist_ok=True)
        shutil.copy2(new / "backend/scripts/performance_server.py", old / "backend/scripts/performance_server.py")
        initial = {}
        for rounds in ([10] if args.formal else [1, 3]):
            folder = out / str(rounds)
            prior = sample(old, targets, rounds, folder / "before")
            current = sample(new, targets, rounds, folder / "after", folder / "before/audit.json")
            issues = findings(measurements(prior, targets, rounds), measurements(current, targets, rounds))
            # 新出现的单次对比波动不能印证另一入口的回退。三轮中位数仍超绝对目标则拦截。
            blocking = {key: value for key, value in issues.items()
                        if rounds != 3 or key in initial or value["after"] > value["limit"]}
            evidence = dict(base=base, candidate=candidate or "工作区", targets=targets,
                            rounds=rounds, issues=issues, blocking=list(blocking) if rounds != 1 else [])
            (folder / "gate.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
            if not blocking:
                if issues or initial:
                    print("存在未复现的波动，详见 gate.json，不能作为达标证明")
                print("双端初筛未发现持续超标或回退，专项验收另计")
                break
            initial = issues
            print(json.dumps(blocking, ensure_ascii=False), flush=True)
        else:
            raise ValueError("性能超标或回退，请定位后复测。同一问题三次优化失败后暂缓并报告，不计通过")
    if args.staged and (git("write-tree") != candidate or git("rev-parse", "HEAD") != base):
        raise ValueError("待提交内容变化，请重新检查")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(f"性能检查未通过：{exc}")
