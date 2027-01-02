"""只读主机巡检。只输出聚合计数和固定检查名，不记录原始日志或命令错误。"""
from datetime import datetime
import json
import re
import shutil
import subprocess

import recovery_points as recovery


def pressure(value, warning, critical):
    return 2 if value >= critical else int(value >= warning)


def recovery_age(root, now):
    points = recovery.published(root)
    if not points:
        raise ValueError("missing recovery point")
    folder = points[max(points)]
    record = json.loads((folder / "verified.json").read_bytes())
    stamp = datetime.fromisoformat(record["verified_at"])
    if stamp.tzinfo is None or stamp > now or stamp.astimezone(recovery.TZ).date() != max(points):
        raise ValueError("invalid verification time")
    if not re.fullmatch(r"heijin_erp_pg_\d{8}_\d{6}\.dump", record["dump"]):
        raise ValueError("invalid dump name")
    for name in (record["dump"], record["dump"] + ".sha256", "files.json"):
        path = folder / name
        if path.is_symlink() or not path.is_file() or not path.stat().st_size:
            raise ValueError("incomplete recovery point")
    return int((now - stamp).total_seconds() // 60)


def log_counts(logs):
    errors = re.findall(r'HTTP/[0-9.]+" +5[0-9]{2}\b', logs)
    tasks = re.findall(r'账户日额合并失败|资金凭证识别任务暂停|未提交附件清理失败|微博定时采集失败|微博铺货任务 \S+ 异常|作图任务 \S+ 处理异常', logs)
    return {"http_5xx": len(errors), "task_errors": len(tasks)}


def connections(db):
    sql = """SELECT count(*) FILTER (WHERE backend_type='client backend'),
             current_setting('max_connections')::int FROM pg_stat_activity"""
    raw = subprocess.check_output([
        "docker", "exec", db, "sh", "-ec",
        'exec psql -XAt -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-${POSTGRES_USER:-postgres}}" -c "$1"',
        "check", sql,
    ], timeout=15, stderr=subprocess.DEVNULL, text=True)
    used, limit = map(int, raw.strip().split("|"))
    return used * 100 // limit


def inspect(root):
    failed = []
    result = {"failed": failed, "level": 0}

    def sample(name, read):
        try:
            return read()
        except (OSError, AttributeError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError, ArithmeticError):
            failed.append(name)
            result["level"] = 2
            return None

    def metric(name, value, warning, critical):
        if value is not None:
            result[name] = value
            result["level"] = max(result["level"], pressure(value, warning, critical))

    def disk():
        usage = shutil.disk_usage(root)
        return usage.used * 100 // (usage.used + usage.free)

    metric("disk_pct", sample("disk", disk), 75, 85)
    metric("backup_minutes", sample("backup", lambda: recovery_age(root, datetime.now(recovery.TZ))), 26 * 60, 48 * 60)
    services = sample("services", recovery.sources)
    if services:
        (db, _), (backend, _) = services
        metric("connections_pct", sample("database", lambda: connections(db)), 80, 90)
        logs = sample("logs", lambda: subprocess.check_output(
            ["docker", "logs", "--since", "5m", "--tail", "5001", backend],
            stderr=subprocess.STDOUT, text=True, timeout=15))
        if logs is not None:
            for key, count in log_counts(logs).items():
                metric(key, count, 1, 5)
            metric("logs_truncated", int(len(logs.splitlines()) > 5000), 1, 2)
    return result


if __name__ == "__main__":
    report = inspect(recovery.ROOT)
    print(json.dumps(report))
    raise SystemExit(report["level"])
