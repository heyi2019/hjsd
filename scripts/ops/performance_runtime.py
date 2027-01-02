"""本地性能巡检的 PostgreSQL 生命周期和并发调度。"""
import fcntl
import os
import secrets
import subprocess
import time
from contextlib import contextmanager


@contextmanager
def lock(path, mode=fcntl.LOCK_EX):
    with path.open("a") as stream:
        fcntl.flock(stream, mode)
        yield


def busy():
    return os.getloadavg()[0] >= (os.cpu_count() or 1) * 0.75


@contextmanager
def schedule(parent):
    # 两个空闲槽；忙时独占，PC/H5 也改为串行。顺序固定，避免交叉等待。
    first, second = (parent / f".worker-{i}.lock" for i in range(2))
    if not busy():
        with first.open("a") as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                yield
                return
        with lock(second):
            yield
    else:
        with lock(first), lock(second):
            yield


def docker(*args, **kwargs):
    return subprocess.check_output(["docker", *args], timeout=60, text=True, **kwargs).strip()


@contextmanager
def isolated_database(folder, env):
    name = "hj-perf-" + secrets.token_hex(10)
    password = secrets.token_hex(20)
    db = "heijin_perf_e2e"
    try:
        docker("run", "--pull=never", "-d", "--rm", "--name", name, "--label", "erp.performance=local",
               "--tmpfs", "/var/lib/postgresql/data:rw,size=1g", "-p", "127.0.0.1::5432",
               "-e", "POSTGRES_PASSWORD", "-e", f"POSTGRES_DB={db}", "postgres:16-alpine",
               env={**os.environ, "POSTGRES_PASSWORD": password})
        host, port = docker("port", name, "5432/tcp").rsplit(":", 1)
        if host != "127.0.0.1" or not port.isdigit():
            raise ValueError("临时数据库未绑定本机回环地址")
        for _ in range(60):
            try:
                docker("exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres", "-d", db)
                break
            except subprocess.CalledProcessError:
                time.sleep(0.5)
        else:
            raise ValueError("隔离数据库未就绪")
        url = f"postgresql+psycopg://postgres:{password}@127.0.0.1:{port}/{db}"
        env.update(DATABASE_URL=url, E2E_DATABASE_URL=url, ERP_PERF_PORT=port,
                   PYTHONPATH=os.pathsep.join(str(folder / p) for p in ("dependencies/python313-runtime", "backend")))
        python = env.get("ERP_AUDIT_PYTHON", "/Users/aries/Applications/Python_3.13/bin/python3")
        subprocess.run([python, "scripts/performance_seed.py"], cwd=folder / "backend", env=env,
                       check=True, timeout=180)
        yield
    finally:
        # 只回收本次随机命名的容器。Docker 不可用时不得回落开发库。
        removed = subprocess.run(["docker", "rm", "-fv", name], capture_output=True, timeout=30)
        if removed.returncode and b"No such container" not in removed.stderr:
            raise ValueError(f"临时库清理失败，请检查 {name}")
