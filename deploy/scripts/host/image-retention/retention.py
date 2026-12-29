"""生产主机只读预演、发布空间检查、定时镜像回收。"""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

from retention_policy import DRILL, checkpoint, due, plan, pressure, required_space

ROOT = Path("/opt/heijin")
LOCK = ROOT / "deploy/.local-cd.lock"
STATE = Path("/var/lib/heijin-image-retention")
RELEASES = ROOT / "releases"


def command(*args):
    return subprocess.check_output(args, text=True, timeout=180).strip()


def emit(level, **data):
    priority = {"info": 6, "warning": 4, "crit": 2, "error": 3}[level]
    print(f"<{priority}>" + json.dumps(dict(level=level, **data), ensure_ascii=False), flush=True)


def disk():
    usage = shutil.disk_usage("/")
    used = 100 * usage.used / (usage.used + usage.free)
    return used, usage.free


def history(root):
    """按服务端落盘时间读取成功凭据。新建目录尚无完成记录时不得回收。"""
    files = []
    pending = []
    for folder in root.glob("local-*"):
        path = folder / "release.json"
        if path.is_file():
            files.append((path.stat().st_mtime_ns, path))
        else:
            pending.append(folder.stat().st_mtime_ns)
    # GitHub 在验收后写入增量清单，另一步成功后才公开发布时间。
    cloud = {}
    for path in (root / "increments").glob("*.json"):
        match = re.fullmatch(r"(\d+\.\d+\.\d+)-[0-9a-f]{40}", path.stem)
        if not match:
            continue
        version = match[1]
        proof = root.parent / "release-info" / (version + ".json")
        if not proof.is_file():
            pending.append(path.stat().st_mtime_ns)
            continue
        data = json.loads(proof.read_bytes())
        if data["version"] != version or not data["published_at"]:
            raise ValueError("unverified cloud release")
        cloud[path] = {"version": version, "cloud": True, "published_at": data["published_at"]}
        files.append((path.stat().st_mtime_ns, path))
    files.sort(reverse=True)
    if not files or (pending and max(pending) >= files[0][0]):
        raise ValueError("incomplete release")
    stamp = hashlib.sha256()
    records = []
    for _, path in files:
        raw = path.read_bytes()
        stamp.update(path.parent.name.encode() + raw)
        if path in cloud:
            stamp.update(path.name.encode())
            records.append(cloud[path])
        else:
            records.append(json.loads(raw))
    return records, stamp.hexdigest()


def containers():
    ids = command("docker", "ps", "-aq", "--no-trunc").split()
    if not ids:
        raise ValueError("no containers")
    fmt = '{{.Name}} {{.Id}} {{.Image}} {{.State.Status}} {{.RestartCount}} {{if index .State "Health"}}{{.State.Health.Status}}{{else}}-{{end}}'
    rows = command("docker", "inspect", "--format", fmt, *ids)
    return {name.lstrip("/"): fields for name, *fields in map(str.split, rows.splitlines())}


def health():
    current = (ROOT / "VERSION").read_text().strip()
    info = json.loads(command("curl", "--noproxy", "*", "-fsS", "--max-time", "10",
                              "http://127.0.0.1/api/health"))
    if (info["status"], info["database_status"], info["app_version"]) != ("ok", "ok", current):
        raise RuntimeError("ERP health or version mismatch")
    command("curl", "--noproxy", "*", "-fsS", "--max-time", "10", "-o", "/dev/null", "http://127.0.0.1/")
    rows = containers()
    for service in ("backend", "frontend", "db", "rate-limit"):
        row = rows[f"deploy-{service}-1"]
        if row[2] != "running" or row[4] not in ("-", "healthy"):
            raise RuntimeError(f"{service} unhealthy")
    return current, rows


def images():
    rows = command("docker", "image", "ls", "--no-trunc", "--format", "{{.Repository}}:{{.Tag}} {{.ID}}")
    refs = {}
    for tag, image in map(str.split, rows.splitlines()):
        if "<none>" in tag:
            continue
        if tag in refs and refs[tag] != image:
            raise ValueError("ambiguous Docker tag")
        refs[tag] = image
    return refs


def remove_command(tags):
    return ["docker", "image", "rm", "--no-prune", *tags]


def execute(drop, hours, refs, before):
    # 删除前复核每个标签的 ID 和所有容器（含停止的容器）。禁用强删和父镜像级联。
    if drop:
        ids = command("docker", "image", "inspect", "--format", "{{.Id}}", *drop).splitlines()
        if ids != list(drop.values()) or containers() != before:
            raise RuntimeError("changed before cleanup")
        emit("info", deleting=drop)
        command(*remove_command(list(drop)))
    if containers() != before:
        raise RuntimeError("container state changed")
    result = command("docker", "buildx", "prune", "--builder", "default",
                     "--filter", f"until={hours}h", "--force")
    after = images()
    if {k: v for k, v in refs.items() if k not in drop} != after:
        raise RuntimeError("protected tags changed or removal incomplete")
    return result.splitlines()[-1:] or ["0"]


def save(name, value):
    temp = STATE / (name + ".part")
    temp.write_text(json.dumps(value) + "\n")
    temp.replace(STATE / name)


def run(mode):
    with LOCK.open("r") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {"result": "busy"}
        now = datetime.now()
        percent, free = disk()
        hours, level = pressure(percent)
        records, stamp = history(RELEASES)
        marker = STATE / "success.json"
        last = json.loads(marker.read_text()) if marker.exists() else {}
        if mode == "timer" and not due(last, stamp, now, hours):
            return {"result": "idle"}
        emit(level, disk_percent=round(percent, 2), free_bytes=free, cache_age_hours=hours)
        current, rows = health()
        if records and records[0].get("previous_version"):
            receipt = ROOT / "release-info" / (current + ".json")
            proof = json.loads(receipt.read_bytes())
            if proof["version"] != current or not proof["published_at"]:
                raise ValueError("publication not confirmed")
        refs = images()
        for service in ("backend", "frontend"):
            if rows[f"deploy-{service}-1"][1] != refs[f"heijin-{service}:{current}"]:
                raise ValueError("running image mismatch")
        drills = [t for t in refs if DRILL.fullmatch(t)]
        drop = plan(refs, records, {r[1] for r in rows.values()}, drills, current)
        report = dict(version=current, tags=drop, images=len(set(drop.values())),
                      before_free=free, cache_age_hours=hours, stamp=stamp, time=now.isoformat())
        if mode == "plan":
            return dict(report, result="preview")
        if history(RELEASES)[1] != stamp:
            raise RuntimeError("release changed")
        try:
            report["cache"] = execute(drop, hours, refs, rows)
        finally:
            if health() != (current, rows):
                raise RuntimeError("service check after cleanup failed")
        final, available = disk()
        report.update(result="success", free_bytes=available, freed_bytes=available-free,
                      disk_percent=round(final, 2))
        save("last-run.json", report)
        save("success.json", checkpoint(stamp, now, hours))
        return report


def preflight(size):
    percent, free = disk()
    required = required_space(size)
    emit(pressure(percent)[1], disk_percent=round(percent, 2), free_bytes=free, required_bytes=required)
    if size < 0 or free < required:
        raise RuntimeError("insufficient disk space for release")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=("plan", "timer", "apply", "preflight"))
    parser.add_argument("size", type=int, nargs="?", default=0)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        if args.mode == "preflight":
            preflight(args.size)
        else:
            report = run(args.mode)
            if report["result"] != "idle":
                emit("info", **report)
    except Exception as exc:
        emit("error", result="failed", reason=str(exc)[:360], free_bytes=disk()[1])
        sys.exit(1)
