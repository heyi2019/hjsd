"""主机每日恢复点。仅在隔离还原及附件校验通过后发布，按自然日和周保留。"""
import fcntl
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

DEPLOY = Path("/opt/heijin/deploy")
ROOT = Path("/var/backups/heijin-recovery")
TZ = ZoneInfo("Asia/Shanghai")
MIB = 1024 ** 2


def command(*args, **options):
    result = subprocess.run(args, stdout=subprocess.PIPE, timeout=360, check=True, **options)
    return result.stdout.decode().strip()


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(MIB), b""):
            h.update(block)
    return h.hexdigest()


def week(day):
    return day.isocalendar()[:2]


def expired(days):
    """最近七个成功日期，加上之前四个有备份的完整自然周各最后一份。"""
    ordered = sorted(set(days), reverse=True)
    if len(ordered) <= 7:
        return set()
    weekly = {}
    for day in ordered[7:]:
        if week(day) != week(ordered[6]):
            weekly.setdefault(week(day), day)
    return set(ordered) - set(ordered[:7]) - set(list(weekly.values())[:4])


def published(root):
    results = {}
    for folder in root.iterdir():
        if folder.is_symlink() or not folder.is_dir() or not re.fullmatch(r"\d{4}-\d\d-\d\d", folder.name):
            continue
        marker = folder / "verified.json"
        if not marker.is_file() or marker.is_symlink():
            continue
        record = json.loads(marker.read_bytes())
        if record.get("format") == "heijin-recovery-v1" and record.get("date") == folder.name:
            results[date.fromisoformat(folder.name)] = folder
    return results


def attachments(folder, previous):
    """只在同一周内复用已验证的备份文件，从不链接生产卷。"""
    files = {}
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("invalid attachment root")
    for path in sorted(folder.rglob("*")):
        if path.is_symlink() or not (path.is_file() or path.is_dir()):
            raise ValueError("unexpected attachment file type")
        if path.is_dir():
            continue
        key = path.relative_to(folder).as_posix()
        sha = digest(path)
        files[key] = [path.stat().st_size, sha]
        if previous:
            old = previous / "attachments" / key
            if (old.is_file() and not old.is_symlink() and old.resolve().is_relative_to(previous)
                    and old.stat().st_size == files[key][0] and digest(old) == sha):
                path.unlink()
                os.link(old, path)
    return files


def match_files(files, rows):
    counts = {"attachment": 0, "artwork": 0}
    extra = set(files)
    for kind, key, size, sha in rows:
        name = ("artwork/" if kind == "artwork" else "") + key
        if files.get(name) != [size, sha]:
            raise ValueError(f"missing or inconsistent {kind} in recovery point")
        if kind == "artwork" and not files.get(name + ".jpg", [0])[0]:
            raise ValueError("missing artwork preview")
        extra.discard(name)
        if kind == "artwork":
            extra.discard(name + ".jpg")
        counts[kind] += 1
    # 未引用项可能是历史留存、衍生文件或备份期间新增的文件，只计数。
    counts["unreferenced"] = len(extra)
    return counts


def restore_check(image, dump, files):
    """只使用运行中的数据库镜像 ID。无网络、无生产卷、独立内存盘。"""
    env = dict(os.environ, POSTGRES_PASSWORD=secrets.token_hex(32))
    cid = command("docker", "run", "-d", "--rm", "--pull=never", "--network=none",
                  "--name", "heijin-recovery-check-" + secrets.token_hex(6),
                  "--memory=384m", "--cpus=0.65", "--pids-limit=96",
                  "--tmpfs", "/var/lib/postgresql/data:rw,size=256m,mode=0700",
                  "-e", "POSTGRES_PASSWORD", image, "-c", "listen_addresses=",
                  "-c", "shared_buffers=24MB", env=env)
    try:
        for _ in range(90):
            ready = subprocess.run(["docker", "exec", cid, "sh", "-c",
                                    'test "$(cat /proc/1/comm)" = postgres && pg_isready -q -U postgres'],
                                   timeout=10)
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("isolated PostgreSQL startup timeout")
        with dump.open("rb") as stream:
            command("docker", "exec", "-i", cid, "pg_restore", "-U", "postgres", "-d", "postgres",
                    "--no-owner", "--no-acl", "--exit-on-error", "--single-transaction", stdin=stream)

        def query(sql):
            return command("docker", "exec", cid, "psql", "-XAt", "-v", "ON_ERROR_STOP=1",
                           "-U", "postgres", "-d", "postgres", "-c", sql)

        revision = query("SELECT version_num FROM alembic_version")
        if not revision:
            raise ValueError("missing schema revision")
        data = query("""SELECT json_build_array('attachment', storage_key, size_bytes, sha256)
                        FROM attachments WHERE deleted_at IS NULL
                        UNION ALL SELECT json_build_array('artwork', storage_key, size, digest)
                        FROM artwork_assets""")
        counts = match_files(files, map(json.loads, data.splitlines()))
        return dict(counts, revision=revision, files=len(files))
    finally:
        command("docker", "stop", "-t", "15", cid)


def sources():
    result = []
    for service in ("db", "backend"):
        cid = command("docker", "compose", "ps", "-q", service, cwd=DEPLOY)
        if not re.fullmatch("[0-9a-f]{64}", cid):
            raise RuntimeError("ambiguous compose service")
        status = command("docker", "inspect", "-f", "{{.State.Health.Status}} {{.Image}}", cid)
        health, image = status.split()
        if health != "healthy":
            raise RuntimeError("unhealthy production service")
        result.append((cid, image))
    return result


def capture(stage, previous):
    before = sources()
    (db, image), (backend, _) = before
    size = int(command("docker", "exec", backend, "du", "-sk", "/app/data/attachments").split()[0]) * 1024
    db_size = int(command("docker", "exec", db, "sh", "-c",
                          """psql -XAt -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c 'SELECT pg_database_size(current_database())'"""))
    if shutil.disk_usage(stage).free < 5120 * MIB + 2 * (size + db_size):
        raise RuntimeError("insufficient disk headroom")
    mem_kb = int(re.search(r"MemAvailable:\s+(\d+)", Path("/proc/meminfo").read_text())[1])
    if mem_kb < 800 * 1024:
        raise RuntimeError("insufficient memory for isolated restore")
    command("bash", str(DEPLOY / "scripts/backup_daily.sh"),
            env=dict(os.environ, ERP_PG_BACKUP_DIR=str(stage), ERP_BACKUP_KEEP="7"))
    dump, = stage.glob("*.dump")
    expected = Path(str(dump) + ".sha256").read_text().split()[0]
    if digest(dump) != expected:
        raise ValueError("database checksum mismatch")
    command("docker", "cp", backend + ":/app/data/attachments", str(stage / "attachments"))
    files = attachments(stage / "attachments", previous)
    result = restore_check(image, dump, files)
    if sources() != before:
        raise RuntimeError("production changed during capture")
    manifest = stage / "files.json"
    manifest.write_text(json.dumps(files, sort_keys=True))
    return dict(result, manifest_sha256=digest(manifest), dump=dump.name, sha256=expected,
                database_image=image, backend_image=before[1][1])


def recheck(folder):
    """同日重试时复核已发布内容，不能仅凭成功标记跳过。"""
    record = json.loads((folder / "verified.json").read_bytes())
    name = record["dump"]
    if not re.fullmatch(r"heijin_erp_pg_\d{8}_\d{6}\.dump", name):
        raise ValueError("invalid database filename")
    dump = folder / name
    manifest = folder / "files.json"
    sidecar = folder / (name + ".sha256")
    if any(p.is_symlink() or not p.is_file() for p in (dump, manifest, sidecar)):
        raise ValueError("missing recovery file")
    if digest(dump) != record["sha256"] or sidecar.read_text().split() != [record["sha256"], name]:
        raise ValueError("database checksum mismatch")
    if digest(manifest) != record["manifest_sha256"]:
        raise ValueError("manifest checksum mismatch")
    files = attachments(folder / "attachments", None)
    if len(files) != record["files"] or files != json.loads(manifest.read_bytes()):
        raise ValueError("attachment checksum mismatch")


def daily(root, day):
    pending = sum(1 for _ in root.glob(".pending-*"))
    if pending:
        print("Pending recovery folders", pending, flush=True)
    target = root / day.isoformat()
    points = published(root)
    if points and max(points) > day:
        raise RuntimeError("unexpected future recovery point")
    if day in points:
        recheck(points[day])
        print("Reverified", day)
        return
    previous = points[max(points)] if points and week(max(points)) == week(day) else None
    with tempfile.TemporaryDirectory(prefix=".pending-", dir=root) as tmp:
        stage = Path(tmp)
        result = capture(stage, previous)
        record = dict(result, date=day.isoformat(), format="heijin-recovery-v1",
                      verified_at=datetime.now(TZ).isoformat())
        (stage / "verified.json").write_text(json.dumps(record, indent=2) + "\n")
        if target.exists() or target.is_symlink():
            raise RuntimeError("recovery point conflict")
        stage.rename(target)
    points[day] = target
    for stale in sorted(expired(points)):
        shutil.rmtree(points[stale])
    print("Verified", day, "files", result["files"], "active", result["attachment"],
          "artwork", result["artwork"], "unreferenced", result["unreferenced"], "revision", result["revision"], flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    ROOT.mkdir(mode=0o700, exist_ok=True)
    with (DEPLOY / ".local-cd.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        daily(ROOT, datetime.now(TZ).date())
