#!/usr/bin/env python3
"""Run isolated E2E shards with independent databases, servers and build outputs."""
from __future__ import annotations

import os
import signal
import shutil
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"

# 取自 2026-12-18 V1.7.1 完整浏览器报告，按规格累计用例执行秒数。
# 跳过的规格保留基础估算，新规格也一律纳入分片。
DEFAULT_SPEC_SECONDS = 15
SPEC_SECONDS = {
    "system/visual.spec.ts": 291,
    "cross/h5-modal-select.spec.ts": 185,
    "cross/upgrade-integration.spec.ts": 162,
    "settings/modal-settings.spec.ts": 139,
    "finance/fund-actions.spec.ts": 130,
    "cross/business-write.spec.ts": 124,
    "business/order-resale.spec.ts": 117,
    "business/modal-footer.spec.ts": 104,
    "cross/finance-write-ui.spec.ts": 94,
    "finance/other-integration.spec.ts": 84,
    "cross/modal-workflows.spec.ts": 62,
    "settings/auth/role-permissions.spec.ts": 62,
    "customers/wechat-association.spec.ts": 52,
    "system/navigation-leaves.spec.ts": 36,
    "cross/orders-lifecycle.spec.ts": 35,
    "workbench/modal-messages.spec.ts": 14,
    "cross/inventory-rebate-nest.spec.ts": 14,
    "business/profit-allocation-access.spec.ts": 13,
    "cross/integration.spec.ts": 9,
    "system/fallback.spec.ts": 5,
    "settings/auth/role-switch.spec.ts": 3,
    "settings/profit-start-date.spec.ts": 2,
}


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


def main() -> int:
    test_root = ROOT / "tests/e2e"
    specs = sorted(path.relative_to(test_root).as_posix() for path in test_root.rglob("*.spec.ts"))
    count = int(os.environ.get("HEIJIN_E2E_SHARDS", "2"))
    reserved = ("--shard", "--workers", "--reporter", "--output", "--test-list", "--list", "--pass-with-no-tests")
    if any(arg == option or arg.startswith(option + "=") for arg in sys.argv[1:] for option in reserved):
        raise ValueError("不得覆盖分片、报告或测试列表参数")
    shards = balance_specs(specs, SPEC_SECONDS, count=count)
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
        processes = []
        try:
            for index in range(count):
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
                command = [
                    "bash", str(ROOT / "scripts/ops/test-e2e.sh"),
                    "--workers=1", "--reporter=blob",
                    f"--output={FRONTEND / 'test-results' / f'shard-{index + 1}'}",
                    f"--test-list={test_list}",
                    *sys.argv[1:],
                ]
                estimated = sum(SPEC_SECONDS.get(path, DEFAULT_SPEC_SECONDS) for path in shards[index])
                print(
                    f"启动 E2E 分片 {index + 1}/{count}，{len(shards[index])} 个规格，预估 {estimated} 秒"
                    f"，后端端口 {ports[index * 2]}，前端端口 {ports[index * 2 + 1]}",
                    flush=True,
                )
                processes.append(subprocess.Popen(command, cwd=FRONTEND, env=env))
            results = [process.wait() for process in processes]
        except BaseException:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
            for process in processes:
                process.wait()
            raise

        reports = [list((work / f"blob-{index}").glob("*.zip")) for index in range(count)]
        if any(len(shard_reports) != 1 for shard_reports in reports):
            print(f"分片报告不完整：各分片报告数量 {[len(items) for items in reports]}", file=sys.stderr)
            return 1
        for index, shard_reports in enumerate(reports):
            shutil.copy2(shard_reports[0], blobs / f"shard-{index + 1}.zip")
        env = os.environ.copy()
        env["PLAYWRIGHT_JSON_OUTPUT_FILE"] = str(FRONTEND / "test-results/playwright-report.json")
        merged = subprocess.run(
            ["npx", "playwright", "merge-reports", "--reporter=list,json", str(blobs)],
            cwd=FRONTEND, env=env, check=False,
        )
        return 1 if any(results) or merged.returncode else 0


if __name__ == "__main__":
    raise SystemExit(main())
