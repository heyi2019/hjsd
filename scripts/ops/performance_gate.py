"""按本地开发工作区选择双端性能巡检。"""
import argparse
import hashlib
import time
import json
import os
import signal
import shutil
import statistics
import subprocess
import sys
import tempfile
from collections import defaultdict
from math import isfinite
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT / "scripts/ops") not in sys.path:
    sys.path.insert(0, str(ROOT / "scripts/ops"))
import performance_history as history  # noqa: E402
import performance_runtime as runtime  # noqa: E402

PERFORMANCE = ROOT / "frontend/scripts/testing/performance"
CENTERS = {key: scene[0] for key, scene in json.loads((PERFORMANCE / "scenes.json").read_text()).items()}
POLICY = json.loads((PERFORMANCE / "metrics.json").read_text())
INPUTS = ["frontend", "desktop/workbench", "backend/app", "backend/scripts/performance_server.py", "backend/alembic",
          "backend/scripts/e2e_db.py", "backend/scripts/test_example_seed.py", "backend/scripts/performance_seed.py",
          "backend/requirements.txt", "backend/requirements.lock.txt", "VERSION", "docs/版本管理.md",
          "package.json", "package-lock.json", "patches"]
AUDIT = "frontend/scripts/testing/performance/audit.mjs"


def git(*args, env=None, data=None):
    return subprocess.check_output(["git", *args], cwd=ROOT, env=env, input=data).decode().rstrip("\n")


# 共享订单详情的入口。中心页签检查之外仍需按来源点击订单号验证详情。
ORDER_DETAIL_PAGES = {
    "business": ["库存中心", "订单台账", "分期与回款"],
    "customers": ["客户档案", "合作方"],
    "funds": ["总览", "资金明细", "对账"],
    "operations": ["经营总览", "业务分析", "人员业绩"],
    "workbench": ["最新消息", "售出消息", "库存消息", "合约消息", "资金消息"],
}


def detail_pages(path):
    if path in {"frontend/src/shared/api/notifications.api.ts", "backend/app/shared/notification_rules.py"}:
        return {"workbench": ORDER_DETAIL_PAGES["workbench"], "settings": ["配置中心"]}
    if path == "backend/app/shared/reminder_config.py":
        return {"workbench": ORDER_DETAIL_PAGES["workbench"], "settings": ["配置中心"],
                "business": ORDER_DETAIL_PAGES["business"], "funds": ["工资发放", "押金", "对账"],
                "operations": ["业务分析", "人员业绩"]}
    if path.startswith(("frontend/src/settings/config_center/business_rules/reminders/",
                        "frontend/H5/settings/config_center/business_rules/H5Reminders.css",
                        "frontend/src/settings/configCatalog.ts")):
        return {"settings": ["配置中心", "业务字典"]}
    if path.startswith(("frontend/src/business/shared/order_detail/", "frontend/H5/business/shared/order_detail/")):
        return ORDER_DETAIL_PAGES
    return {}


def runtime_paths(paths):
    candidates = sorted(p for p in paths if p.startswith("frontend/src/shared/api/types/") and p.endswith(".ts"))
    if not candidates:
        return paths
    try:
        versions = [[git("show", "HEAD:" + p), (ROOT / p).read_text()] for p in candidates]
        result = subprocess.check_output(
            ["node", "frontend/scripts/testing/performance-type-impact.mjs"], cwd=ROOT,
            input=json.dumps(versions), text=True, timeout=20)
        excluded = {p for p, pure in zip(candidates, json.loads(result), strict=True) if pure is True}
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return paths
    if excluded:
        print("纯类型声明（保留类型检查）", *sorted(excluded))
    return paths - excluded


def task_paths(changed, files):
    """限定本次变更，不接受不存在的路径或空范围，防止误报无影响。"""
    paths = set(changed if files is None else files)
    if files is not None and (not paths or "" in paths or not paths <= changed):
        raise ValueError("请提供相对仓库根目录的已变更文件：" + "、".join(sorted(paths - changed)))
    if "frontend/package.json" in paths:
        old = json.loads(git("show", "HEAD:frontend/package.json"))
        new = json.loads((ROOT / "frontend/package.json").read_text())
        if any(old.get(k) != new.get(k) for k in old.keys() | new.keys() if k not in {"scripts", "devDependencies"}):
            paths.add("package-lock.json")
    return paths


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
        if entries := detail_pages(path):
            targets.update(entries)
            continue
        if path.startswith(("frontend/src/", "frontend/H5/", "backend/app/")):
            domain = path.split("/")[2]
            center = "funds" if domain == "finance" else domain
            if center in CENTERS:
                targets.add(center)
                continue
        return list(CENTERS)
    return [key for key in CENTERS if key in targets]


def changed_paths():
    paths = set(git("diff", "--no-renames", "--name-only", "-z", "HEAD").split("\0"))
    paths.update(git("ls-files", "-o", "--exclude-standard", "-z").split("\0"))
    paths.discard("")
    return paths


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


def sample(folder, targets, rounds, out, baseline=None, *, pages=None, dist=None, build=None):
    args = ["node", AUDIT, "--centers", ",".join(targets), "--rounds", str(rounds), "--out", str(out)]
    if baseline:
        args.extend(["--baseline", str(baseline)])
    env = {**os.environ, "ERP_PERFORMANCE_GATE": "1", "ERP_ENV_FILE": str(ROOT / ".env")}
    env["ERP_GATE_HISTORICAL"] = "1" if folder.name == "before" else "0"
    env["ERP_GATE_PAGES"] = json.dumps(pages or {}, ensure_ascii=False)
    env.pop("ERP_GATE_BUILD_DIR", None)
    if dist:
        args.extend(["--dist", str(dist)])
    elif build:
        env["ERP_GATE_BUILD_DIR"] = str(build)
    print(f"{folder.name} · {rounds} 轮 · {out}", flush=True)
    with runtime.isolated_database(folder, env):
        env["ERP_PERF_SERIAL"] = "1" if rounds == 1 and runtime.busy() else "0"
        run_sampler(args, folder, env, targets, rounds, out)
    return json.loads((out / "audit.json").read_text())["rows"]


def run_sampler(args, folder, env, targets, rounds, out):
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


def measurements(rows, targets, rounds, candidate=True):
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
        if row["errors"] or missing_shell or value is None or not isfinite(value) or value < 0 or any(
            q.get("failed") or q.get("status") != 200 for q in row["requests"]
        ):
            raise ValueError("失败或缺测：" + "/".join(key))
        # 正式对照允许基线保留待修复缺陷，候选和复用证据执行相同检查。
        if candidate:
            if row.get("duplicates"):
                raise ValueError("同参 GET 重复：" + "/".join(key))
            if row.get("skeletons", 0) > 1:
                raise ValueError("加载提示重复：" + "/".join(key))
            if key[3] == "回访" and any(s["type"] == "skeleton" for s in row.get("segments", [])):
                raise ValueError("回访重现骨架：" + "/".join(key))
        values[key].append(value)
    if expected:
        raise ValueError(f"缺少双端入口 {sorted(expected)}")
    for key, seen in coverage.items():
        repeat = {"首访": "回访", "弹窗首开": "弹窗重开"}.get(key[3])
        if repeat and not seen.issubset(coverage.get((*key[:3], repeat), set())):
            raise ValueError(f"缺少{repeat}：" + "/".join(key[:3]))
    incomplete = [key for key, seen in coverage.items() if seen != set(range(1, rounds + 1))]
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
        limit = POLICY["targets"][POLICY["phases"][phase]][key[0]]
        now = statistics.median(samples) if before else max(samples)
        prior = statistics.median(before[key]) if key in before else None
        reasons = []
        if now > limit:
            reasons.append("单次超标" if prior is None else "既有超标" if prior > limit else "新增超标")
        if prior is not None and now > prior * 1.1 and now > prior + 20:
            reasons.append("回退")
        if reasons:
            issues["/".join(key)] = dict(before=prior, after=now, limit=limit, reasons=reasons)
    return issues


# 明确归属的页面才缩小范围。导航、跨域模块及未知路径沿用板块或全站覆盖。
PAGE_LABELS = {
    "funds": {"payroll": ["工资发放"], "reconciliation": ["对账", "新增对账"],
              "cashflow": ["资金明细"], "deposits": ["押金"], "studio": ["工作室运营", "资本收支"],
              "overview": ["总览", "划转"], "transfers": ["总览", "划转", "对账", "新增对账"]},
    "business": {"orders": ["订单台账"], "inventory": ["库存中心"], "installments": ["分期与回款"]},
    "customers": {"counterparty": ["合作方"], "leads": ["客户需求池"], "profiles": ["客户档案"]},
    "settings": {"audit": ["审计记录"], "appearance": ["外观"], "imports": ["订单导入"],
                 "business_dictionary": ["业务字典"], "version_history": ["版本记录"]},
    "operations": {"reports/daily": ["每日经营"]},
}


def selected_pages(paths, targets):
    pages = defaultdict(set)
    broad = set()
    for path in paths:
        for center in affected([path]):
            if entries := detail_pages(path):
                pages[center].update(entries[center])
                continue
            parts = path.split("/")
            module = "/".join(parts[3:-1])
            labels = next((labels for key, labels in PAGE_LABELS.get(center, {}).items()
                           if module == key or module.startswith(key + "/")), None)
            if not labels or not path.startswith(("frontend/src/", "frontend/H5/", "backend/app/")):
                broad.add(center)
            else:
                pages[center].update(labels)
    return {c: sorted(pages[c]) for c in targets if c not in broad and pages[c]}


def digest_files(folder, names):
    digest = hashlib.sha256()
    for name in sorted(names):
        path = folder / name
        digest.update(os.fsencode(name) + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def cache_keys(folder, base, targets, pages):
    files = [str(p.relative_to(folder)) for p in folder.rglob("*") if p.is_file()]
    # 快照中的依赖目录是符号链接，不遍历 node_modules。安装变化和环境变化均失效。
    env = {k: v for k, v in os.environ.items() if k.startswith(("ERP_", "VITE_", "NODE_", "PLAYWRIGHT_"))}
    env["node"] = subprocess.check_output(["node", "--version"], text=True).strip()
    env["gate"] = digest_files(ROOT, ["scripts/ops/performance_gate.py", "scripts/ops/performance_runtime.py",
                                      "scripts/ops/performance_history.py"])
    env["date"] = time.strftime("%Y-%m-%d")
    env["python"] = os.getenv("ERP_AUDIT_PYTHON", "/Users/aries/Applications/Python_3.13/bin/python3")
    for name in [".env", "frontend/.env", "frontend/.env.local", "node_modules/.package-lock.json",
                 "dependencies/python313-runtime", "node_modules", "frontend/node_modules"]:
        path = ROOT / name
        if path.exists():
            env[name] = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else path.stat().st_mtime_ns

    def key(*items):
        return hashlib.sha256(json.dumps(items, sort_keys=True).encode()).hexdigest()

    assets = key(env, digest_files(folder, [n for n in files if not n.startswith("backend/")]))
    return assets, key(base, assets, targets, pages, digest_files(folder, [n for n in files if n.startswith("backend/")]))


def reusable(cache, key, parent, targets):
    try:
        if cache["key"] != key or not 0 <= time.time() - cache["time"] < 900:
            return None
        out = (parent / cache["folder"]).resolve()
        if out.parent != parent.resolve() or not out.name.startswith("gate-"):
            return None
        names = ["gate.json", "after/audit.json", "after/report.md"]
        if cache["digest"] != digest_files(out, names):
            return None
        evidence = json.loads((out / "gate.json").read_text())
        rows = json.loads((out / "after/audit.json").read_text())["rows"]
        if evidence["blocking"] or evidence["issues"] != findings({}, measurements(rows, targets, 1)):
            return None
        return out, evidence["issues"]
    except (KeyError, OSError, ValueError, TypeError):
        return None


def warn_daily(issues):
    for name, detail in issues.items():
        print(f"日常耗时警告 {name}：{detail['after']}ms，目标 ≤ {detail['limit']}ms", file=sys.stderr)


def seed_version():
    return digest_files(ROOT, ["backend/scripts/performance_seed.py", "backend/scripts/e2e_db.py",
                               "backend/scripts/test_example_seed.py"])


def wait_for_lower_load():
    """给刚结束的计算任务留出恢复时间，避免持续忙碌时无限等待。"""
    cores = os.cpu_count() or 1
    for elapsed in range(0, 61, 5):
        load = os.getloadavg()[0]
        if load < cores * 0.75:
            return
        if elapsed == 60:
            print(f"等待 60 秒后负载仍为 {load:.2f}，继续巡检，结果需结合负载判断", flush=True)
            return
        if not elapsed:
            print(f"当前 1 分钟负载 {load:.2f}，{cores} 核，等待负载下降", flush=True)
        time.sleep(5)


def scope_id(targets, pages):
    return hashlib.sha256(json.dumps([targets, pages], sort_keys=True).encode()).hexdigest()[:16]


def daily(folder, parent, base, targets, pages, fresh):
    assets, key = cache_keys(folder, base, targets, pages)
    scope = scope_id(targets, pages)
    pointer = parent / f"daily-cache-{scope}.json"
    baseline = parent / f"daily-history-{scope}.json"
    try:
        cache = json.loads(pointer.read_text())
        if not isinstance(cache, dict):
            cache = {}
    except (ValueError, OSError):
        cache = {}
    hit = None if fresh else reusable(cache, key, parent, targets)
    if hit:
        out, issues = hit
        warn_daily(issues)
        print("复用同一候选双端检查记录，未构建、未巡检", out)
        return out
    # 强制复测或缓存失效后，即使本轮中断，也不能再命中旧的通过记录。
    wait_for_lower_load()
    pointer.unlink(missing_ok=True)
    out = Path(tempfile.mkdtemp(prefix="gate-", dir=parent))
    print("性能证据", out, flush=True)
    dist = parent / ("daily-dist-" + scope)
    built = False
    if not fresh and cache.get("assets") == assets and (dist / "index.html").is_file():
        built = cache.get("bundle") == digest_files(dist, [str(p.relative_to(dist)) for p in dist.rglob("*") if p.is_file()])
    # 新产物先在隔离目录构建，通过后再替换缓存，异常退出不污染已有结果。
    build = folder.parent / "built"
    rows = sample(folder, targets, 1, out / "after", pages=pages, dist=dist if built else None, build=build)
    issues = findings({}, measurements(rows, targets, 1))
    audit = json.loads((out / "after/audit.json").read_text())
    diagnostics = audit.get("diagnostics", [])
    profile = [time.strftime("%Y-%m-%d"), audit.get("config", {}), seed_version()]
    baseline = baseline.with_suffix(".serial.json") if audit.get("config", {}).get("serial") else baseline
    previous = history.history(baseline, profile)
    changes, blocking = history.compare(rows, POLICY, previous.get("metrics", {}))
    evidence = dict(base=base, diagnostics=diagnostics, candidate=key, targets=targets, pages=pages, rounds=1,
                    reused_build=built, issues=issues, warnings=list(issues) + [item["id"] for item in diagnostics],
                    observed=list(history.metrics(rows, POLICY)), changes=changes, reference=previous.get("folder"), blocking=blocking)
    (out / "gate.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
    warn_daily(issues)
    if blocking:
        return out
    history.update_history(baseline, out, profile, rows, POLICY, previous)
    if not built:
        if dist.exists():
            shutil.move(dist, folder.parent / "previous")
        shutil.move(build, dist)
    record = dict(key=key, assets=assets, time=time.time(), folder=out.name,
                  bundle=digest_files(dist, [str(p.relative_to(dist)) for p in dist.rglob("*") if p.is_file()]),
                  digest=digest_files(out, ["gate.json", "after/audit.json", "after/report.md"]))
    tmp = out / "cache.tmp"
    tmp.write_text(json.dumps(record))
    tmp.replace(pointer)
    print("双端单轮检查完成", "复用构建" if built else "构建一次")
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--postcheck", action="store_true")
    # 旧克隆的本地钩子不会随 Git 更新，兼容其调用但不读取仓库或启动巡检。
    parser.add_argument("--staged", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--files", nargs="+", help="本次任务的已变更文件，路径相对仓库根目录")
    parser.add_argument("--formal", action="store_true")
    parser.add_argument("--fresh", action="store_true", help="忽略本地缓存，重新构建并单轮巡检")
    args = parser.parse_args()
    if args.staged:
        return
    if args.postcheck and (os.getenv("CI") in ("1", "true") or os.getenv("ERP_RELEASE_GATE") == "1"
                           or os.getenv("HEIJIN_LOCAL_RELEASE") == "1" or not (ROOT / ".git").exists()):
        print("CI/发布环境不连接本机开发库")
        return
    base = git("rev-parse", "HEAD")
    files = args.files
    if files is None and "ERP_PERF_FILES" in os.environ:
        files = os.environ["ERP_PERF_FILES"].splitlines()
    if args.formal and files is not None:
        raise ValueError("正式对照不接受任务文件范围")
    paths = task_paths(changed_paths(), files)
    if files is not None:
        print("本次选测文件", *sorted(paths))
    if not args.formal:
        paths = runtime_paths(paths)
    targets = affected(paths)
    pages = {} if args.formal else selected_pages(paths, targets)
    if pages:
        print("选测页面", json.dumps(pages, ensure_ascii=False))
    print("性能巡检范围", ",".join(targets) or "无运行时代码变更", flush=True)
    if args.list or not targets:
        return
    parent = ROOT / "outputs/performance"
    parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="erp-gate-") as temp:
        old, new = Path(temp) / "before", Path(temp) / "after"
        snapshot(new, None)
        if (policy := (new / AUDIT).with_name("metrics.json")).exists():
            POLICY.update(json.loads(policy.read_text()))
        if args.formal:
            out = Path(tempfile.mkdtemp(prefix="gate-", dir=parent)) / "10"
            snapshot(old, base)
            # 正式对照使用同一套采样工具，全板块入口，不读取开发缓存。
            shutil.copytree((new / AUDIT).parent, (old / AUDIT).parent, dirs_exist_ok=True)
            shutil.copy2(new / "backend/scripts/performance_server.py", old / "backend/scripts/performance_server.py")
            prior = sample(old, targets, 10, out / "before")
            current = sample(new, targets, 10, out / "after", out / "before/audit.json")
            issues = findings(measurements(prior, targets, 10, False), measurements(current, targets, 10))
            evidence = dict(base=base, candidate="工作区", targets=targets,
                            rounds=10, issues=issues, blocking=list(issues))
            (out / "gate.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
            if issues:
                raise ValueError("正式性能验收未通过：" + json.dumps(issues, ensure_ascii=False))
        else:
            scope = scope_id(targets, pages)
            with runtime.lock(parent / f".daily-{scope}.lock"), runtime.schedule(parent):
                out = daily(new, parent, base, targets, pages, args.fresh)
                evidence = json.loads((out / "gate.json").read_text())
                if diagnostics := evidence.get("diagnostics"):
                    print(f"接口或诊断警告 {len(diagnostics)} 项，详见 {out}/after/report.md", file=sys.stderr)
                with runtime.lock(parent / ".publish.lock"):
                    subprocess.run(["node", str(PERFORMANCE / "publish.mjs"),
                                    str(out / "after")], cwd=ROOT, check=True)
                if evidence.get("blocking"):
                    raise ValueError("新增严重退化：" + "、".join(evidence["blocking"]))


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        sys.exit(f"性能检查未通过：{exc}")
