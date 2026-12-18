"""ERP 后端托管本机铺货执行器（node runner）的生命周期。

借鉴 artwork.cloud.start_worker：daemon 线程 + stop Event，在 main.py 的 lifespan 启停。
后端启动即拉起执行器，崩溃自动重启，避免用户手动开窗口与 profile 占用冲突。
"""
from __future__ import annotations

import logging
import shutil
import subprocess
import threading
from pathlib import Path

log = logging.getLogger(__name__)

_REPO = Path(__file__).resolve().parents[4]  # backend/app/workbench/weibo_publisher -> 仓库根
_RUNNER = _REPO / "scripts" / "ops" / "weibo_publisher" / "runner.mjs"
_RESTART_DELAY = 5


class _Supervisor:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._proc: subprocess.Popen | None = None
        self._status = "STOPPED"
        self._pid: int | None = None

    def status(self) -> dict:
        with self._lock:
            alive = self._proc is not None and self._proc.poll() is None
            return {
                "status": "RUNNING" if alive else self._status,
                "pid": self._pid if alive else None,
                "runner": str(_RUNNER.relative_to(_REPO)),
            }

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, daemon=True, name="weibo-executor")
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        with self._lock:
            proc = self._proc
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
        self._status = "STOPPED"

    def _launch(self) -> subprocess.Popen | None:
        node = shutil.which("node")
        if not node:
            log.warning("未找到 node，铺货执行器未启动")
            return None
        if not _RUNNER.exists():
            log.warning("铺货执行器脚本不存在：%s", _RUNNER)
            return None
        return subprocess.Popen(
            [node, str(_RUNNER)],
            cwd=str(_REPO),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )

    def _run(self) -> None:
        while not self._stop.is_set():
            proc = None
            try:
                proc = self._launch()
                if proc is None:
                    self._stop.wait(_RESTART_DELAY)
                    continue
                with self._lock:
                    self._proc = proc
                    self._pid = proc.pid
                    self._status = "RUNNING"
                log.info("铺货执行器已启动 pid=%s", proc.pid)
                code = proc.wait()
                with self._lock:
                    self._status = "STOPPED"
                    self._pid = None
                if not self._stop.is_set():
                    log.warning("铺货执行器退出 code=%s，%s 秒后重启", code, _RESTART_DELAY)
            except Exception as exc:  # noqa: BLE001 - 守护线程不能因单次异常退出
                log.warning("铺货执行器异常 %s，%s 秒后重启", type(exc).__name__, _RESTART_DELAY)
                with self._lock:
                    self._status = "STOPPED"
            if not self._stop.is_set():
                self._stop.wait(_RESTART_DELAY)


_supervisor = _Supervisor()


def start_worker() -> None:
    """供 main.py 的 lifespan 调用：启动执行器守护线程。"""
    _supervisor.start()


def stop_worker() -> None:
    """供 main.py 的 lifespan 调用：停止执行器。"""
    _supervisor.stop()


def worker_status() -> dict:
    """供前端查询执行器在线状态。"""
    return _supervisor.status()
