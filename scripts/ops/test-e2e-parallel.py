#!/usr/bin/env python3
"""Run two E2E shards with independent databases, servers and build outputs."""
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


def main() -> int:
    def stop(_signal, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, stop)
    sockets = []
    try:
        for _ in range(4):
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
            for index in range(2):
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
                    "--workers=1", f"--shard={index + 1}/2", "--reporter=blob",
                    f"--output={FRONTEND / 'test-results' / f'shard-{index + 1}'}",
                    *sys.argv[1:],
                ]
                print(f"启动 E2E 分片 {index + 1}/2，后端端口 {ports[index * 2]}，前端端口 {ports[index * 2 + 1]}", flush=True)
                processes.append(subprocess.Popen(command, cwd=FRONTEND, env=env))
            results = [process.wait() for process in processes]
        except BaseException:
            for process in processes:
                if process.poll() is None:
                    process.terminate()
            for process in processes:
                process.wait()
            raise

        reports = [list((work / f"blob-{index}").glob("*.zip")) for index in range(2)]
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
