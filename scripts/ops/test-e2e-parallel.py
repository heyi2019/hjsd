#!/usr/bin/env python3
"""Run isolated E2E shards with independent databases, servers and build outputs."""
from __future__ import annotations

import os
import json
import math
import runpy
import signal
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"

# 取自 核心链路精简后的完整浏览器报告，按规格累计用例执行秒数。
# 跳过的规格保留基础估算，新规格也一律纳入分片。
DEFAULT_SPEC_SECONDS = 15
SPEC_SECONDS = {
    "finance/fund-actions.spec.ts": 78,
    "cross/finance-write-ui.spec.ts": 77,
    "cross/business-write.spec.ts": 77,
    "cross/upgrade-integration.spec.ts": 64,
    "business/order-resale.spec.ts": 52,
    "finance/transfer-and-installment.spec.ts": 33,
    "cross/h5-modal-select.spec.ts": 26,
    "settings/order-import.spec.ts": 7,
    "settings/organization-access.spec.ts": 9,
    "settings/list-columns.spec.ts": 4,
    "settings/form-fields.spec.ts": 5,
    "cross/inventory-rebate-nest.spec.ts": 22,
    "cross/orders-lifecycle.spec.ts": 20,
    "business/profit-allocation-access.spec.ts": 19,
    "settings/auth/role-permissions.spec.ts": 18,
    "operations/analysis-details.spec.ts": 14,
    "cross/modal-workflows.spec.ts": 13,
    "system/visual.spec.ts": 13,
    "system/navigation-leaves.spec.ts": 11,
    "workbench/weibo-publisher.spec.ts": 10,
    "settings/audit-recovery.spec.ts": 8,
    "operations/report-trend-details.spec.ts": 8,
    "customers/wechat-association.spec.ts": 8,
    "system/fallback.spec.ts": 6,
    "business/modal-footer.spec.ts": 6,
    "workbench/weibo-erp.spec.ts": 6,
    "customers/customer-followup.spec.ts": 6,
    "workbench/modal-messages.spec.ts": 5,
    "workbench/merchant-collection.spec.ts": 5,
    "system/smoke.spec.ts": 4,
    "workbench/weibo-workbench.spec.ts": 3,
    "cross/integration.spec.ts": 3,
    "settings/profit-start-date.spec.ts": 3,
    "operations/investment.spec.ts": 3,
    "business/ledger-entry-scope.spec.ts": 2,
    "workbench/weibo-entry.spec.ts": 1,
    "settings/auth/role-switch.spec.ts": 1,
    "settings/auth/auth-login.spec.ts": 1,
    "workbench/weibo-chrome-reader.spec.ts": 1,
}


def shard_count(spec_count: int, *, selected: bool = False) -> int:
    """六核以上默认三分片；四分片仅保留为显式对照选项。"""
    configured = os.environ.get("HEIJIN_E2E_SHARDS")
    cpus = os.cpu_count() or 2
    count = int(configured) if configured else (3 if cpus >= 6 else 2)
    if selected and count in (2, 3, 4):
        return min(count, spec_count)
    if configured is None:
        count = min(count, spec_count)
    if count not in (2, 3, 4) or count > spec_count:
        raise ValueError("分片数必须为 2、3 或 4，且不能超过规格数量")
    return count


def spec_weights(report: Path, paths: list[str]) -> dict[str, float]:
    """仅用完整成功报告调度耗时，不据此跳过任何规格。"""
    try:
        data = json.loads(report.read_text(encoding="utf-8"))
        stats = data["stats"]
        if stats["unexpected"] or stats["flaky"] or stats["expected"] <= 0:
            return SPEC_SECONDS
        weights: dict[str, float] = {}

        def collect(suite: dict) -> None:
            if not isinstance(suite, dict):
                raise ValueError("无效的历史报告结构")
            for child in suite.get("suites", []):
                collect(child)
            for spec in suite.get("specs", []):
                path = suite["file"]
                for test in spec["tests"]:
                    for result in test["results"]:
                        seconds = float(result.get("duration", 0)) / 1000
                        if result["status"] not in {"passed", "skipped"} or not math.isfinite(seconds) or seconds < 0:
                            raise ValueError("无效的历史测试结果")
                        weights[path] = weights.get(path, 0) + seconds

        for suite in data["suites"]:
            collect(suite)
        if set(weights) != set(paths):
            return SPEC_SECONDS
        return {path: max(seconds, 1) for path, seconds in weights.items()}
    except (OSError, ValueError, KeyError, TypeError):
        return SPEC_SECONDS


def balance_specs(
    paths: list[str], weights: dict[str, float], default_seconds: float = DEFAULT_SPEC_SECONDS, count: int = 2,
) -> list[list[str]]:
    """按耗时递减放入当前较轻分片；同一规格保持在一个独立库中。"""
    if count not in (2, 3, 4) or len(paths) < count:
        raise ValueError("分片数必须为 2、3 或 4，且不能超过规格数量")
    shards: list[list[str]] = [[] for _ in range(count)]
    totals = [0.0] * count
    for path in sorted(paths, key=lambda item: (-weights.get(item, default_seconds), item)):
        index = min(range(count), key=lambda i: (totals[i], i))
        shards[index].append(path)
        totals[index] += weights.get(path, default_seconds)
    return [sorted(shard) for shard in shards]


def schedule_specs(paths: list[str], weights: dict[str, float], count: int, limit: int) -> list[list[str]]:
    """按同时可用的执行槽分配工作，再拆出排队的分片，不拆分单个规格。"""
    original = balance_specs(paths, weights, count=count)
    if limit <= 1 or limit >= count or count % limit == 0:
        return original

    def seconds(group):
        return sum(weights.get(path, DEFAULT_SPEC_SECONDS) for path in group)

    def finish_time(groups):
        slots = [0.0] * limit
        for group in groups:
            slots[slots.index(min(slots))] += seconds(group)
        return max(slots)

    # 目前最多四片，非整除时只多一片。优先拆较短的一组，给第二次启动留时间。
    lanes = sorted(balance_specs(paths, weights, count=limit), key=seconds)
    split = next(group for group in lanes if len(group) > 1)
    lanes.remove(split)
    candidate = sorted(lanes + balance_specs(split, weights), key=seconds, reverse=True)
    return candidate if finish_time(candidate) < finish_time(original) else original


def capacity(count: int) -> tuple[int, str]:
    """保留原分片、数据库及报告，仅限制同时运行的浏览器数量。"""
    limit = int(os.environ.get("HEIJIN_E2E_CONCURRENCY", count))
    if not 1 <= limit <= 4:
        raise ValueError("浏览器并发数必须在 1 到 4 之间")
    cpus = os.cpu_count() or 2
    load = os.getloadavg()[0]
    if limit == 1 or count == 1:
        return 1, '显式串行或单分片'
    if load >= 2 * cpus:
        return 1, f'一分钟负载 {load:.1f}，逻辑核 {cpus}'
    if sys.platform == "darwin":
        try:
            status = subprocess.check_output(["pmset", "-g", "batt"], text=True, timeout=3)
            # 台式 Mac 没有电池，接电时 pmset 只返回电源类型。
            if "%" not in status and "AC Power" in status and "Battery" not in status:
                percent = 100
            else:
                percent = int(status.split("%", 1)[0].split()[-1])
            if not 0 <= percent <= 100:
                raise ValueError
            if percent <= 10 or (percent <= 25 and "Battery Power" in status):
                return 1, f'低电量 {percent}%'
        except (OSError, subprocess.SubprocessError, IndexError, ValueError):
            return 1, '电量状态不可确认'
    return min(limit, count, 2 if load >= cpus else count), f'一分钟负载 {load:.1f}，逻辑核 {cpus}，配置上限 {limit}'


def concurrent_shards(count: int) -> int:
    return capacity(count)[0]


def wait_for_slot(processes, count, limit):
    """排队期间复查资源。每次最多增加一个槽位，降载不终止已启动的测试。"""
    if not processes:
        return limit
    next_probe = time.monotonic() + 15
    while True:
        active = sum(proc.poll() is None for proc in processes)
        now = time.monotonic()
        if now >= next_probe or active < limit:
            available, reason = capacity(count)
            updated = min(available, limit + 1) if now >= next_probe else min(available, limit)
            if updated != limit:
                print(f'E2E 并发上限调整：{limit} → {updated}（{reason}）', flush=True)
            limit = updated
            next_probe = now + 15
        if active < limit:
            return limit
        time.sleep(0.5)


def stop_shards(processes: list[subprocess.Popen]) -> None:
    """让 Playwright 先清理自己的 webServer，最多等待整组 30 秒。"""
    for process in processes:
        if process.poll() is None:
            process.send_signal(signal.SIGINT)
    deadline = time.monotonic() + 30
    for process in processes:
        try:
            process.wait(timeout=max(0.01, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def selected_cases(args: list[str], available: list[str]) -> dict[str, list[str]]:
    if args[:1] != ['--selected-cases']:
        return {}
    groups = {}
    for arg in args[1:]:
        path, sep, line = arg.partition(':')
        if path not in available or (sep and (not line.isdecimal() or int(line) <= 0)):
            raise ValueError(f'无效的浏览器专项位置：{arg}')
        groups.setdefault(path, []).append(arg)
    if not groups:
        raise ValueError('专项清单不能为空')
    return groups


def verify_selection(groups: dict[str, list[str]], report: Path) -> None:
    """某一声明行失效时，即使同分片其他用例通过也不接受部分结果。"""
    pending = {arg for group in groups.values() for arg in group}
    suites = list(json.loads(report.read_text())['suites'])
    while suites:
        suite = suites.pop()
        suites.extend(suite.get('suites', []))
        for spec in suite.get('specs', []):
            path = spec['file']
            pending.discard(path)
            pending.discard(f"{path}:{spec['line']}")
    if pending:
        raise ValueError(f'专项报告缺少用例：{sorted(pending)}')


def main() -> int:
    test_root = ROOT / "tests/e2e"
    specs = sorted(path.relative_to(test_root).as_posix() for path in test_root.rglob("*.spec.ts"))
    groups = selected_cases(sys.argv[1:], specs)
    if groups:
        specs = sorted(groups)
    count = shard_count(len(specs), selected=bool(groups))
    reserved = ("--shard", "--workers", "--reporter", "--output", "--test-list", "--list", "--pass-with-no-tests")
    if any(arg == option or arg.startswith(option + "=") for arg in sys.argv[1:] for option in reserved):
        raise ValueError("不得覆盖分片、报告或测试列表参数")
    weights = spec_weights(FRONTEND / "test-results/playwright-report.json", specs)
    if groups:
        weights = {p: len(rows) * DEFAULT_SPEC_SECONDS if ':' in rows[0] else SPEC_SECONDS.get(p, DEFAULT_SPEC_SECONDS)
                   for p, rows in groups.items()}
    limit, reason = capacity(count)
    shards = [specs] if count == 1 else schedule_specs(specs, weights, count, limit)
    print(f"E2E 调度：{count} 个独立分片；耗时来源：{'专项估算' if groups else '历史完整报告' if weights is not SPEC_SECONDS else '内置估算'}", flush=True)
    def stop(_signal, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    sockets = []
    try:
        for _ in range(count * 2):
            sock = socket.socket()
            sock.bind(("127.0.0.1", 0))
            sockets.append(sock)
        ports = [str(sock.getsockname()[1]) for sock in sockets]
    finally:
        for sock in sockets:
            sock.close()

    with tempfile.TemporaryDirectory(prefix="heijin-e2e-shards-") as temp:
        work = Path(temp)
        results_dir = FRONTEND / "test-results"
        results_dir.mkdir(parents=True, exist_ok=True)
        blobs = Path(tempfile.mkdtemp(prefix="e2e-merged-", dir=results_dir))
        if groups:
            evidence = runpy.run_path(str(ROOT / 'scripts/ops/release/browser_evidence.py'))
            expected = evidence['collect'](sys.argv[2:], blobs / 'planned.json')
            verify_selection(groups, blobs / 'planned.json')
            print(f"专项清单：{len(expected)} 条，证据目录：{blobs}", flush=True)
        print(f"E2E 并发上限：{limit}，总分片：{count}（{reason}）", flush=True)
        processes = []
        try:
            for index in range(count):
                limit = wait_for_slot(processes, count, limit)
                test_list = work / f"specs-{index}.txt"
                test_list.write_text("\n".join(shards[index]) + "\n", encoding="utf-8")
                env = os.environ.copy()
                env.pop("VITE_BACKEND_PORT", None)
                env.update({
                    "ERP_E2E_BACKEND_PORT": ports[index * 2],
                    "ERP_E2E_FRONTEND_PORT": ports[index * 2 + 1],
                    "ERP_E2E_BUILD_DIR": str(work / f"build-{index}"),
                    "PLAYWRIGHT_BLOB_OUTPUT_DIR": str(work / f"blob-{index}"),
                })
                targets = ([arg for p in shards[index] for arg in groups[p]] if groups
                           else [f'--test-list={test_list}', *sys.argv[1:]])
                command = [
                    "bash", str(ROOT / "scripts/ops/test-e2e.sh"),
                    "--workers=1", "--reporter=blob",
                    f"--output={FRONTEND / 'test-results' / f'shard-{index + 1}'}",
                    *targets,
                ]
                estimated = sum(weights.get(path, DEFAULT_SPEC_SECONDS) for path in shards[index])
                print(
                    f"启动 E2E 分片 {index + 1}/{count}，{len(shards[index])} 个规格，预估 {estimated:.1f} 秒"
                    f"，后端端口 {ports[index * 2]}，前端端口 {ports[index * 2 + 1]}",
                    flush=True,
                )
                processes.append(subprocess.Popen(command, cwd=FRONTEND, env=env))
            results = [process.wait() for process in processes]
        except BaseException:
            stop_shards(processes)
            raise

        reports = [list((work / f"blob-{index}").glob("*.zip")) for index in range(count)]
        if any(len(shard_reports) != 1 for shard_reports in reports):
            print(f"分片报告不完整：各分片报告数量 {[len(items) for items in reports]}", file=sys.stderr)
            return 1
        for index, shard_reports in enumerate(reports):
            shutil.copy2(shard_reports[0], blobs / f"shard-{index + 1}.zip")
        env = os.environ.copy()
        report = (blobs if groups else results_dir) / "playwright-report.json"
        env["PLAYWRIGHT_JSON_OUTPUT_FILE"] = str(report)
        merged = subprocess.run(
            ["npx", "playwright", "merge-reports", "--reporter=list,json", str(blobs)],
            cwd=FRONTEND, env=env, check=False,
        )
        if groups and not merged.returncode:
            return evidence['finish'](expected, report, work, results, ports[:2])
        return 1 if any(results) or merged.returncode else 0


if __name__ == "__main__":
    raise SystemExit(main())
